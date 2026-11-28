import test from 'node:test';
import assert from 'node:assert/strict';
import sql from 'mssql';
import {
  coerceParamValue,
  parseParam,
  parseParams,
  resolveType,
} from '../src/sql/types.js';

test('基本的な型を解決できる', () => {
  assert.equal(resolveType('Int', 'p').type.declaration, 'int');
  assert.equal(resolveType('sql.BigInt', 'p').type.declaration, 'bigint');
  assert.equal(resolveType('bool', 'p').type.declaration, 'bit');
  assert.equal(resolveType('UniqueIdentifier', 'p').type.declaration, 'uniqueidentifier');
});

test('長さ付きの型を解決できる', () => {
  const nvarchar = resolveType('NVarChar(50)', 'p');
  assert.equal(nvarchar.type.declaration, 'nvarchar');
  assert.equal(nvarchar.length, 50);

  const max = resolveType('varchar(max)', 'p');
  assert.equal(max.type.declaration, 'varchar');
  assert.equal(max.length, sql.MAX);
});

test('精度・位取り付きの型を解決できる', () => {
  const decimal = resolveType('Decimal(10,2)', 'p');
  assert.equal(decimal.type.declaration, 'decimal');
  assert.equal(decimal.precision, 10);
  assert.equal(decimal.scale, 2);

  const datetime2 = resolveType('DateTime2(3)', 'p');
  assert.equal(datetime2.type.declaration, 'datetime2');
  assert.equal(datetime2.scale, 3);
});

test('不正な型指定はエラー', () => {
  assert.throws(() => resolveType('Varchar', 'p'), /長さが必要/);
  assert.throws(() => resolveType('NVarChar(9999)', 'p'), /1〜4000/);
  assert.throws(() => resolveType('Char(max)', 'p'), /max は指定できません/);
  assert.throws(() => resolveType('Decimal(40,2)', 'p'), /1〜38/);
  assert.throws(() => resolveType('Decimal(10,11)', 'p'), /位取り/);
  assert.throws(() => resolveType('UnknownType', 'p'), /未対応の型/);
  assert.throws(() => resolveType('Int(1)', 'p'), /引数を指定できません/);
});

test('params を型付き・型なしで解釈できる', () => {
  const params = parseParams(
    {
      id: { type: 'Int', value: 1 },
      name: { type: 'NVarChar(20)', value: '山田' },
      raw: 42,
      onlyValue: { value: true },
      nullable: { type: 'Int', value: null },
    },
    'params',
  );

  assert.deepEqual(
    params.map((p) => ({ name: p.name, value: p.value, declaration: p.type?.type.declaration ?? null })),
    [
      { name: 'id', value: 1, declaration: 'int' },
      { name: 'name', value: '山田', declaration: 'nvarchar' },
      { name: 'raw', value: 42, declaration: null },
      { name: 'onlyValue', value: true, declaration: null },
      { name: 'nullable', value: null, declaration: 'int' },
    ],
  );
});

test('パラメータ名の先頭 @ は外し、不正な名前はエラー', () => {
  assert.equal(parseParam('@userId', { type: 'Int', value: 1 }, 'p').name, 'userId');
  assert.throws(() => parseParam('user id', { type: 'Int', value: 1 }, 'p'), /パラメータ名/);
  assert.throws(() => parseParam('1st', { type: 'Int', value: 1 }, 'p'), /パラメータ名/);
});

test('未知のキーはエラー', () => {
  assert.throws(
    () => parseParam('id', { type: 'Int', value: 1, typo: true }, 'p'),
    /未知のキー/,
  );
});

test('type と precision / scale を併用できる', () => {
  const param = parseParam('amount', { type: 'Decimal', precision: 10, scale: 2, value: '1.50' }, 'p');
  assert.equal(param.type.precision, 10);
  assert.equal(param.type.scale, 2);
  assert.equal(param.value, 1.5);
});

test('日付文字列は UTC の壁時計として Date に変換される', () => {
  const type = resolveType('DateTime2(0)', 'p');
  const value = /** @type {Date} */ (coerceParamValue('2026-01-05T09:30:00', type, 'p'));
  assert.ok(value instanceof Date);
  assert.equal(value.toISOString(), '2026-01-05T09:30:00.000Z');
});

test('date 型は時刻を切り捨てる', () => {
  const type = resolveType('Date', 'p');
  const value = /** @type {Date} */ (coerceParamValue('2026-01-05T09:30:00', type, 'p'));
  assert.equal(value.toISOString(), '2026-01-05T00:00:00.000Z');
});

test('存在しない日付はエラー', () => {
  const type = resolveType('Date', 'p');
  assert.throws(() => coerceParamValue('2026-02-30', type, 'p'), /存在しない日付/);
  assert.throws(() => coerceParamValue('2026/01/01', type, 'p'), /書式が不正/);
});

test('time 型は 1970-01-01 の Date になる', () => {
  const type = resolveType('Time(3)', 'p');
  const value = /** @type {Date} */ (coerceParamValue('09:30:00.5', type, 'p'));
  assert.equal(value.toISOString(), '1970-01-01T09:30:00.500Z');
});

test('bit / decimal / varbinary の値を変換できる', () => {
  assert.equal(coerceParamValue('1', resolveType('Bit', 'p'), 'p'), true);
  assert.equal(coerceParamValue('false', resolveType('Bit', 'p'), 'p'), false);
  assert.equal(coerceParamValue('2200.50', resolveType('Decimal(12,2)', 'p'), 'p'), 2200.5);

  const buffer = /** @type {Buffer} */ (coerceParamValue('0x0a0b', resolveType('VarBinary(10)', 'p'), 'p'));
  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.toString('hex'), '0a0b');

  assert.throws(() => coerceParamValue('0a0b', resolveType('VarBinary(10)', 'p'), 'p'), /16 進文字列/);
  assert.throws(() => coerceParamValue('abc', resolveType('Int', 'p'), 'p'), /数値に変換できません/);
  assert.throws(() => coerceParamValue('', resolveType('Int', 'p'), 'p'), /数値に変換できません/);
});

test('bigint は文字列のまま渡せる', () => {
  const value = coerceParamValue('9223372036854775807', resolveType('BigInt', 'p'), 'p');
  assert.equal(value, '9223372036854775807');
});
