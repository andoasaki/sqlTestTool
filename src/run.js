import process from 'node:process';
import path from 'node:path';
import { SqlcaseError, createColors, toPosixPath } from './util.js';
import { loadConfig } from './config.js';
import { ensureDockerDown, ensureDockerUp, openSqlShell, platformAdvisory } from './docker.js';
import { loadSqlDirectory, prepareDatabase, runCase } from './sql/runner.js';
import { findDacpac } from './dacpac.js';
import { filterCases, loadAllCases, writeExpectedRows } from './case/loader.js';
import { compareCase } from './case/compare.js';
import { createPrettyReporter } from './report/pretty.js';
import { toJsonReport } from './report/json.js';

/** @typedef {import('./types.js').CaseRunResult} CaseRunResult */
/** @typedef {import('./types.js').CaseSpec} CaseSpec */
/** @typedef {import('./types.js').Summary} Summary */

/**
 * @param {{
 *   version: string,
 *   configPath?: string,
 *   cwd?: string,
 *   paths?: string[],
 *   tags?: string[],
 *   bail?: boolean,
 *   update?: boolean,
 *   reporter?: 'pretty' | 'json',
 *   docker?: boolean,
 *   reset?: boolean,
 * }} options
 * @returns {Promise<number>} 終了コード
 */
export async function runTests(options) {
  const startedAt = performance.now();
  const config = await loadConfig({ configPath: options.configPath, cwd: options.cwd });
  const colors = createColors();
  const jsonMode = options.reporter === 'json';
  /** @param {string} message */
  const log = (message) => process.stderr.write(`${message}\n`);

  const advisory = platformAdvisory(config);
  if (advisory) log(colors.yellow(advisory));

  if (options.docker !== false && config.docker.autoStart) {
    log(colors.dim('Docker コンテナを準備しています...'));
    await ensureDockerUp(config);
  }

  const schemaFiles = await loadSqlDirectory(config.paths.schema, config.files.sqlEncoding, {
    sqlcmd: config.sqlcmd,
  });
  const seedFiles = await loadSqlDirectory(config.paths.seed, config.files.sqlEncoding);
  const dacpac = findDacpac(config);
  const resetRequested = options.reset !== false;
  log(
    colors.dim(
      `スキーマ: ${describeSchemaSteps({ dacpac, schemaFiles, seedFiles, config })}${
        resetRequested ? '' : '（--no-reset のため適用しません）'
      }`,
    ),
  );

  const allCases = await loadAllCases(config, { recordMode: options.update === true });
  const cases = filterCases(allCases, { paths: options.paths, tags: options.tags });
  if (cases.length === 0) {
    throw new SqlcaseError('実行対象のケースがありません', {
      hint: '--filter / パスの指定を見直してください。',
    });
  }

  const reporter = jsonMode ? null : createPrettyReporter({ out: process.stdout, colors });
  reporter?.header({ version: options.version, config, caseCount: cases.length });

  /** @param {number} attempt */
  const onRetry = (attempt) => {
    if (attempt === 1 || attempt % 5 === 0) {
      log(colors.dim(`SQL Server の接続を待っています... (${attempt} 回目)`));
    }
  };

  await prepareDatabase(config, {
    dacpac,
    schemaFiles,
    seedFiles,
    reset: options.reset !== false,
    onRetry,
    onLog: (message) => log(colors.dim(message)),
  });

  /** @type {CaseRunResult[]} */
  const results = [];
  let bailed = false;

  for (const spec of cases) {
    if (spec.skip) {
      const result = skipped(spec);
      results.push(result);
      reporter?.result(result);
      continue;
    }

    const caseStarted = performance.now();
    let result;

    try {
      const run = await runCase({
        config,
        spec,
        dacpac,
        schemaFiles,
        seedFiles,
        onLog: (message) => log(colors.dim(message)),
      });

      if (options.update) {
        await writeExpectedRows(spec, run.rows);
        result = {
          spec,
          status: 'passed',
          durationMs: performance.now() - caseStarted,
          error: null,
          failures: [],
          actualRows: run.rows,
          columns: run.columns,
          updated: true,
        };
      } else {
        const failures = compareCase({
          actualRows: run.rows,
          names: run.names,
          kinds: run.kinds,
          expect: spec.expect,
          compare: spec.compare,
        });
        result = {
          spec,
          status: failures.length === 0 ? 'passed' : 'failed',
          durationMs: performance.now() - caseStarted,
          error: null,
          failures,
          actualRows: run.rows,
          columns: run.columns,
          updated: false,
        };
      }
    } catch (error) {
      result = {
        spec,
        status: 'failed',
        durationMs: performance.now() - caseStarted,
        error: error instanceof Error ? error : new Error(String(error)),
        failures: [],
        actualRows: null,
        columns: null,
        updated: false,
      };
    }

    results.push(result);
    reporter?.result(result);

    if (result.status === 'failed' && options.bail) {
      bailed = true;
      break;
    }
  }

  /** @type {Summary} */
  const summary = {
    total: results.length,
    passed: results.filter((result) => result.status === 'passed').length,
    failed: results.filter((result) => result.status === 'failed').length,
    skipped: results.filter((result) => result.status === 'skipped').length,
    updated: results.filter((result) => result.updated).length,
    durationMs: performance.now() - startedAt,
  };

  if (jsonMode) {
    const report = toJsonReport({ results, summary, version: options.version });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    reporter?.summary(summary, { caseCount: cases.length, bailed });
  }

  return summary.failed > 0 ? 1 : 0;
}

