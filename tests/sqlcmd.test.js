import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { batchOnError, preprocessSqlcmdScript } from '../src/sql/sqlcmd.js';
import { applySqlFiles, loadSqlDirectory } from '../src/sql/runner.js';
import { splitBatches } from '../src/sql/splitter.js';

test(':setvar と $(var) を展開し、行数を維持する', () => {
  const input = ':setvar Schema dbo\nSELECT * FROM $(Schema).t\n';
  const { text, onErrorByLine } = preprocessSqlcmdScript(input, { file: 'schema.sql' });

  assert.equal(text, '\nSELECT * FROM dbo.t\n');
  assert.deepEqual(onErrorByLine, ['exit', 'exit', 'exit']);
});

test('変数名は大文字小文字を区別しない', () => {
  const { text } = preprocessSqlcmdScript(':setvar Foo Bar\nSELECT $(foo), $(FOO)', {
    file: 'schema.sql',
  });
  assert.equal(text, '\nSELECT Bar, Bar');
});

test('引用符付きの値はスペースを保ったまま展開する', () => {
  const { text } = preprocessSqlcmdScript(':setvar Name "My Table"\nSELECT $(Name)', {
    file: 'schema.sql',
  });
  assert.equal(text, '\nSELECT My Table');
});

test('設定の変数を :setvar で上書きできる', () => {
  const configured = preprocessSqlcmdScript('SELECT $(x)', {
    file: 'schema.sql',
    variables: { x: 'config' },
  });
  assert.equal(configured.text, 'SELECT config');

  const overridden = preprocessSqlcmdScript(':setvar x local\nSELECT $(x)', {
    file: 'schema.sql',
    variables: { x: 'config' },
  });
  assert.equal(overridden.text, '\nSELECT local');
});

test(':setvar の値の中の変数も展開する', () => {
  const { text } = preprocessSqlcmdScript(
    ':setvar A foo\n:setvar B $(A)bar\nSELECT $(B)',
    { file: 'schema.sql' },
  );
  assert.equal(text, '\n\nSELECT foobar');
});

test('未定義の変数はファイル名と行番号付きでエラー', () => {
  assert.throws(
    () => preprocessSqlcmdScript('SELECT 1\nSELECT $(missing)', { file: 'db/schema/001.sql' }),
    /db\/schema\/001\.sql:2: sqlcmd 変数 \$\(missing\) が定義されていません/,
  );
});

test('未対応のディレクティブはエラー', () => {
  assert.throws(
    () => preprocessSqlcmdScript(':r ./tables.sql', { file: 'schema.sql' }),
    /schema\.sql:1: sqlcmd の :r は未対応です/,
  );
  assert.throws(
    () => preprocessSqlcmdScript(':connect server', { file: 'schema.sql' }),
    /:connect は未対応です/,
  );
});

test('シェルコマンド（!!）は実行しない', () => {
  assert.throws(
    () => preprocessSqlcmdScript('!! rm -rf /', { file: 'schema.sql' }),
    /シェルコマンド（!!）は sqlcase では実行できません/,
  );
});

test(':on error ignore は以降のバッチに適用される', () => {
  const input = 'SELECT 1\nGO\n:on error ignore\nSELECT 2\nGO\nSELECT 3';
  const { text, onErrorByLine } = preprocessSqlcmdScript(input, { file: 'schema.sql' });

  assert.equal(text, 'SELECT 1\nGO\n\nSELECT 2\nGO\nSELECT 3');

  const batches = splitBatches(text);
  assert.equal(batches.length, 3);
  assert.equal(batchOnError(batches[0], onErrorByLine), 'exit');
  assert.equal(batchOnError(batches[1], onErrorByLine), 'ignore');
  assert.equal(batchOnError(batches[2], onErrorByLine), 'ignore');
});

test(':on error exit で既定に戻せる', () => {
  const input = ':on error ignore\nSELECT 1\nGO\n:on error exit\nSELECT 2';
  const { text, onErrorByLine } = preprocessSqlcmdScript(input, { file: 'schema.sql' });
  const batches = splitBatches(text);

  assert.equal(batchOnError(batches[0], onErrorByLine), 'ignore');
  assert.equal(batchOnError(batches[1], onErrorByLine), 'exit');
});

