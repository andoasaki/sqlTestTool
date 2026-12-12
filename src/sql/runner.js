import sql from 'mssql';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import {
  SqlcaseError,
  quoteIdent,
  readSqlFile,
  sanitizeDbName,
  shortHash,
  toPosixPath,
} from '../util.js';
import { splitBatches } from './splitter.js';
import { batchOnError, preprocessSqlcmdScript } from './sqlcmd.js';
import { normalizeRecordset } from '../case/normalize.js';
import { publishDacpac } from '../dacpac.js';

/** @typedef {import('../types.js').Config} Config */
/** @typedef {import('../types.js').CaseSpec} CaseSpec */

/**
 * SQL ファイル 1 つ分（GO で分割済み）。
 * @typedef {{
 *   file: string,
 *   batches: { sql: string, startLine: number, onError?: 'exit' | 'ignore' }[],
 * }} SqlFile
 */

/**
 * node-mssql の `info` イベントで渡されるメッセージ（PRINT 等）。
 * @typedef {{ message?: string, lineNumber?: number }} SqlInfoMessage
 */

/**
 * ディレクトリ内の `*.sql` をファイル名順に読み、GO で分割します。
 * ディレクトリが無い場合や `null` の場合は空配列を返します（そのステップはスキップ）。
 *
 * `options.sqlcmd` を指定すると sqlcmd スクリプトとして前処理します（db/schema 用）。
 *
 * @param {string} [dir]
 * @param {string} [sqlEncoding]
 * @param {{ sqlcmd?: import('../types.js').SqlcmdConfig }} [options]
 * @returns {Promise<SqlFile[]>}
 */
export async function loadSqlDirectory(dir, sqlEncoding = 'utf-8', options = {}) {
  if (!dir || !existsSync(dir)) return [];

  const entries = await readdir(dir, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const sqlcmd = options.sqlcmd;
  /** @type {SqlFile[]} */
  const files = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const text = await readSqlFile(file, sqlEncoding);
    if (sqlcmd?.enabled) {
      const expanded = preprocessSqlcmdScript(text, { file, variables: sqlcmd.variables });
      const batches = splitBatches(expanded.text).map((batch) => ({
        ...batch,
        onError: batchOnError(batch, expanded.onErrorByLine),
      }));
      files.push({ file, batches });
      continue;
    }
    files.push({ file, batches: splitBatches(text) });
  }
  return files;
}

/**
 * DB を作り直し、dacpac → schema → seed の順に、存在するものだけ適用します。
 * プールは内部で閉じるので、呼び出し側は保持しません。
 *
 * @param {Config} config
 * @param {{
 *   dacpac?: string | null,
 *   schemaFiles: SqlFile[],
 *   seedFiles: SqlFile[],
 *   reset?: boolean,
 *   onRetry?: (attempt: number, error: unknown) => void,
 *   onLog?: (message: string) => void,
 * }} options
 * @returns {Promise<void>}
 */
export async function prepareDatabase(config, options) {
  const reset = options.reset !== false;

  if (reset && config.connection.createDatabase) {
    const masterPool = await connectPool(config, 'master', { onRetry: options.onRetry });
    try {
      await dropDatabase(masterPool, config.connection.database);
      await masterPool
        .request()
        .batch(`CREATE DATABASE ${quoteIdent(config.connection.database)}`);
    } finally {
      await safeClose(masterPool);
    }
  }

  if (!reset) return;

  if (options.dacpac) {
    await publishDacpac(config, {
      database: config.connection.database,
      dacpac: options.dacpac,
      onLog: options.onLog,
    });
  }

  if (options.schemaFiles.length === 0 && options.seedFiles.length === 0) return;

  const pool = await connectPool(config, config.connection.database, { onRetry: options.onRetry });
  try {
    await applySqlFiles(pool, options.schemaFiles, { onLog: options.onLog });
    await applySqlFiles(pool, options.seedFiles, { onLog: options.onLog });
  } finally {
    await safeClose(pool);
  }
}

/**
 * 1 ケースを実行し、結果セットを正規化して返します。
 * ケースごとに接続を作り直すため、`session` の SET が他のケースに漏れません。
 *
 * @param {{
 *   config: Config,
 *   spec: CaseSpec,
 *   dacpac?: string | null,
 *   schemaFiles: SqlFile[],
 *   seedFiles: SqlFile[],
 *   onLog?: (message: string) => void,
 * }} input
 * @returns {Promise<{
 *   rows: Array<Record<string, unknown>>,
 *   names: string[],
 *   kinds: Record<string, import('../case/normalize.js').ColumnKind>,
 *   columns: Record<string, import('../types.js').ColumnMeta>,
 *   durationMs: number,
 * }>}
 */
