import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqlcaseError, normalizeEncoding, readSqlFile } from '../src/util.js';
import { loadConfig } from '../src/config.js';
import { loadAllCases, loadCase } from '../src/case/loader.js';
import { loadSqlDirectory } from '../src/sql/runner.js';

// cp932 での "東京都"
const CP932_TOKYO = Buffer.from([0x93, 0x8c, 0x8b, 0x9e, 0x93, 0x73]);

/**
 * ASCII 部分と cp932 の「東京都」を連結した SQL を作ります。
 * @param {string} prefix
 * @param {string} [suffix]
 * @returns {Buffer}
 */
function cp932Line(prefix, suffix = '') {
  return Buffer.concat([Buffer.from(prefix, 'ascii'), CP932_TOKYO, Buffer.from(suffix, 'ascii')]);
}

/**
 * @param {import('node:test').TestContext} t
 * @returns {Promise<string>}
 */
async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlcase-encoding-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('normalizeEncoding は別名を正規化し、未知の値はエラーにする', () => {
  assert.equal(normalizeEncoding('utf-8'), 'utf-8');
  assert.equal(normalizeEncoding('UTF8'), 'utf-8');
  assert.equal(normalizeEncoding('shift_jis'), 'shift_jis');
  assert.equal(normalizeEncoding('Shift-JIS'), 'shift_jis');
  assert.equal(normalizeEncoding('sjis'), 'shift_jis');
  assert.equal(normalizeEncoding('cp932'), 'shift_jis');
  assert.equal(normalizeEncoding('Windows-31J'), 'shift_jis');
  assert.throws(() => normalizeEncoding('euc-jp'), SqlcaseError);
});

test('SQL ファイルは既定で UTF-8、指定すると Shift_JIS として読む', async (t) => {
  const dir = await tempDir(t);
  const utf8File = path.join(dir, 'utf8.sql');
  const sjisFile = path.join(dir, 'sjis.sql');
  const expected = "SELECT N'東京都' AS prefecture\n";

  await writeFile(utf8File, expected);
  await writeFile(sjisFile, cp932Line("SELECT N'", "' AS prefecture\n"));

  assert.equal(await readSqlFile(utf8File), expected);
  assert.equal(await readSqlFile(utf8File, 'utf-8'), expected);
  assert.equal(await readSqlFile(sjisFile, 'shift_jis'), expected);

  // 既定の UTF-8 では cp932 のバイト列をデコードできない
  await assert.rejects(readSqlFile(sjisFile), SqlcaseError);
});

test('BOM がある場合は設定より BOM の文字コードを優先する', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'bom.sql');
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);

  await writeFile(file, Buffer.concat([bom, Buffer.from("SELECT N'東京都'", 'utf8')]));

  assert.equal(await readSqlFile(file, 'shift_jis'), "SELECT N'東京都'");
});

test('デコードできないバイト列はファイル名付きのエラーになる', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'broken.sql');
  await writeFile(file, Buffer.from([0x53, 0x45, 0x4c, 0x45, 0x43, 0x54, 0x20, 0xff, 0x0a]));

  await assert.rejects(
    readSqlFile(file, 'shift_jis'),
    (error) =>
      error instanceof SqlcaseError &&
      error.message.includes(file) &&
      error.message.includes('shift_jis'),
  );
});

test('files.sqlEncoding は既定 utf-8、shift_jis を指定できる', async (t) => {
  const dir = await tempDir(t);
  const configPath = path.join(dir, 'sqlcase.config.yaml');
  const base = ['connection:', '  password: secret'].join('\n');

  await writeFile(configPath, `${base}\n`);
  let config = await loadConfig({ cwd: dir });
  assert.equal(config.files.sqlEncoding, 'utf-8');

  await writeFile(configPath, `${base}\nfiles:\n  sqlEncoding: sjis\n`);
  config = await loadConfig({ cwd: dir });
  assert.equal(config.files.sqlEncoding, 'shift_jis');

  await writeFile(configPath, `${base}\nfiles:\n  sqlEncoding: euc-jp\n`);
  await assert.rejects(loadConfig({ cwd: dir }), SqlcaseError);
});

test('loadSqlDirectory は指定した文字コードで SQL を読む', async (t) => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, '001_tokyo.sql'), cp932Line('-- ', '\nSELECT 1\nGO\nSELECT 2\n'));

  const files = await loadSqlDirectory(dir, 'shift_jis');
  assert.equal(files.length, 1);
  assert.equal(files[0].batches.length, 2);
  assert.equal(files[0].batches[0].sql, '-- 東京都\nSELECT 1');
  assert.equal(files[0].batches[1].sql, 'SELECT 2\n');
});

test('loadCase は query.sql / setup.sql を指定した文字コードで読む', async (t) => {
  const root = await tempDir(t);
  const caseDir = path.join(root, 'demo', 'sjis');
  await mkdir(caseDir, { recursive: true });
  await writeFile(path.join(caseDir, 'case.yaml'), ['expect:', '  rowCount: 1'].join('\n'));
  await writeFile(path.join(caseDir, 'query.sql'), cp932Line("SELECT N'", "' AS prefecture\n"));
  await writeFile(path.join(caseDir, 'setup.sql'), cp932Line('-- ', '\nSELECT 1\n'));

  const defaults = {
    isolation: 'transaction',
    timeoutMs: 30_000,
    ordered: false,
    strictColumns: true,
    tolerance: 0,
  };
  const spec = await loadCase(caseDir, root, { defaults, sqlEncoding: 'shift_jis' });

  assert.equal(spec.querySql, "SELECT N'東京都' AS prefecture\n");
  assert.equal(spec.setupSql, '-- 東京都\nSELECT 1\n');
});

test('loadAllCases は設定の文字コードで SQL を読む', async (t) => {
  const root = await tempDir(t);
  const caseDir = path.join(root, 'cases', 'demo');
  await mkdir(caseDir, { recursive: true });
  await writeFile(path.join(caseDir, 'case.yaml'), ['expect:', '  rowCount: 1'].join('\n'));
  await writeFile(path.join(caseDir, 'query.sql'), cp932Line("SELECT N'", "' AS prefecture\n"));
  await writeFile(
    path.join(root, 'sqlcase.config.yaml'),
    [
      'connection:',
      '  password: secret',
      'paths:',
      '  cases: ./cases',
      'files:',
      '  sqlEncoding: shift_jis',
    ].join('\n'),
  );

  const config = await loadConfig({ cwd: root });
  const cases = await loadAllCases(config);

  assert.equal(cases.length, 1);
  assert.equal(cases[0].querySql, "SELECT N'東京都' AS prefecture\n");
});