test(':setvar / :on error の書式エラー', () => {
  assert.throws(() => preprocessSqlcmdScript(':setvar', { file: 'f.sql' }), /:setvar の書式/);
  assert.throws(() => preprocessSqlcmdScript(':setvar 1bad x', { file: 'f.sql' }), /変数名/);
  assert.throws(() => preprocessSqlcmdScript(':on error', { file: 'f.sql' }), /:on error の書式/);
  assert.throws(() => preprocessSqlcmdScript(':on error foo', { file: 'f.sql' }), /:on error の書式/);
});

test('ディレクティブが無ければ本文は変わらない（BOM は除去）', () => {
  const input = '\uFEFFSELECT 1\nGO\nSELECT 2';
  const { text } = preprocessSqlcmdScript(input, { file: 'schema.sql' });
  assert.equal(text, 'SELECT 1\nGO\nSELECT 2');
});

test('値のない :setvar は変数を削除する', () => {
  assert.throws(
    () => preprocessSqlcmdScript(':setvar A 1\n:setvar A\nSELECT $(A)', { file: 'f.sql' }),
    /sqlcmd 変数 \$\(A\) が定義されていません/,
  );
});

test('loadSqlDirectory は schema を sqlcmd 前処理して読み込む', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-sqlcmd-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(
    path.join(dir, '001_schema.sql'),
    ':setvar S dbo\n:on error ignore\nCREATE TABLE $(S).t (id INT);\nGO\nSELECT 1',
  );

  const files = await loadSqlDirectory(dir, 'utf-8', {
    sqlcmd: { enabled: true, variables: {} },
  });

  assert.equal(files.length, 1);
  assert.equal(files[0].batches.length, 2);
  assert.equal(files[0].batches[0].sql, '\n\nCREATE TABLE dbo.t (id INT);');
  assert.equal(files[0].batches[0].onError, 'ignore');
  assert.equal(files[0].batches[1].sql, 'SELECT 1');
  assert.equal(files[0].batches[1].onError, 'ignore');
});

test(':on error ignore のバッチはエラー後も実行を継続する', async () => {
  /** @type {string[]} */
  const executed = [];
  /** @type {string[]} */
  const logs = [];

  const target = /** @type {any} */ ({
    request() {
      /** @type {(info: { message: string, lineNumber: number }) => void} */
      let infoHandler = () => {};
      return {
        on(/** @type {string} */ event, /** @type {any} */ handler) {
          if (event === 'info') infoHandler = handler;
          return this;
        },
        async batch(/** @type {string} */ sql) {
          executed.push(sql);
          if (sql === 'GOOD') infoHandler({ message: 'from-good', lineNumber: 1 });
          if (sql === 'BAD') {
            const error = /** @type {any} */ (new Error('bad batch'));
            error.number = 50000;
            error.lineNumber = 1;
            throw error;
          }
        },
      };
    },
  });

  await applySqlFiles(
    target,
    [
      {
        file: 'schema.sql',
        batches: [
          { sql: 'BAD', startLine: 1, onError: 'ignore' },
          { sql: 'GOOD', startLine: 2, onError: 'exit' },
        ],
      },
    ],
    { onLog: (message) => logs.push(message) },
  );

  assert.deepEqual(executed, ['BAD', 'GOOD']);
  assert.match(logs[0], /:on error ignore/);
  assert.match(logs[0], /bad batch/);
  // PRINT 相当の info メッセージは位置付きでログへ転送される
  assert.match(logs[1], /^\[PRINT\] schema\.sql:2 from-good$/);
});

test('sqlcmd.enabled: false なら前処理しない', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-sqlcmd-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(path.join(dir, '001_schema.sql'), ':setvar S dbo\nSELECT $(S)');

  const files = await loadSqlDirectory(dir, 'utf-8', {
    sqlcmd: { enabled: false, variables: {} },
  });

  assert.equal(files[0].batches[0].sql, ':setvar S dbo\nSELECT $(S)');
});
