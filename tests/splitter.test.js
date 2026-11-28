import test from 'node:test';
import assert from 'node:assert/strict';
import { splitBatches } from '../src/sql/splitter.js';

test('GO で 2 つのバッチに分割し、開始行を記録する', () => {
  const batches = splitBatches('SELECT 1\nGO\nSELECT 2\n');
  assert.equal(batches.length, 2);
  assert.deepEqual(
    batches.map((b) => b.startLine),
    [1, 3],
  );
  assert.equal(batches[0].sql, 'SELECT 1');
  assert.equal(batches[1].sql, 'SELECT 2\n');
});

test('GO の大文字小文字・前後の空白・行末コメントを許容する', () => {
  const batches = splitBatches('SELECT 1\n  gO   -- 区切り\nSELECT 2');
  assert.equal(batches.length, 2);
  assert.equal(batches[0].sql, 'SELECT 1');
  assert.equal(batches[1].sql, 'SELECT 2');
});

test('文字列リテラル内の GO は分割しない', () => {
  const batches = splitBatches("SELECT 'GO' AS x\nGO\nSELECT 2");
  assert.equal(batches.length, 2);
  assert.equal(batches[0].sql, "SELECT 'GO' AS x");
});

test('複数行にまたがる文字列リテラル内の GO は分割しない', () => {
  const sql = "SELECT '\nGO\n' AS x\nGO\nSELECT 2";
  const batches = splitBatches(sql);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].startLine, 1);
  assert.equal(batches[1].startLine, 5);
  assert.match(batches[0].sql, /GO/);
});

test('引用識別子 [GO] は分割しない', () => {
  const batches = splitBatches('SELECT [GO] FROM dbo.t\nGO\nSELECT 2');
  assert.equal(batches.length, 2);
  assert.equal(batches[0].sql, 'SELECT [GO] FROM dbo.t');
});

test('ブロックコメント（ネスト含む）内の GO は分割しない', () => {
  const sql = '/*\n/* inner */\nGO\n*/\nSELECT 1';
  const batches = splitBatches(sql);
  assert.equal(batches.length, 1);
  assert.match(batches[0].sql, /SELECT 1/);
});

test('行コメント内の GO は分割しない', () => {
  const batches = splitBatches('-- GO\nSELECT 1\nGO\nSELECT 2');
  assert.equal(batches.length, 2);
  assert.match(batches[0].sql, /-- GO/);
});

test('GO の繰り返し指定はエラー', () => {
  assert.throws(() => splitBatches('SELECT 1\nGO 3\nSELECT 2'), /GO 3/);
});

test('CRLF でも分割できる', () => {
  const batches = splitBatches('SELECT 1\r\nGO\r\nSELECT 2\r\n');
  assert.equal(batches.length, 2);
  assert.equal(batches[0].sql, 'SELECT 1');
});

test('GO が無ければ 1 バッチ', () => {
  const batches = splitBatches('SELECT 1\nSELECT 2');
  assert.equal(batches.length, 1);
  assert.equal(batches[0].sql, 'SELECT 1\nSELECT 2');
});

test('空・コメントだけの入力は 0 バッチ', () => {
  assert.equal(splitBatches('').length, 0);
  assert.equal(splitBatches('\n\n  \n').length, 0);
  assert.equal(splitBatches('\nGO\n\n').length, 0);
});

test('エスケープされた引用符（"" と ]]）を正しく扱う', () => {
  const batches = splitBatches("SELECT 'it''s GO'\nGO\nSELECT [a]]GO]\nGO\nSELECT 3");
  assert.equal(batches.length, 3);
  assert.equal(batches[0].sql, "SELECT 'it''s GO'");
  assert.equal(batches[1].sql, 'SELECT [a]]GO]');
});

test('BOM を除去する', () => {
  const batches = splitBatches('\uFEFFSELECT 1\nGO\nSELECT 2');
  assert.equal(batches.length, 2);
  assert.equal(batches[0].sql, 'SELECT 1');
});
