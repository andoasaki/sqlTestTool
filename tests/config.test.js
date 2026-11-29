import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

/**
 * @param {import('node:test').TestContext} t
 * @returns {Promise<string>}
 */
async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-config-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('設定を読み込み、パスと既定値を解決する', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  delete process.env.TEST_SQLCASE_PORT;
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    [
      'docker:',
      '  composeFile: ./compose.yaml',
      'connection:',
      '  password: ${TEST_SQLCASE_PW}',
      '  port: ${TEST_SQLCASE_PORT:-15000}',
      'paths:',
      '  schema: ./db/schema',
      '  seed: null',
      '  cases: ./cases',
      'defaults:',
      '  isolation: database',
      '  tolerance: 0.01',
    ].join('\n'),
  );

  const config = await loadConfig({ cwd: dir });

  assert.equal(config.connection.password, 'secret');
  assert.equal(config.connection.port, 15000);
  assert.equal(config.connection.database, 'sqlcase_work');
  assert.equal(config.connection.createDatabase, true);
  assert.equal(config.docker.composeFile, path.join(dir, 'compose.yaml'));
  assert.equal(config.paths.schema, path.join(dir, 'db', 'schema'));
  assert.equal(config.paths.dacpac, path.join(dir, 'db', 'schema.dacpac'));
  assert.equal(config.paths.seed, null);
  assert.equal(config.paths.cases, path.join(dir, 'cases'));
  assert.equal(config.sqlcmd.enabled, true);
  assert.deepEqual(config.sqlcmd.variables, {});
  assert.equal(config.dacpac.sqlPackage, 'sqlpackage');
  assert.equal(config.dacpac.dropObjectsNotInSource, false);
  assert.equal(config.dacpac.blockOnPossibleDataLoss, true);
  assert.equal(config.dacpac.scriptDatabaseOptions, false);
  assert.deepEqual(config.dacpac.variables, {});
  assert.equal(config.dacpac.timeoutMs, 300000);
  assert.equal(config.defaults.isolation, 'database');
  assert.equal(config.defaults.tolerance, 0.01);
  assert.equal(config.defaults.strictColumns, true);
});

test('未設定の環境変数はエラー', async (t) => {
  const dir = await tempDir(t);
  delete process.env.TEST_SQLCASE_UNSET;

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_UNSET}\n',
  );

  await assert.rejects(() => loadConfig({ cwd: dir }), /TEST_SQLCASE_UNSET/);
});

test('.env から環境変数を読み込む', async (t) => {
  const dir = await tempDir(t);
  delete process.env.TEST_SQLCASE_DOTENV;
  t.after(() => {
    delete process.env.TEST_SQLCASE_DOTENV;
  });

  await writeFile(path.join(dir, '.env'), 'TEST_SQLCASE_DOTENV=from-dotenv\n');
  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_DOTENV}\n',
  );

  const config = await loadConfig({ cwd: dir });
  assert.equal(config.connection.password, 'from-dotenv');
});

test('パスワードが空ならエラー', async (t) => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'sqlcase.config.yaml'), 'connection:\n  password: ""\n');
  await assert.rejects(() => loadConfig({ cwd: dir }), /connection\.password/);
});

test('isolation の値が不正ならエラー', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\ndefaults:\n  isolation: transaction2\n',
  );

  await assert.rejects(() => loadConfig({ cwd: dir }), /defaults\.isolation/);
});

test('設定ファイルが無ければヒント付きでエラー', async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(() => loadConfig({ cwd: dir }), /設定ファイルが見つかりません/);
});

test('dacpac の設定を読み込む', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    [
      'connection:',
      '  password: ${TEST_SQLCASE_PW}',
      'paths:',
      '  dacpac: ./artifacts/App.dacpac',
      'dacpac:',
      '  sqlPackage: /usr/local/bin/sqlpackage',
      '  dropObjectsNotInSource: true',
      '  variables:',
      '    Environment: test',
      '    Build: 42',
    ].join('\n'),
  );

  const config = await loadConfig({ cwd: dir });

  assert.equal(config.paths.dacpac, path.join(dir, 'artifacts', 'App.dacpac'));
  assert.equal(config.dacpac.sqlPackage, '/usr/local/bin/sqlpackage');
  assert.equal(config.dacpac.dropObjectsNotInSource, true);
  // 未指定のキーは既定値
  assert.equal(config.dacpac.blockOnPossibleDataLoss, true);
  assert.equal(config.dacpac.ignorePermissions, true);
  assert.deepEqual(config.dacpac.variables, { Environment: 'test', Build: '42' });
});

test('paths.dacpac に null を指定すると無効になる', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\npaths:\n  dacpac: null\n',
  );

  const config = await loadConfig({ cwd: dir });
  assert.equal(config.paths.dacpac, null);
});

test('dacpac.variables がマップでなければエラー', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\ndacpac:\n  variables: [a, b]\n',
  );

  await assert.rejects(() => loadConfig({ cwd: dir }), /dacpac\.variables/);
});

test('sqlcmd の設定を読み込む', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    [
      'connection:',
      '  password: ${TEST_SQLCASE_PW}',
      'sqlcmd:',
      '  enabled: false',
      '  variables:',
      '    SchemaName: dbo',
      '    Build: 42',
    ].join('\n'),
  );

  const config = await loadConfig({ cwd: dir });
  assert.equal(config.sqlcmd.enabled, false);
  assert.deepEqual(config.sqlcmd.variables, { SchemaName: 'dbo', Build: '42' });
});

test('sqlcmd.variables の変数名が不正ならエラー', async (t) => {
  const dir = await tempDir(t);
  process.env.TEST_SQLCASE_PW = 'secret';
  t.after(() => {
    delete process.env.TEST_SQLCASE_PW;
  });

  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\nsqlcmd:\n  variables:\n    1bad: x\n',
  );

  await assert.rejects(() => loadConfig({ cwd: dir }), /sqlcmd\.variables\.1bad/);
});
