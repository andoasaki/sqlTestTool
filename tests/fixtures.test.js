import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { loadAllCases } from '../src/case/loader.js';
import { loadSqlDirectory } from '../src/sql/runner.js';

const repoRoot = process.cwd();

test('同梱の設定・スキーマ・ケースを読み込める', async () => {
  const config = await loadConfig({ cwd: repoRoot });

  const schemaFiles = await loadSqlDirectory(config.paths.schema, config.files.sqlEncoding, {
    sqlcmd: config.sqlcmd,
  });
  const seedFiles = await loadSqlDirectory(config.paths.seed);
  assert.ok(schemaFiles.length >= 1);
  assert.ok(seedFiles.length >= 1);
  assert.ok(schemaFiles.every((file) => file.batches.length > 0));

  const cases = await loadAllCases(config);
  assert.equal(cases.length, 6);

  for (const spec of cases) {
    assert.ok(spec.querySql.trim().length > 0, `${spec.id} の query.sql が空`);
    assert.ok(spec.expect.rows !== null || spec.expect.rowCount !== null, `${spec.id} に期待値がない`);
  }

  const withSetup = cases.filter((spec) => spec.setupSql !== null);
  assert.ok(withSetup.length >= 2);

  const itemCase = cases.find((spec) => spec.id === 'order/list_items_by_order');
  assert.ok(itemCase);
  assert.equal(itemCase.params.length, 1);
  assert.equal(itemCase.params[0].name, 'orderId');
  assert.equal(itemCase.params[0].value, 2001);
  assert.equal(itemCase.setupPath, path.join(config.paths.cases, 'order/list_items_by_order/setup.sql'));

  const dateCase = cases.find((spec) => spec.id === 'order/list_since_date');
  assert.ok(dateCase);
  assert.ok(dateCase.params[0].value instanceof Date);
  assert.equal(dateCase.params[0].value.toISOString(), '2026-01-01T00:00:00.000Z');
});