/**
 * @param {{ version: string, configPath?: string, cwd?: string }} options
 */
export async function resetDatabase(options) {
  const config = await loadConfig({ configPath: options.configPath, cwd: options.cwd });
  const colors = createColors();
  const log = (/** @type {string} */ message) => process.stderr.write(`${message}\n`);

  log(colors.dim('Docker コンテナを準備しています...'));
  await ensureDockerUp(config);

  const schemaFiles = await loadSqlDirectory(config.paths.schema, config.files.sqlEncoding, {
    sqlcmd: config.sqlcmd,
  });
  const seedFiles = await loadSqlDirectory(config.paths.seed, config.files.sqlEncoding);
  const dacpac = findDacpac(config);
  await prepareDatabase(config, {
    dacpac,
    schemaFiles,
    seedFiles,
    reset: true,
    onRetry: (attempt) => {
      if (attempt === 1 || attempt % 5 === 0) log(colors.dim(`接続を待っています... (${attempt} 回目)`));
    },
    onLog: (message) => log(colors.dim(message)),
  });

  log(
    colors.green(
      `DB を再作成しました: ${config.connection.database}\n  ${describeSchemaSteps({
        dacpac,
        schemaFiles,
        seedFiles,
        config,
      })}`,
    ),
  );
}

/**
 * @param {{ version: string, configPath?: string, cwd?: string }} options
 */
export async function startDocker(options) {
  const config = await loadConfig({ configPath: options.configPath, cwd: options.cwd });
  await ensureDockerUp(config);
  process.stderr.write(`SQL Server を起動しました: ${config.connection.server}:${config.connection.port}\n`);
}

/**
 * @param {{ configPath?: string, cwd?: string }} options
 */
export async function stopDocker(options) {
  const config = await loadConfig({ configPath: options.configPath, cwd: options.cwd });
  await ensureDockerDown(config);
  process.stderr.write('SQL Server を停止しました\n');
}

/**
 * @param {{ configPath?: string, cwd?: string }} options
 */
export async function shell(options) {
  const config = await loadConfig({ configPath: options.configPath, cwd: options.cwd });
  await openSqlShell(config);
}

/**
 * 適用するスキーマの内訳を 1 行にまとめます。
 * @param {{
 *   dacpac: string | null,
 *   schemaFiles: Array<{ file: string }>,
 *   seedFiles: Array<{ file: string }>,
 *   config: import('./types.js').Config,
 * }} input
 */
function describeSchemaSteps({ dacpac, schemaFiles, seedFiles, config }) {
  let dacpacStep = 'dacpac なし';
  if (dacpac) {
    const relative = toPosixPath(path.relative(config.dir, dacpac));
    dacpacStep = `dacpac (${relative.startsWith('.') ? relative : `./${relative}`})`;
  }

  const schemaStep =
    schemaFiles.length > 0 ? `schema (${schemaFiles.length} ファイル)` : 'schema なし';
  const seedStep = seedFiles.length > 0 ? `seed (${seedFiles.length} ファイル)` : 'seed なし';

  return [dacpacStep, schemaStep, seedStep].join(' → ');
}

/**
 * @param {CaseSpec} spec
 * @returns {CaseRunResult}
 */
function skipped(spec) {
  return {
    spec,
    status: 'skipped',
    durationMs: 0,
    error: null,
    failures: [],
    actualRows: null,
    columns: null,
    updated: false,
  };
}
