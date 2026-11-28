import test from 'node:test';
import assert from 'node:assert/strict';
import sql from 'mssql';
import { coerceExpected, columnKind, normalizeRecordset } from '../src/case/normalize.js';

/** @returns {Record<string, any>} */
function columns() {
  return {
    id: { index: 0, name: 'id', type: sql.Int },
    amount: { index: 1, name: 'amount', type: sql.Decimal(12, 2) },
    created: { index: 2, name: 'created', type: sql.DateTime2(0) },
    day: { index: 3, name: 'day', type: sql.Date },
    active: { index: 4, name: 'active', type: sql.Bit },
    guid: { index: 5, name: 'guid', type: sql.UniqueIdentifier },
    blob: { index: 6, name: 'blob', type: sql.VarBinary(10) },
  };
}

test('列の型から kind を判定できる', () => {
  assert.equal(columnKind({ index: 0, name: 'a', type: sql.Int }), 'int');
  assert.equal(columnKind({ index: 0, name: 'a', type: sql.Decimal(10, 2) }), 'decimal');
  assert.equal(columnKind({ index: 0, name: 'a', type: sql.DateTime2(0) }), 'datetime');
  assert.equal(columnKind({ index: 0, name: 'a', type: sql.UniqueIdentifier }), 'guid');
  assert.equal(columnKind({ index: 0, name: 'a', type: sql.NVarChar(10) }), 'string');
  assert.equal(columnKind(undefined), 'unknown');
});

test('結果セットを正規化できる', () => {
  const row = {
    id: 1,
    amount: 2200.5,
    created: new Date(Date.UTC(2026, 0, 5, 9, 30, 0)),
    day: new Date(Date.UTC(2026, 0, 5)),
    active: true,
    guid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    blob: Buffer.from([0x0a, 0x0b]),
  };

  const normalized = normalizeRecordset([row], columns());

  assert.deepEqual(normalized.names, ['id', 'amount', 'created', 'day', 'active', 'guid', 'blob']);
  assert.deepEqual(normalized.rows, [
    {
      id: 1,
      amount: 2200.5,
      created: '2026-01-05T09:30:00.000',
      day: '2026-01-05',
      active: true,
      guid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      blob: '0x0a0b',
    },
  ]);
  assert.equal(normalized.kinds.created, 'datetime');
});

test('exclude で列を除外できる', () => {
  const normalized = normalizeRecordset(
    [{ id: 1, amount: 100 }],
    columns(),
    { exclude: ['amount', 'created', 'day', 'active', 'guid', 'blob'] },
  );
  assert.deepEqual(normalized.names, ['id']);
  assert.deepEqual(normalized.rows, [{ id: 1 }]);
});

test('null は null のまま', () => {
  const normalized = normalizeRecordset([{ id: 1, amount: null }], columns());
  assert.equal(normalized.rows[0].amount, null);
});

test('同名の列を検出できる', () => {
  assert.throws(
    () =>
      normalizeRecordset(
        [{ a: 1, c: 2 }],
        {
          a: { index: 0, name: 'a', type: sql.Int },
          c: { index: 2, name: 'c', type: sql.Int },
        },
      ),
    /同名の列/,
  );
});

test('期待値を実列の型に合わせて変換できる', () => {
  assert.deepEqual(coerceExpected('2200.50', 'decimal'), { ok: true, value: 2200.5 });
  assert.deepEqual(coerceExpected('2026-01-05', 'date'), { ok: true, value: '2026-01-05' });
  assert.deepEqual(coerceExpected('2026-01-05 09:30', 'datetime'), {
    ok: true,
    value: '2026-01-05T09:30:00.000',
  });
  assert.deepEqual(coerceExpected('1', 'bit'), { ok: true, value: true });
  assert.deepEqual(coerceExpected('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', 'guid'), {
    ok: true,
    value: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  });
  assert.deepEqual(coerceExpected('0xAB', 'binary'), { ok: true, value: '0xab' });
  assert.deepEqual(coerceExpected(null, 'int'), { ok: true, value: null });
});

test('変換できない期待値は ok: false', () => {
  assert.equal(coerceExpected('abc', 'int').ok, false);
  assert.equal(coerceExpected('', 'int').ok, false);
  assert.equal(coerceExpected('2026-02-30', 'date').ok, false);
  assert.equal(coerceExpected('2', 'bit').ok, false);
  assert.equal(coerceExpected('not-a-guid', 'guid').ok, false);
  assert.equal(coerceExpected('0a0b', 'binary').ok, false);
});

test('タイムゾーン付きの日時は UTC に正規化される', () => {
  assert.deepEqual(coerceExpected('2026-01-05T09:30:00+09:00', 'datetime'), {
    ok: true,
    value: '2026-01-05T00:30:00.000',
  });
});

test('datetimeoffset は UTC の ISO8601（Z 付き）として扱う', () => {
  const normalized = normalizeRecordset(
    [{ t: new Date(Date.UTC(2026, 0, 5, 9, 30, 0)) }],
    { t: { index: 0, name: 't', type: sql.DateTimeOffset } },
  );
  assert.equal(normalized.rows[0].t, '2026-01-05T09:30:00.000Z');
  assert.deepEqual(coerceExpected('2026-01-05 09:30:00', 'datetimeoffset'), {
    ok: true,
    value: '2026-01-05T09:30:00.000Z',
  });
});

