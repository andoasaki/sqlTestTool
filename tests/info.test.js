import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { formatInfoMessage } from '../src/sql/runner.js';

const file = path.join(process.cwd(), 'db/schema/001.sql');

test('ファイルと行番号から位置付きで整形する', () => {
  const text = formatInfoMessage({ message: 'hello', lineNumber: 3 }, { file, startLine: 10 });
  assert.equal(text, '[PRINT] db/schema/001.sql:12 hello');
});

test('ファイルが無ければ位置なしで整形する', () => {
  assert.equal(formatInfoMessage({ message: 'hello', lineNumber: 3 }), '[PRINT] hello');
});

test('行番号が無ければ開始行で整形する', () => {
  assert.equal(
    formatInfoMessage({ message: 'x' }, { file, startLine: 5 }),
    '[PRINT] db/schema/001.sql:5 x',
  );
  assert.equal(
    formatInfoMessage({ message: 'x', lineNumber: 0 }, { file, startLine: 5 }),
    '[PRINT] db/schema/001.sql:5 x',
  );
});

test('開始行が無ければ1行目として整形する', () => {
  assert.equal(
    formatInfoMessage({ message: 'x', lineNumber: 2 }, { file }),
    '[PRINT] db/schema/001.sql:2 x',
  );
});

test('複数行メッセージはそのまま保持する', () => {
  assert.equal(formatInfoMessage({ message: 'a\nb' }), '[PRINT] a\nb');
});