export async function runCase({ config, spec, dacpac, schemaFiles, seedFiles, onLog }) {
  if (spec.isolation === 'database') {
    return runCaseInFreshDatabase({ config, spec, dacpac, schemaFiles, seedFiles, onLog });
  }

  const pool = await connectPool(config, config.connection.database, {
    requestTimeout: spec.timeoutMs,
    waitTimeoutMs: caseConnectWait(config),
  });

  try {
    return await runCaseInTransaction({ pool, spec, onLog });
  } finally {
    await safeClose(pool);
  }
}

/**
 * @param {Config} config
 */
function caseConnectWait(config) {
  return Math.min(config.docker.waitTimeoutMs, 15_000);
}

/**
 * @param {{ pool: import('mssql').ConnectionPool, spec: CaseSpec, onLog?: (message: string) => void }} input
 */
async function runCaseInTransaction({ pool, spec, onLog }) {
  const started = performance.now();
  const transaction = new sql.Transaction(pool);

  try {
    await transaction.begin();
  } catch (error) {
    throw annotateSqlError(error, spec.queryPath, 1);
  }

  try {
    for (const statement of spec.session) {
      const request = transaction.request();
      forwardInfo(request, { onLog });
      try {
        await request.batch(statement);
      } catch (error) {
        throw annotateSqlError(error, spec.queryPath, 1);
      }
    }

    if (spec.setupSql && spec.setupPath) {
      await applyBatches(transaction, splitBatches(spec.setupSql), { file: spec.setupPath, onLog });
    }

    const { recordset, columns } = await executeQuery(transaction, spec, { onLog });
    const normalized = normalizeRecordset(recordset, columns, { exclude: spec.compare.exclude });

    return {
      rows: normalized.rows,
      names: normalized.names,
      kinds: normalized.kinds,
      columns,
      durationMs: performance.now() - started,
    };
  } finally {
    await safeRollback(transaction);
  }
}

/**
 * ケース専用の DB を作って実行し、終了後に削除します。
 * COMMIT する SQL や DDL を含むケース向け。
 *
 * @param {{
 *   config: Config,
 *   spec: CaseSpec,
 *   dacpac?: string | null,
 *   schemaFiles: SqlFile[],
 *   seedFiles: SqlFile[],
 *   onLog?: (message: string) => void,
 * }} input
 */
async function runCaseInFreshDatabase({ config, spec, dacpac, schemaFiles, seedFiles, onLog }) {
  if (!config.connection.createDatabase) {
    throw new SqlcaseError(
      `${spec.id}: isolation: database は connection.createDatabase: false では使えません`,
    );
  }

  const started = performance.now();
  const base = sanitizeDbName(`${config.connection.database}_case_${spec.id}`, 110);
  const dbName = `${base}_${shortHash(spec.id, 8)}`;

  const masterPool = await connectPool(config, 'master', { waitTimeoutMs: caseConnectWait(config) });
  let casePool = null;

  try {
    await dropDatabase(masterPool, dbName);
    await masterPool.request().batch(`CREATE DATABASE ${quoteIdent(dbName)}`);
    if (dacpac) {
      await publishDacpac(config, { database: dbName, dacpac, onLog });
    }
    casePool = await connectPool(config, dbName, {
      requestTimeout: spec.timeoutMs,
      waitTimeoutMs: caseConnectWait(config),
    });

    await applySqlFiles(casePool, schemaFiles, { onLog });
    await applySqlFiles(casePool, seedFiles, { onLog });

    for (const statement of spec.session) {
      const request = casePool.request();
      forwardInfo(request, { onLog });
      await request.batch(statement);
    }

    if (spec.setupSql && spec.setupPath) {
      await applyBatches(casePool, splitBatches(spec.setupSql), { file: spec.setupPath, onLog });
    }

    const { recordset, columns } = await executeQuery(casePool, spec, { onLog });
    const normalized = normalizeRecordset(recordset, columns, { exclude: spec.compare.exclude });

    return {
      rows: normalized.rows,
      names: normalized.names,
      kinds: normalized.kinds,
      columns,
      durationMs: performance.now() - started,
    };
  } finally {
    if (casePool) await safeClose(casePool);
    await dropDatabase(masterPool, dbName).catch(() => {});
    await safeClose(masterPool);
  }
}

/**
 * @param {import('mssql').ConnectionPool | import('mssql').Transaction} target
 * @param {CaseSpec} spec
 * @param {{ onLog?: (message: string) => void }} [options]
 */
