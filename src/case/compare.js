import { SqlcaseError, isPlainObject } from '../util.js';
import { coerceExpected } from './normalize.js';

/** @typedef {import('../types.js').Failure} Failure */
/** @typedef {import('../types.js').CompareOptions} CompareOptions */
/** @typedef {import('../types.js').ExpectationSpec} ExpectationSpec */
/** @typedef {import('./normalize.js').ColumnKind} ColumnKind */

/**
 * 1 ケース分の期待値と実結果を比較します。
 *
 * @param {{
 *   actualRows: Array<Record<string, unknown>>,
 *   names: string[],
 *   kinds: Record<string, ColumnKind>,
 *   expect: ExpectationSpec,
 *   compare: CompareOptions,
 * }} input
 * @returns {Failure[]}
 */
export function compareCase({ actualRows, names, kinds, expect, compare }) {
  /** @type {Failure[]} */
  const failures = [];
  const tolerance = compare.tolerance;

  if (expect.columns) {
    const expected = [...new Set(expect.columns)].sort();
    const actual = [...names].sort();
    if (expected.length !== actual.length || expected.some((name, index) => name !== actual[index])) {
      failures.push({ type: 'columnSet', expected, actual });
    }
  }

  if (expect.rowCount !== null && expect.rowCount !== undefined) {
    const count = actualRows.length;
    if (typeof expect.rowCount === 'number') {
      if (count !== expect.rowCount) {
        failures.push({ type: 'rowCount', expected: expect.rowCount, actual: count });
      }
    } else {
      const min = expect.rowCount.min ?? 0;
      const max = expect.rowCount.max ?? Number.POSITIVE_INFINITY;
      if (count < min || count > max) {
        failures.push({
          type: 'rowCount',
          expected: `${min}〜${max === Number.POSITIVE_INFINITY ? '∞' : max}`,
          actual: count,
        });
      }
    }
  }

  if (expect.rows) {
    failures.push(...compareRows({ actualRows, names, kinds, expectedRows: expect.rows, compare, tolerance }));
  }

  if (expect.contains) {
    for (const pattern of expect.contains) {
      const coerced = coercePattern(pattern, names, kinds, compare);
      if (!coerced.ok) {
        failures.push({ type: 'invalidExpected', message: coerced.message, row: pattern });
        continue;
      }
      const found = actualRows.some((row) => matchesPattern(row, coerced.value, tolerance));
      if (!found) failures.push({ type: 'contains', row: pattern });
    }
  }

  if (expect.notContains) {
    for (const pattern of expect.notContains) {
      const coerced = coercePattern(pattern, names, kinds, compare);
      if (!coerced.ok) {
        failures.push({ type: 'invalidExpected', message: coerced.message, row: pattern });
        continue;
      }
      if (actualRows.some((row) => matchesPattern(row, coerced.value, tolerance))) {
        failures.push({ type: 'notContains', row: pattern });
      }
    }
  }

  return failures;
}

/**
 * @param {{
 *   actualRows: Array<Record<string, unknown>>,
 *   names: string[],
 *   expectedRows: Array<Record<string, unknown>>,
 *   kinds: Record<string, ColumnKind>,
 *   compare: CompareOptions,
 *   tolerance: number,
 * }} input
 * @returns {Failure[]}
 */
function compareRows({ actualRows, names, expectedRows, kinds, compare, tolerance }) {
  /** @type {Failure[]} */
  const failures = [];

  const excluded = new Set(compare.exclude ?? []);
  const expected = expectedRows.map((row) => {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [column, value] of Object.entries(row)) {
      if (!excluded.has(column)) out[column] = value;
    }
    return out;
  });

  const expectedColumns = [...new Set(expected.flatMap((row) => Object.keys(row)))];

  // 期待値が空配列なら「0 行であること」を意味する
  if (expected.length === 0) {
    return actualRows.map((row) => ({ type: 'unexpectedRow', row }));
  }

  const missingColumns = expectedColumns.filter((column) => !names.includes(column));
  if (missingColumns.length > 0) {
    failures.push({ type: 'missingColumns', message: '結果に存在しない列が期待値に含まれています', columns: missingColumns });
    return failures;
  }

  if (compare.strictColumns && expected.length > 0) {
    const extraColumns = names.filter((column) => !expectedColumns.includes(column));
    if (extraColumns.length > 0) {
      failures.push({
        type: 'extraColumns',
        message: '期待値にない列が結果に含まれています（compare.strictColumns: false で無視できます）',
        columns: extraColumns,
      });
    }
  }

  // 比較しやすいよう、期待値を実列の型に合わせる
  /** @type {Array<Record<string, unknown>>} */
  const coerced = [];
  let coercionFailed = false;
  expected.forEach((row, rowIndex) => {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const column of expectedColumns) {
      if (!Object.hasOwn(row, column)) {
        failures.push({
          type: 'invalidExpected',
          column,
          message: '期待値の行にこの列がありません',
          rowIndex,
        });
        coercionFailed = true;
        out[column] = null;
        continue;
      }
      const result = coerceExpected(row[column], kinds[column] ?? 'unknown');
      if (!result.ok) {
        failures.push({
          type: 'invalidExpected',
          column,
          expected: row[column],
          message: result.message,
          rowIndex,
        });
        coercionFailed = true;
        out[column] = row[column];
        continue;
      }
      out[column] = result.value;
    }
    coerced.push(out);
  });

  if (coercionFailed) return failures;

  const columnsForDiff = names.filter((column) => expectedColumns.includes(column));

  if (compare.ordered) {
    failures.push(...compareOrdered(actualRows, coerced, columnsForDiff, compare, tolerance));
    return failures;
  }

  if (compare.key && compare.key.length > 0) {
    failures.push(...compareByKey(actualRows, coerced, names, columnsForDiff, compare, tolerance));
    return failures;
  }

  failures.push(...compareMultiset(actualRows, coerced, columnsForDiff, tolerance));
  return failures;
}

