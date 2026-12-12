import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

/**
 * 指定した環境変数の元の値をテスト終了時に戻します。
 * @param {import('node:test').TestContext} t
 * @param {string[]} names
 */
function preserveEnv(t, names) {
  /** @type {Map<string, string | undefined>} */
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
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

test('明示指定した設定ファイルが無ければエラー', async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    () => loadConfig({ cwd: dir, configPath: path.join(dir, 'nope.yaml') }),
    /設定ファイルが見つかりません/,
  );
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

test('.env.local が .env より優先され、実環境変数は上書きされない', async (t) => {
  const dir = await tempDir(t);
  preserveEnv(t, ['TEST_SQLCASE_DOTENV']);
  delete process.env.TEST_SQLCASE_DOTENV;

  await writeFile(path.join(dir, '.env'), 'TEST_SQLCASE_DOTENV=from-dotenv\n');
  await writeFile(path.join(dir, '.env.local'), 'TEST_SQLCASE_DOTENV=from-local\n');
  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_DOTENV}\n',
  );

  let config = await loadConfig({ cwd: dir });
  assert.equal(config.connection.password, 'from-local');

  process.env.TEST_SQLCASE_DOTENV = 'from-real-env';
  config = await loadConfig({ cwd: dir });
  assert.equal(config.connection.password, 'from-real-env');
});

test('設定ファイルが無ければ環境変数と既定値で解決し、同梱composeを使う', async (t) => {
  const dir = await tempDir(t);
  preserveEnv(t, ['SQLCASE_SA_PASSWORD', 'SQLCASE_PORT', 'SQLCASE_IMAGE', 'SQLCASE_CONFIG']);
  delete process.env.SQLCASE_CONFIG;
  process.env.SQLCASE_SA_PASSWORD = 'env-secret';
  process.env.SQLCASE_PORT = '15001';
  process.env.SQLCASE_IMAGE = 'example/sql-image:tag';
  // プロジェクト側の無関係な compose.yaml があっても拾わないこと
  await writeFile(path.join(dir, 'compose.yaml'), 'services: {}\n');

  const config = await loadConfig({ cwd: dir });

  assert.equal(config.connection.password, 'env-secret');
  assert.equal(config.connection.port, 15001);
  assert.equal(config.connection.server, 'localhost');
  assert.equal(config.connection.database, 'sqlcase_work');
  assert.equal(config.docker.image, 'example/sql-image:tag');
  assert.equal(config.paths.schema, path.join(dir, 'db', 'schema'));
  assert.equal(config.paths.cases, path.join(dir, 'cases'));
  assert.notEqual(config.docker.composeFile, path.join(dir, 'compose.yaml'));
  assert.equal(path.basename(config.docker.composeFile), 'compose.yaml');
  assert.equal(existsSync(config.docker.composeFile), true);
});

test('設定ファイルが無くパスワードも未設定ならエラー', async (t) => {
  const dir = await tempDir(t);
  preserveEnv(t, ['SQLCASE_SA_PASSWORD', 'SQLCASE_CONFIG']);
  delete process.env.SQLCASE_SA_PASSWORD;
  delete process.env.SQLCASE_CONFIG;

  await assert.rejects(() => loadConfig({ cwd: dir }), /connection\.password/);
});

test('composeFile未指定時はローカルcompose.yamlを優先し、無ければ同梱を使う', async (t) => {
  preserveEnv(t, ['TEST_SQLCASE_PW', 'SQLCASE_CONFIG']);
  delete process.env.SQLCASE_CONFIG;
  process.env.TEST_SQLCASE_PW = 'secret';

  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'compose.yaml'), 'services: {}\n');
  await writeFile(
    path.join(dir, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\n',
  );
  let config = await loadConfig({ cwd: dir });
  assert.equal(config.docker.composeFile, path.join(dir, 'compose.yaml'));

  const dir2 = await tempDir(t);
  await writeFile(
    path.join(dir2, 'sqlcase.config.yaml'),
    'connection:\n  password: ${TEST_SQLCASE_PW}\n',
  );
  config = await loadConfig({ cwd: dir2 });
  assert.equal(path.basename(config.docker.composeFile), 'compose.yaml');
  assert.equal(existsSync(config.docker.composeFile), true);
  assert.notEqual(config.docker.composeFile, path.join(dir2, 'compose.yaml'));
});
