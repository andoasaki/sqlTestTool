#!/usr/bin/env node
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { SqlcaseError } from './util.js';
import { resetDatabase, runTests, shell, startDocker, stopDocker } from './run.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `sqlcase ${pkg.version} - Docker 上の SQL Server で SQL をテストする

使い方:
  sqlcase run [path...] [options]   ケースを実行
  sqlcase up                        SQL Server コンテナを起動
  sqlcase down                      コンテナを停止
  sqlcase db reset                  DB を作り直して dacpac / schema / seed を適用
  sqlcase db shell                  コンテナ内の sqlcmd を開く

run のオプション:
  -c, --config <path>    設定ファイル（既定: ./sqlcase.config.yaml、無ければデフォルト設定）
  -f, --filter <tag>     タグで絞り込み（複数指定・カンマ区切り可）
      --bail             最初の失敗で停止
      --update           実結果を期待値として保存（レコードモード）
      --reporter <name>  pretty | json（既定: pretty）
      --no-docker        Docker の起動確認をしない（既存サーバーに接続）
      --no-reset         DB の再作成と schema / seed の適用をしない

共通:
  -h, --help             ヘルプを表示
  -v, --version          バージョンを表示
`;

/**
 * @returns {Promise<number>}
 */
async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        config: { type: 'string', short: 'c' },
        filter: { type: 'string', short: 'f', multiple: true },
        bail: { type: 'boolean' },
        update: { type: 'boolean' },
        reporter: { type: 'string' },
        'no-docker': { type: 'boolean' },
        'no-reset': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
    process.stderr.write(HELP);
    return 2;
  }

  const { values, positionals } = parsed;

  if (values.version) {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP);
    return 0;
  }

  const command = positionals[0];
  const common = { version: pkg.version, configPath: values.config };

  switch (command) {
    case 'run': {
      const reporter = parseReporter(values.reporter);
      return runTests({
        ...common,
        paths: positionals.slice(1),
        tags: splitFilters(values.filter),
        bail: values.bail === true,
        update: values.update === true,
        reporter,
        docker: values['no-docker'] !== true,
        reset: values['no-reset'] !== true,
      });
    }

    case 'up':
      await startDocker(common);
      return 0;

    case 'down':
      await stopDocker(common);
      return 0;

    case 'db': {
      const subcommand = positionals[1];
      if (subcommand === 'reset') {
        await resetDatabase(common);
        return 0;
      }
      if (subcommand === 'shell') {
        await shell(common);
        return 0;
      }
      throw new SqlcaseError(`db のサブコマンドが不正です: ${subcommand ?? '(未指定)'}`, {
        hint: '`sqlcase db reset` または `sqlcase db shell` を使います。',
      });
    }

    default:
      throw new SqlcaseError(`不明なコマンド: ${command}`, {
        hint: '`sqlcase --help` で使い方を確認してください。',
      });
  }
}

/**
 * @param {string | string[] | undefined} filter
 * @returns {string[]}
 */
function splitFilters(filter) {
  if (filter === undefined) return [];
  const list = Array.isArray(filter) ? filter : [filter];
  return list.flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
}

/**
 * @param {string | undefined} value
 * @returns {'pretty' | 'json'}
 */
function parseReporter(value) {
  if (value === undefined) return 'pretty';
  if (value === 'pretty' || value === 'json') return value;
  throw new SqlcaseError(`--reporter の値が不正です: ${value}`, {
    hint: 'pretty か json を指定してください。',
  });
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    if (error instanceof SqlcaseError) {
      process.stderr.write(`\n✗ ${error.message}\n`);
      if (error.hint) process.stderr.write(`  ${error.hint}\n`);
      process.exitCode = 2;
      return;
    }

    process.stderr.write(`\n✗ 予期しないエラー: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