/**
 * @param {Array<Record<string, unknown>>} actualRows
 * @param {Array<Record<string, unknown>>} expectedRows
 * @param {string[]} columns
 * @param {CompareOptions} compare
 * @param {number} tolerance
 * @returns {Failure[]}
 */
function compareOrdered(actualRows, expectedRows, columns, compare, tolerance) {
  /** @type {Failure[]} */
  const failures = [];
  const max = Math.max(actualRows.length, expectedRows.length);

  for (let index = 0; index < max; index += 1) {
    const actual = actualRows[index];
    const expected = expectedRows[index];

    if (expected === undefined) {
      failures.push({ type: 'unexpectedRow', row: actual, rowIndex: index });
      continue;
    }
    if (actual === undefined) {
      failures.push({ type: 'missingRow', row: expected, rowIndex: index });
      continue;
    }

    for (const column of columns) {
      if (!valuesEqual(actual[column], expected[column], tolerance)) {
        failures.push({
          type: 'cellDiff',
          column,
          expected: expected[column],
          actual: actual[column],
          rowIndex: index,
          key: keyObject(expected, compare.key),
        });
      }
    }
  }

  return failures;
}

/**
 * `compare.key` を指定したときの差分。行の対応が取れるのでセル単位で出せます。
 *
 * @param {Array<Record<string, unknown>>} actualRows
 * @param {Array<Record<string, unknown>>} expectedRows
 * @param {string[]} names
 * @param {string[]} columns
 * @param {CompareOptions} compare
 * @param {number} tolerance
 * @returns {Failure[]}
 */
function compareByKey(actualRows, expectedRows, names, columns, compare, tolerance) {
  const keyColumns = compare.key;
  for (const column of keyColumns) {
    if (!names.includes(column)) {
      throw new SqlcaseError(`compare.key の列 "${column}" が結果に存在しません`);
    }
  }

  /** @type {Failure[]} */
  const failures = [];

  const actualGroups = groupByKey(actualRows, keyColumns);
  const expectedGroups = groupByKey(expectedRows, keyColumns);

  for (const [key, expectedGroup] of expectedGroups) {
    const actualGroup = actualGroups.get(key);
    const keyValues = keyObject(expectedGroup[0], keyColumns);

    if (!actualGroup) {
      for (const row of expectedGroup) failures.push({ type: 'missingRow', row, key: keyValues });
      continue;
    }

    const max = Math.max(expectedGroup.length, actualGroup.length);
    for (let index = 0; index < max; index += 1) {
      const expected = expectedGroup[index];
      const actual = actualGroup[index];
      if (expected === undefined) {
        failures.push({ type: 'unexpectedRow', row: actual, key: keyValues });
        continue;
      }
      if (actual === undefined) {
        failures.push({ type: 'missingRow', row: expected, key: keyValues });
        continue;
      }
      for (const column of columns) {
        if (!valuesEqual(actual[column], expected[column], tolerance)) {
          failures.push({
            type: 'cellDiff',
            column,
            expected: expected[column],
            actual: actual[column],
            key: keyValues,
          });
        }
      }
    }
  }

  for (const [key, actualGroup] of actualGroups) {
    if (expectedGroups.has(key)) continue;
    const keyValues = keyObject(actualGroup[0], keyColumns);
    for (const row of actualGroup) failures.push({ type: 'unexpectedRow', row, key: keyValues });
  }

  return failures;
}

/**
 * 順序を無視した比較。tolerance が 0 のときはハッシュで、0 より大きいときは総当たりで照合します。
 *
 * @param {Array<Record<string, unknown>>} actualRows
 * @param {Array<Record<string, unknown>>} expectedRows
 * @param {string[]} columns
 * @param {number} tolerance
 * @returns {Failure[]}
 */