async function executeQuery(target, spec, options = {}) {
  const request = target.request();
  forwardInfo(request, { file: spec.queryPath, startLine: 1, onLog: options.onLog });

  for (const param of spec.params) {
    if (param.type) request.input(param.name, param.type, param.value);
    else request.input(param.name, param.value);
  }

  /** @type {import('mssql').IResult<Record<string, unknown>>} */
  let result;
  try {
    result = await request.query(spec.querySql);
  } catch (error) {
    throw annotateSqlError(error, spec.queryPath, 1);
  }

  const recordsets = /** @type {Array<Array<Record<string, unknown>>>} */ (result.recordsets ?? []);

  if (recordsets.length === 0) {
    throw new SqlcaseError(`${spec.id}: 結果セットが返りませんでした`, {
      hint: 'v1 は SELECT（結果を返すクエリ）のみ対応しています。',
    });
  }
  if (recordsets.length > 1) {
    throw new SqlcaseError(`${spec.id}: 結果セットが ${recordsets.length} 個返りました`, {
      hint: 'v1 は 1 クエリ = 1 結果セットのみ対応しています。',
    });
  }

  const recordset = recordsets[0];
  /** @type {Record<string, import('../types.js').ColumnMeta>} */
  const columns = /** @type {any} */ (recordset).columns ?? {};

  return { recordset, columns };
}

/**
 * @param {import('mssql').ConnectionPool | import('mssql').Transaction} target
 * @param {SqlFile[]} files
 * @param {{ onLog?: (message: string) => void }} [options]
 */
export async function applySqlFiles(target, files, options = {}) {
  for (const file of files) {
    await applyBatches(target, file.batches, { file: file.file, onLog: options.onLog });
  }
}

/**
 * @param {import('mssql').ConnectionPool | import('mssql').Transaction} target
 * @param {{ sql: string, startLine: number, onError?: 'exit' | 'ignore' }[]} batches
 * @param {{ file: string, onLog?: (message: string) => void }} options
 */
async function applyBatches(target, batches, options) {
  for (const batch of batches) {
    const request = target.request();
    forwardInfo(request, { file: options.file, startLine: batch.startLine, onLog: options.onLog });
    try {
      await request.batch(batch.sql);
    } catch (error) {
      const annotated = annotateSqlError(error, options.file, batch.startLine);
      if (batch.onError !== 'ignore') throw annotated;

      options.onLog?.(
        `警告: :on error ignore のため SQL エラーを無視しました\n${describeSqlError(annotated)}`,
      );
    }
  }
}

/**
 * PRINT 等の info メッセージをログへ転送します。
 * `onLog` が無ければ標準エラー出力に直接書きます（呼び出し側で stderr に流す想定）。
 * @param {import('mssql').Request} request
 * @param {{ file?: string, startLine?: number, onLog?: (message: string) => void }} [options]
 */
function forwardInfo(request, options = {}) {
  request.on('info', (/** @type {SqlInfoMessage} */ info) => {
    const message = typeof info?.message === 'string' ? info.message : String(info?.message ?? '');
    if (message === '') return;
    const text = formatInfoMessage(info, options);
    if (options.onLog) {
      options.onLog(text);
    } else {
      process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
    }
  });
}

/**
 * info メッセージを `[PRINT] ファイル:行 メッセージ` 形式に整形します。
 * ファイル情報が無い場合は位置なしで出します。
 * @param {SqlInfoMessage} info
 * @param {{ file?: string, startLine?: number }} [options]
 * @returns {string}
 */
export function formatInfoMessage(info, options = {}) {
  const message = typeof info?.message === 'string' ? info.message : String(info?.message ?? '');
  if (!options.file) return `[PRINT] ${message}`;

  const startLine = options.startLine ?? 1;
  const rawLine = Number(info?.lineNumber);
  const line = Number.isFinite(rawLine) && rawLine > 0 ? startLine + rawLine - 1 : startLine;
  const location = `${toPosixPath(path.relative(process.cwd(), options.file))}:${line}`;
  return `[PRINT] ${location} ${message}`;
}

/**
 * @param {Config} config
 * @param {string} database
 * @param {{
 *   onRetry?: (attempt: number, error: unknown) => void,
 *   requestTimeout?: number,
 *   waitTimeoutMs?: number,
 * }} [options]
 */
