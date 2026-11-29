import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildConnectionString,
  buildPublishArgs,
  describePublishFailure,
  findDacpac,
} from '../src/dacpac.js';

/**
 * @param {Partial<import('../src/types.js').Config>} [overrides]
 * @returns {import('../src/types.js').Config}
 */
function makeConfig(overrides = {}) {
  return /** @type {import('../src/types.js').Config} */ ({
    path: '/tmp/sqlcase.config.yaml',
    dir: '/tmp',
    docker: {
      composeFile: '/tmp/compose.yaml',
      service: 'sqlserver',
      image: 'mcr.microsoft.com/mssql/server:2022-latest',
      platform: 'linux/amd64',
      pid: 'Developer',
      autoStart: true,
      waitTimeoutMs: 180000,
    },
    connection: {
      server: 'localhost',
      port: 14333,
      user: 'sa',
      password: "pa;ss'word",
      database: 'sqlcase_work',
      createDatabase: true,
      options: { encrypt: true, trustServerCertificate: true },
    },
    paths: { schema: null, dacpac: null, seed: null, cases: '/tmp/cases' },
    files: { sqlEncoding: 'utf-8' },
    dacpac: {
      sqlPackage: 'sqlpackage',
      dropObjectsNotInSource: false,
      blockOnPossibleDataLoss: true,
      scriptDatabaseOptions: false,
      ignorePermissions: true,
      ignoreRoleMembership: true,
      ignoreUserSettingsObjects: true,
      ignoreLoginSids: true,
      variables: {},
      timeoutMs: 300000,
    },
    defaults: {
      isolation: 'transaction',
      timeoutMs: 30000,
      ordered: false,
      strictColumns: true,
      tolerance: 0,
    },
    ...overrides,
  });
}

test('findDacpac は実在するファイルだけ返す', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-dacpac-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const config = makeConfig();
  assert.equal(findDacpac(config), null);

  config.paths.dacpac = path.join(dir, 'missing.dacpac');
  assert.equal(findDacpac(config), null);

  const file = path.join(dir, 'App.dacpac');
  await writeFile(file, 'dummy');
  config.paths.dacpac = file;
  assert.equal(findDacpac(config), file);
});

test('接続文字列はパスワードを安全にクォートする', () => {
  const text = buildConnectionString(makeConfig(), 'sqlcase_work');

  assert.match(text, /Server=localhost,14333/);
  assert.match(text, /Initial Catalog=sqlcase_work/);
  assert.match(text, /Password='pa;ss''word'/);
  assert.match(text, /Encrypt=True/);
  assert.match(text, /TrustServerCertificate=True/);
});

test('publish の引数に既定の安全設定が入る', () => {
  const config = makeConfig();
  config.dacpac.variables = { Environment: 'test', Build: '42' };

  const args = buildPublishArgs(config, {
    database: 'sqlcase_work',
    dacpac: '/tmp/db/schema.dacpac',
  });

  assert.ok(args.includes('/Action:Publish'));
  assert.ok(args.includes('/SourceFile:/tmp/db/schema.dacpac'));
  assert.ok(args.includes('/p:CreateNewDatabase=False'));
  assert.ok(args.includes('/p:DropObjectsNotInSource=False'));
  assert.ok(args.includes('/p:BlockOnPossibleDataLoss=True'));
  assert.ok(args.includes('/p:ScriptDatabaseOptions=False'));
  assert.ok(args.includes('/p:IgnorePermissions=True'));
  assert.ok(args.includes('/p:IgnoreRoleMembership=True'));
  assert.ok(args.includes('/p:IgnoreUserSettingsObjects=True'));
  assert.ok(args.includes('/p:IgnoreLoginSids=True'));
  assert.ok(args.includes('/p:CommandTimeout=300'));
  assert.ok(args.includes('/v:Environment=test'));
  assert.ok(args.includes('/v:Build=42'));
  assert.ok(args.some((arg) => arg.startsWith('/TargetConnectionString:Server=localhost,14333')));
});

test('describePublishFailure はエラー行を優先して抜き出す', () => {
  const detail = describePublishFailure({
    stdout: [
      'Publishing database to server localhost',
      '*** Error SQL72014: .Net SqlClient Data Provider: Msg 2714 There is already an object named X',
      '*** Error SQL72045: Script execution error.',
    ].join('\n'),
    stderr: '',
  });

  assert.match(detail, /SQL72014/);
  assert.match(detail, /SQL72045/);
  assert.doesNotMatch(detail, /Publishing database/);
});

test('describePublishFailure はエラー行が無ければ末尾を使う', () => {
  const detail = describePublishFailure({
    stdout: 'one\ntwo\nthree',
    stderr: 'last line',
  });

  assert.match(detail, /three/);
  assert.match(detail, /last line/);
});
