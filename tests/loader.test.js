import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSqlDirectory } from '../src/sql/runner.js';

/**
 * @param {import('node:test').TestContext} t
 */
async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-loader-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('存在しないディレクトリは空配列（ステップをスキップ）', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(await loadSqlDirectory(path.join(dir, 'missing')), []);
});

test('パスが null なら空配列', async () => {
  assert.deepEqual(await loadSqlDirectory(null), []);
});

test('*.sql をファイル名順に読み、GO で分割する', async (t) => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'b.sql'), 'SELECT 2;\n');
  await writeFile(path.join(dir, 'a.sql'), 'SELECT 1;\nGO\nSELECT 3;\n');
  await writeFile(path.join(dir, 'c.txt'), 'SELECT 4;\n');

  const files = await loadSqlDirectory(dir);

  assert.deepEqual(
    files.map((file) => path.basename(file.file)),
    ['a.sql', 'b.sql'],
  );
  assert.equal(files[0].batches.length, 2);
  assert.equal(files[1].batches.length, 1);
});