export async function connectPool(config, database, options = {}) {
  const { connection } = config;
  const poolConfig = {
    server: connection.server,
    port: connection.port,
    user: connection.user,
    password: connection.password,
    database,
    connectionTimeout: 15_000,
    requestTimeout: options.requestTimeout ?? config.defaults.timeoutMs,
    // 逐次実行なので 1 接続で十分。セッション設定（SET）の意図しない分散も防げます。
    pool: { max: 1, min: 0, idleTimeoutMillis: 30_000 },
    options: {
      encrypt: connection.options.encrypt,
      trustServerCertificate: connection.options.trustServerCertificate,
      enableArithAbort: true,
      useUTC: true,
    },
  };

  const deadline = Date.now() + (options.waitTimeoutMs ?? config.docker.waitTimeoutMs);
  let attempt = 0;
  /** @type {unknown} */
  let lastError;

  for (;;) {
    attempt += 1;
    const pool = new sql.ConnectionPool(poolConfig);
    try {
      await pool.connect();
      return pool;
    } catch (error) {
      lastError = error;
      await safeClose(pool);

      if (isFatalConnectionError(error) || Date.now() >= deadline) break;
      options.onRetry?.(attempt, error);
      await sleep(1000);
    }
  }

  throw describeConnectionFailure(lastError, config, database);
}

/**
 * @param {unknown} error
 */
function isFatalConnectionError(error) {
  const code = /** @type {{ code?: string }} */ (error)?.code;
  return code === 'ELOGIN' || code === 'EINSTLOOKUP';
}

/**
 * @param {unknown} error
 * @param {Config} config
 * @param {string} database
 */
function describeConnectionFailure(error, config, database) {
  const code = /** @type {{ code?: string, message?: string }} */ (error)?.code;
  const detail = error instanceof Error ? error.message : String(error);

  if (code === 'ELOGIN') {
    return new SqlcaseError(
      `SQL Server にログインできませんでした（${config.connection.user}）\n${detail}`,
      {
        cause: error,
        hint:
          '.env.local（または .env）の SQLCASE_SA_PASSWORD が compose.yaml の MSSQL_SA_PASSWORD と一致しているか確認してください。' +
          'パスワードを変更した場合は `docker compose down -v` でボリュームを削除してから再起動してください。',
      },
    );
  }

  return new SqlcaseError(
    `SQL Server に接続できませんでした: ${config.connection.server}:${config.connection.port} / ${database}\n${detail}`,
    {
      cause: error,
      hint:
        'Docker のコンテナが起動しているか確認してください（`sqlcase up`）。' +
        'Apple Silicon で公式イメージを使う場合は Rosetta エミュレーションが必要で、初回起動に 1〜2 分かかります。',
    },
  );
}

/**
 * @param {import('mssql').ConnectionPool} masterPool
 * @param {string} name
 */
async function dropDatabase(masterPool, name) {
  const literal = name.replaceAll("'", "''");
  await masterPool.request().batch(`
IF DB_ID(N'${literal}') IS NOT NULL
BEGIN
  ALTER DATABASE ${quoteIdent(name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
  DROP DATABASE ${quoteIdent(name)};
END
`);
}

/**
 * @param {import('mssql').Transaction} transaction
 */
async function safeRollback(transaction) {
  try {
    await transaction.rollback();
  } catch {
    // すでにロールバック済み・接続断など。ここでの失敗は無視します。
  }
}

/**
 * @param {import('mssql').ConnectionPool} pool
 */
async function safeClose(pool) {
  try {
    await pool.close();
  } catch {
    // 接続に失敗したプールの close は失敗することがあります。
  }
}

/**
 * SQL Server のエラーに行番号を付けます。
 * @param {unknown} error
 * @param {string} file
 * @param {number} startLine
 */
function annotateSqlError(error, file, startLine) {
  if (error && typeof error === 'object' && !/** @type {any} */ (error).sqlcase) {
    const rawLine = Number(/** @type {any} */ (error).lineNumber);
    const line = Number.isFinite(rawLine) && rawLine > 0 ? startLine + rawLine - 1 : startLine;
    /** @type {any} */ (error).sqlcase = { file, line };
  }
  return error;
}

/**
 * レポート用に SQL エラーを 1 行にまとめます。
 * @param {unknown} error
 */
export function describeSqlError(error) {
  if (!(error instanceof Error)) return String(error);
  const anyError = /** @type {any} */ (error);
  const code = typeof anyError.number === 'number' ? `SQL Server エラー ${anyError.number}` : null;
  const severity = typeof anyError.class === 'number' ? ` (重大度 ${anyError.class})` : '';
  const state = typeof anyError.state === 'number' ? `, 状態 ${anyError.state}` : '';
  const location = anyError.sqlcase
    ? `${toPosixPath(path.relative(process.cwd(), anyError.sqlcase.file))}:${anyError.sqlcase.line}`
    : null;

  const parts = [
    code ? `${code}${severity}${state}` : null,
    error.message.trim(),
    location ? `at ${location}` : null,
  ];
  return parts.filter(Boolean).join('\n');
}

/**
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
