import test from 'node:test';
import assert from 'node:assert/strict';
import { compareCase } from '../src/case/compare.js';

/**
 * @param {Partial<import('../src/types.js').CompareOptions>} [overrides]
 * @returns {import('../src/types.js').CompareOptions}
 */
function compareOptions(overrides = {}) {
  return { ordered: false, key: [], exclude: [], tolerance: 0, strictColumns: true, ...overrides };
}

/**
 * @param {Partial<import('../src/types.js').ExpectationSpec>} [overrides]
 * @returns {import('../src/types.js').ExpectationSpec}
 */
function expectation(overrides = {}) {
  return {
    rows: null,
    rowsPath: null,
    rowsInline: false,
    rowCount: null,
    contains: null,
    notContains: null,
    columns: null,
    ...overrides,
  };
}

const names = ['id', 'amount', 'name'];
const kinds = { id: 'int', amount: 'decimal', name: 'string' };

test('順序を無視して一致すれば成功', () => {
  const failures = compareCase({
    actualRows: [
      { id: 2, amount: 20, name: 'b' },
      { id: 1, amount: 10, name: 'a' },
    ],
    names,
    kinds,
    expect: expectation({
      rows: [
        { id: 1, amount: 10, name: 'a' },
        { id: 2, amount: 20, name: 'b' },
      ],
    }),
    compare: compareOptions(),
  });
  assert.deepEqual(failures, []);
});

test('足りない行・余分な行を報告する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }, { id: 2, amount: 20, name: 'b' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1, amount: 10, name: 'a' }, { id: 3, amount: 30, name: 'c' }] }),
    compare: compareOptions(),
  });

  assert.deepEqual(
    failures.map((f) => f.type),
    ['missingRow', 'unexpectedRow'],
  );
  assert.deepEqual(failures[0].row, { id: 3, amount: 30, name: 'c' });
  assert.deepEqual(failures[1].row, { id: 2, amount: 20, name: 'b' });
});

test('期待値が空配列なら 0 行を要求する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [] }),
    compare: compareOptions(),
  });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].type, 'unexpectedRow');
});

test('ordered: true ではセル単位の差分を出す', () => {
  const failures = compareCase({
    actualRows: [
      { id: 1, amount: 10, name: 'a' },
      { id: 2, amount: 99, name: 'b' },
    ],
    names,
    kinds,
    expect: expectation({
      rows: [
        { id: 1, amount: 10, name: 'a' },
        { id: 2, amount: 20, name: 'b' },
      ],
    }),
    compare: compareOptions({ ordered: true }),
  });

  assert.equal(failures.length, 1);
  assert.equal(failures[0].type, 'cellDiff');
  assert.equal(failures[0].column, 'amount');
  assert.equal(failures[0].expected, 20);
  assert.equal(failures[0].actual, 99);
});

test('key を指定するとキー単位でセル差分を出す', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 100, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1, amount: 200, name: 'a' }] }),
    compare: compareOptions({ key: ['id'] }),
  });

  assert.equal(failures.length, 1);
  assert.deepEqual(failures[0].key, { id: 1 });
  assert.equal(failures[0].column, 'amount');
});

test('tolerance で数値の誤差を許容する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 100.0004, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1, amount: 100, name: 'a' }] }),
    compare: compareOptions({ tolerance: 0.001 }),
  });
  assert.deepEqual(failures, []);
});

test('strictColumns: true では期待値にない列を報告する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1 }] }),
    compare: compareOptions(),
  });
  assert.deepEqual(
    failures.map((f) => f.type),
    ['extraColumns'],
  );
  assert.deepEqual(failures[0].columns, ['amount', 'name']);
});

test('strictColumns: false なら余分な列を無視する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1 }] }),
    compare: compareOptions({ strictColumns: false }),
  });
  assert.deepEqual(failures, []);
});

test('結果に無い列を期待値に書いたら報告する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1 }],
    names: ['id'],
    kinds: { id: 'int' },
    expect: expectation({ rows: [{ id: 1, missing: 2 }] }),
    compare: compareOptions(),
  });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].type, 'missingColumns');
  assert.deepEqual(failures[0].columns, ['missing']);
});

test('rowCount を検証できる', () => {
  const exact = compareCase({
    actualRows: [{ id: 1, amount: 1, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rowCount: 2 }),
    compare: compareOptions(),
  });
  assert.equal(exact[0].type, 'rowCount');

  const range = compareCase({
    actualRows: [{ id: 1, amount: 1, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rowCount: { min: 2, max: 3 } }),
    compare: compareOptions(),
  });
  assert.equal(range[0].type, 'rowCount');
});

test('columns の集合を検証できる', () => {
  const ok = compareCase({
    actualRows: [],
    names,
    kinds,
    expect: expectation({ columns: ['name', 'id', 'amount'] }),
    compare: compareOptions(),
  });
  assert.deepEqual(ok, []);

  const ng = compareCase({
    actualRows: [],
    names,
    kinds,
    expect: expectation({ columns: ['id'] }),
    compare: compareOptions(),
  });
  assert.equal(ng[0].type, 'columnSet');
});

test('contains / notContains を検証できる', () => {
  const failures = compareCase({
    actualRows: [
      { id: 1, amount: 10, name: 'a' },
      { id: 2, amount: 20, name: 'b' },
    ],
    names,
    kinds,
    expect: expectation({
      contains: [{ id: 1 }, { name: 'b' }],
      notContains: [{ id: 2 }],
    }),
    compare: compareOptions(),
  });

  assert.deepEqual(
    failures.map((f) => f.type),
    ['notContains'],
  );
});

test('contains が一致しなければ報告する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ contains: [{ name: 'z' }] }),
    compare: compareOptions(),
  });
  assert.equal(failures[0].type, 'contains');
  assert.deepEqual(failures[0].row, { name: 'z' });
});

test('数値列は文字列の期待値も数値に寄せる', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: '1', amount: '10.00', name: 'a' }] }),
    compare: compareOptions(),
  });
  assert.deepEqual(failures, []);
});

test('null と空文字は区別する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: null, name: '' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1, amount: null, name: '' }] }),
    compare: compareOptions(),
  });
  assert.deepEqual(failures, []);

  const mismatch = compareCase({
    actualRows: [{ id: 1, amount: null, name: '' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 1, amount: '', name: '' }] }),
    compare: compareOptions(),
  });
  assert.equal(mismatch.length, 1);
  assert.equal(mismatch[0].column, 'amount');
});

test('重複行の個数も比較する', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({
      rows: [
        { id: 1, amount: 10, name: 'a' },
        { id: 1, amount: 10, name: 'a' },
      ],
    }),
    compare: compareOptions(),
  });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].type, 'missingRow');
});

test('期待値の型変換に失敗したら理由を出す', () => {
  const failures = compareCase({
    actualRows: [{ id: 1, amount: 10, name: 'a' }],
    names,
    kinds,
    expect: expectation({ rows: [{ id: 'abc', amount: 10, name: 'a' }] }),
    compare: compareOptions(),
  });
  assert.equal(failures[0].type, 'invalidExpected');
  assert.equal(failures[0].column, 'id');
});