function compareMultiset(actualRows, expectedRows, columns, tolerance) {
  /** @type {Failure[]} */
  const failures = [];

  if (tolerance === 0) {
    const expectedCounts = countByKey(expectedRows, columns);
    const actualCounts = countByKey(actualRows, columns);

    for (const [key, expectedEntry] of expectedCounts) {
      const actualCount = actualCounts.get(key)?.count ?? 0;
      for (let i = 0; i < expectedEntry.count - actualCount; i += 1) {
        failures.push({ type: 'missingRow', row: expectedEntry.row });
      }
    }
    for (const [key, actualEntry] of actualCounts) {
      const expectedCount = expectedCounts.get(key)?.count ?? 0;
      for (let i = 0; i < actualEntry.count - expectedCount; i += 1) {
        failures.push({ type: 'unexpectedRow', row: actualEntry.row });
      }
    }
    return failures;
  }

  const remaining = actualRows.map((row) => ({ row, used: false }));
  for (const expected of expectedRows) {
    const found = remaining.find(
      (item) => !item.used && rowsEqual(item.row, expected, columns, tolerance),
    );
    if (found) {
      found.used = true;
    } else {
      failures.push({ type: 'missingRow', row: expected });
    }
  }
  for (const item of remaining) {
    if (!item.used) failures.push({ type: 'unexpectedRow', row: item.row });
  }

  return failures;
}

/**
 * @param {Record<string, unknown>} row
 * @param {string[]} columns
 * @param {number} tolerance
 */
function rowsEqual(row, expected, columns, tolerance) {
  return columns.every((column) => valuesEqual(row[column], expected[column], tolerance));
}

/**
 * @param {unknown} actual
 * @param {unknown} expected
 * @param {number} tolerance
 */
function valuesEqual(actual, expected, tolerance) {
  if (actual === expected) return true;
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (Number.isNaN(actual) && Number.isNaN(expected)) return true;
    return tolerance > 0 && Math.abs(actual - expected) <= tolerance;
  }
  return false;
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {string[]} columns
 */
function countByKey(rows, columns) {
  /** @type {Map<string, { count: number, row: Record<string, unknown> }>} */
  const map = new Map();
  for (const row of rows) {
    const key = canonicalKey(row, columns);
    const entry = map.get(key);
    if (entry) entry.count += 1;
    else map.set(key, { count: 1, row });
  }
  return map;
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {string[]} columns
 */
function groupByKey(rows, columns) {
  /** @type {Map<string, Array<Record<string, unknown>>>} */
  const map = new Map();
  for (const row of rows) {
    const key = canonicalKey(row, columns);
    const group = map.get(key);
    if (group) group.push(row);
    else map.set(key, [row]);
  }
  return map;
}

/**
 * 型を取り違えないように、値の型を接頭辞に付けたキーを作ります。
 * @param {Record<string, unknown>} row
 * @param {string[]} columns
 */
function canonicalKey(row, columns) {
  return columns.map((column) => canonicalValue(row[column])).join('\u0001');
}

/**
 * @param {unknown} value
 */
function canonicalValue(value) {
  if (value === null || value === undefined) return 'null';
  switch (typeof value) {
    case 'number':
      return Number.isNaN(value) ? 'number:NaN' : `number:${value}`;
    case 'boolean':
      return `boolean:${value}`;
    case 'string':
      return `string:${value}`;
    default:
      return `json:${JSON.stringify(value)}`;
  }
}

/**
 * @param {Record<string, unknown> | undefined} row
 * @param {string[] | null | undefined} keyColumns
 */
function keyObject(row, keyColumns) {
  if (!row || !keyColumns || keyColumns.length === 0) return undefined;
  /** @type {Record<string, unknown>} */
  const key = {};
  for (const column of keyColumns) key[column] = row[column] ?? null;
  return key;
}

/**
 * `contains` / `notContains` のパターンを実列の型に合わせます。
 *
 * @param {Record<string, unknown>} pattern
 * @param {string[]} names
 * @param {Record<string, ColumnKind>} kinds
 * @param {CompareOptions} compare
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, message: string }}
 */
function coercePattern(pattern, names, kinds, compare) {
  if (!isPlainObject(pattern)) {
    return { ok: false, message: 'パターンはマップ（列名: 値）で指定してください' };
  }

  const excluded = new Set(compare.exclude ?? []);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [column, value] of Object.entries(pattern)) {
    if (excluded.has(column)) continue;

    if (!names.includes(column)) {
      return { ok: false, message: `列 "${column}" が結果に存在しません` };
    }
    const result = coerceExpected(value, kinds[column] ?? 'unknown');
    if (!result.ok) {
      return { ok: false, message: `列 "${column}": ${result.message}` };
    }
    out[column] = result.value;
  }

  if (Object.keys(out).length === 0) {
    return { ok: false, message: 'パターンに有効な列がありません（compare.exclude で除外されていませんか）' };
  }
  return { ok: true, value: out };
}

/**
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown>} pattern
 * @param {number} tolerance
 */
function matchesPattern(row, pattern, tolerance) {
  return Object.entries(pattern).every(([column, value]) =>
    valuesEqual(row[column], value, tolerance),
  );
}
