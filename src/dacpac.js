import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { SqlcaseError, toPosixPath } from './util.js';

/** @typedef {import('./types.js').Config} Config */

const INSTALL_HINT =
  'dacpac を適用するには SqlPackage が必要です。' +
  '`dotnet tool install --global microsoft.sqlpackage` でインストールするか、' +
  'https://aka.ms/sqlpackage からダウンロードして、sqlcase.config.yaml の dacpac.sqlPackage にパスを指定してください。';

/**
 * 設定された dacpac が実在するファイルなら絶対パスを返します。
 * 無い場合は null（呼び出し側はそのステップをスキップします）。
 *
 * @param {Config} config
 * @returns {string | null}
 */
export function findDacpac(config) {
  const file = config.paths.dacpac;
  if (!file) return null;
  try {
    return statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/**
 * SqlPackage に渡す接続文字列を組み立てます。
 * パスワードに `;` や引用符が含まれても壊れないようにクォートします。
 *
 * @param {Config} config
 * @param {string} database
 */
export function buildConnectionString(config, database) {
  const { connection } = config;
  /** @type {Array<[string, string]>} */
  const pairs = [
    ['Server', `${connection.server},${connection.port}`],
    ['Initial Catalog', database],
    ['User ID', connection.user],
    ['Password', connection.password],
    ['Encrypt', connection.options.encrypt ? 'True' : 'False'],
    ['TrustServerCertificate', connection.options.trustServerCertificate ? 'True' : 'False'],
    ['Connect Timeout', '15'],
  ];
  return pairs.map(([key, value]) => `${key}=${quoteConnectionValue(value)}`).join(';');
}

/**
 * `sqlpackage /Action:Publish` の引数を組み立てます。
 * DB は sqlcase が作るため CreateNewDatabase は常に False です。
 *
 * @param {Config} config
 * @param {{ database: string, dacpac: string }} input
 * @returns {string[]}
 */
export function buildPublishArgs(config, { database, dacpac }) {
  const options = config.dacpac;
  const args = [
    '/Action:Publish',
    `/SourceFile:${dacpac}`,
    `/TargetConnectionString:${buildConnectionString(config, database)}`,
    '/p:CreateNewDatabase=False',
    `/p:DropObjectsNotInSource=${flag(options.dropObjectsNotInSource)}`,
    `/p:BlockOnPossibleDataLoss=${flag(options.blockOnPossibleDataLoss)}`,
    `/p:ScriptDatabaseOptions=${flag(options.scriptDatabaseOptions)}`,
    `/p:IgnorePermissions=${flag(options.ignorePermissions)}`,
    `/p:IgnoreRoleMembership=${flag(options.ignoreRoleMembership)}`,
    `/p:IgnoreUserSettingsObjects=${flag(options.ignoreUserSettingsObjects)}`,
    `/p:IgnoreLoginSids=${flag(options.ignoreLoginSids)}`,
    `/p:CommandTimeout=${Math.max(1, Math.ceil(options.timeoutMs / 1000))}`,
  ];

  for (const [name, value] of Object.entries(options.variables)) {
    args.push(`/v:${name}=${value}`);
  }

  return args;
}

/**
 * dacpac を対象 DB に適用します。DB は呼び出し側で作成済みである必要があります。
 *
 * @param {Config} config
 * @param {{ database: string, dacpac: string, onLog?: (message: string) => void }} input
 * @returns {Promise<void>}
 */
export async function publishDacpac(config, { database, dacpac, onLog }) {
  const command = resolveSqlPackageCommand(config.dacpac.sqlPackage);
  onLog?.(`dacpac を適用しています... (${toPosixPath(dacpac)})`);

  const result = await runProcess(command, buildPublishArgs(config, { database, dacpac }), {
    timeoutMs: config.dacpac.timeoutMs + 60_000,
  });

  if (result.code !== 0) {
    const detail = describePublishFailure(result);
    throw new SqlcaseError(`dacpac を適用できませんでした: ${dacpac}${detail ? `\n${detail}` : ''}`, {
      hint:
        '`sqlpackage /Action:Script` で適用予定の SQL を確認できます。' +
        'dacpac と対象 DB の状態が合っているか、上の SqlPackage の出力を確認してください。',
    });
  }
}

/**
 * SqlPackage の出力からエラー行を抜き出します。
 *
 * @param {{ stdout?: string, stderr?: string }} result
 */
export function describePublishFailure(result) {
  const lines = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const errors = lines.filter(
    (line) => line.startsWith('***') || /^Error\b/.test(line) || /\bError SQL\d+/.test(line),
  );
  const picked = (errors.length > 0 ? errors : lines.slice(-8)).slice(0, 12);
  return picked.join('\n');
}

/**
 * @param {boolean} value
 */
function flag(value) {
  return value ? 'True' : 'False';
}

/**
 * 接続文字列の値を必要に応じてクォートします（.NET SqlClient の規則）。
 * @param {string} value
 */
function quoteConnectionValue(value) {
  const text = String(value);
  if (text === '' || /[\s;'"{}]/.test(text)) {
    return `'${text.replaceAll("'", "''")}'`;
  }
  return text;
}

/**
 * `dotnet tool install --global` で入れた SqlPackage は PATH に無いことがあるため、
 * 既定のコマンド名のときだけ `~/.dotnet/tools` も探します。
 * @param {string} value
 */
function resolveSqlPackageCommand(value) {
  if (path.isAbsolute(value) || value.includes('/') || value.includes('\\')) return value;
  if (value !== 'sqlpackage') return value;

  const executable = process.platform === 'win32' ? 'sqlpackage.exe' : 'sqlpackage';
  const candidate = path.join(os.homedir(), '.dotnet', 'tools', executable);
  return existsSync(candidate) ? candidate : value;
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs: number }} options
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runProcess(command, args, options) {
  return new Promise((resolve, reject) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(wrapSpawnError(command, error));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(
        new SqlcaseError(
          `SqlPackage がタイムアウトしました（${Math.round(options.timeoutMs / 1000)} 秒）`,
          { hint: 'dacpac.timeoutMs を大きくしてください。' },
        ),
      );
    }, options.timeoutMs);
    timer.unref?.();

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(wrapSpawnError(command, error));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/**
 * @param {string} command
 * @param {unknown} error
 */
function wrapSpawnError(command, error) {
  const err = /** @type {NodeJS.ErrnoException} */ (error);
  if (err.code === 'ENOENT') {
    return new SqlcaseError(`SqlPackage が見つかりません: ${command}`, {
      cause: error,
      hint: INSTALL_HINT,
    });
  }
  return new SqlcaseError(`SqlPackage を実行できませんでした: ${err.message}`, { cause: error });
}
