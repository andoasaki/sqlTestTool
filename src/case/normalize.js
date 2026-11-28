import { SqlcaseError } from '../util.js';

/** @typedef {import('../types.js').ColumnMeta} ColumnMeta */

/** @typedef {'int' | 'bigint' | 'decimal' | 'float' | 'bit' | 'date' | 'datetime' | 'datetimeoffset' | 'time' | 'guid' | 'binary' | 'string' | 'unknown'} ColumnKind */

const KIND_BY_DECLARATION = /** @type {Record<string, ColumnKind>} */ ({
  int: 'int',
  smallint: 'int',
  tinyint: 'int',
  bigint: 'bigint',
  decimal: 'decimal',
  numeric: 'decimal',
  money: 'decimal',
  smallmoney: 'decimal',
  float: 'float',
  real: 'float',
  bit: 'bit',
  date: 'date',
  datetime: 'datetime',
  datetime2: 'datetime',
  smalldatetime: 'datetime',
  datetimeoffset: 'datetimeoffset',
  time: 'time',
  uniqueidentifier: 'guid',
  binary: 'binary',
  varbinary: 'binary',
  image: 'binary',
  char: 'string',
  varchar: 'string',
  nchar: 'string',
  nvarchar: 'string',
  text: 'string',
  ntext: 'string',
  xml: 'string',
});

/**
 * @param {ColumnMeta | undefined} column
 * @returns {ColumnKind}
 */
export function columnKind(column) {
  const type = /** @type {any} */ (column?.type);
  const declaration = (
    typeof type?.declaration === 'string' ? type.declaration : type?.type?.declaration
  )?.toLowerCase();
  if (!declaration) return 'unknown';
  return KIND_BY_DECLARATION[declaration] ?? 'unknown';
}

/**
 * 結果セットを比較しやすい形（プレーンなオブジェクトの配列）に正規化します。
 *
 * @param {Array<Record<string, unknown>>} recordset
 * @param {Record<string, ColumnMeta>} columns
 * @param {{ exclude?: string[] }} [options]
 * @returns {{ rows: Array<Record<string, unknown>>, names: string[], kinds: Record<string, ColumnKind> }}
 */
export function normalizeRecordset(recordset, columns, options = {}) {
  const exclude = new Set(options.exclude ?? []);
  const metaList = Object.values(columns);

  if (metaList.length > 0) {
    const indices = new Set(metaList.map((meta) => meta.index));
    const maxIndex = Math.max(...indices);
    if (indices.size !== maxIndex + 1) {
      throw new SqlcaseError(
        `結果に同名の列が含まれています（列数 ${maxIndex + 1} / ユニーク名 ${indices.size}）`,
        { hint: 'SELECT の各列に AS で別名を付けてください（例: SELECT a.id AS a_id, b.id AS b_id）。' },
      );
    }
  }

  const ordered = [...metaList].sort((a, b) => a.index - b.index);
  const names = (ordered.length > 0 ? ordered.map((meta) => meta.name) : Object.keys(recordset[0] ?? {})).filter(
    (name) => !exclude.has(name),
  );

  /** @type {Record<string, ColumnKind>} */
  const kinds = {};
  for (const name of names) {
    kinds[name] = columnKind(columns[name]);
  }

  const rows = recordset.map((row) => {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const name of names) out[name] = normalizeValue(row[name], kinds[name]);
    return out;
  });

  return { rows, names, kinds };
}

/**
 * @param {unknown} value
 * @param {ColumnKind} kind
 */
export function normalizeValue(value, kind) {
  if (value === null || value === undefined) return null;

  switch (kind) {
    case 'int':
    case 'float':
    case 'decimal':
      return typeof value === 'number' ? value : Number(value);

    case 'bigint':
      return String(value);

    case 'bit':
      return typeof value === 'boolean' ? value : Boolean(Number(value));

    case 'date':
      return value instanceof Date ? formatDate(value) : String(value);

    case 'datetime':
      return value instanceof Date ? formatDateTime(value) : String(value);

    case 'datetimeoffset':
      return value instanceof Date ? `${formatDateTime(value)}Z` : String(value);

    case 'time':
      return value instanceof Date ? formatTime(value) : String(value);

    case 'guid':
      return String(value).toLowerCase();

    case 'binary':
      return Buffer.isBuffer(value) ? `0x${value.toString('hex')}` : String(value).toLowerCase();

    case 'string':
      return String(value);

    default:
      return value;
  }
}

/**
 * 期待値側の値を、実際の列の型に合わせて比較可能な形に変換します。
 * 変換できない場合は `ok: false` を返します（例外は投げません）。
 *
 * @param {unknown} value
 * @param {ColumnKind} kind
 * @returns {{ ok: true, value: unknown } | { ok: false, message: string }}
 */
export function coerceExpected(value, kind) {
  if (value === null || value === undefined) return { ok: true, value: null };

  switch (kind) {
    case 'int':
    case 'decimal':
    case 'float': {
      const num =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : Number.NaN;
      if (!Number.isFinite(num)) {
        return { ok: false, message: `${JSON.stringify(value)} を数値に変換できません` };
      }
      return { ok: true, value: num };
    }

    case 'bigint': {
      if (typeof value === 'number' && !Number.isInteger(value)) {
        return { ok: false, message: `${value} は整数ではありません` };
      }
      const text = String(value);
      if (!/^-?\d+$/.test(text)) {
        return { ok: false, message: `${JSON.stringify(value)} を整数に変換できません` };
      }
      return { ok: true, value: text };
    }

    case 'bit': {
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 1 || value === 0) return { ok: true, value: value === 1 };
      if (value === 'true' || value === '1') return { ok: true, value: true };
      if (value === 'false' || value === '0') return { ok: true, value: false };
      return { ok: false, message: `${JSON.stringify(value)} を bit に変換できません` };
    }

    case 'date': {
      const parsed = parseDateLike(value, false);
      return parsed.ok ? parsed : { ok: false, message: parsed.message };
    }

    case 'datetime': {
      const parsed = parseDateLike(value, true);
      return parsed.ok ? parsed : { ok: false, message: parsed.message };
    }

    case 'datetimeoffset': {
      const parsed = parseDateLike(value, true);
      return parsed.ok ? { ok: true, value: `${parsed.value}Z` } : { ok: false, message: parsed.message };
    }

    case 'time': {
      const parsed = parseTimeLike(value);
      return parsed.ok ? parsed : { ok: false, message: parsed.message };
    }

    case 'guid': {
      const text = String(value).toLowerCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(text)) {
        return { ok: false, message: `${JSON.stringify(value)} は GUID の形式ではありません` };
      }
      return { ok: true, value: text };
    }

    case 'binary': {
      const text = String(value).toLowerCase();
      if (!/^0x([0-9a-f]{2})*$/.test(text)) {
        return { ok: false, message: `${JSON.stringify(value)} は 0x で始まる 16 進文字列ではありません` };
      }
      return { ok: true, value: text };
    }

    case 'string':
      return { ok: true, value: typeof value === 'string' ? value : String(value) };

    default:
      return { ok: true, value };
  }
}

/**
 * @param {Date} value
 */
function formatDate(value) {
  return `${String(value.getUTCFullYear()).padStart(4, '0')}-${pad(value.getUTCMonth() + 1)}-${pad(
    value.getUTCDate(),
  )}`;
}

/**
 * @param {Date} value
 */
function formatDateTime(value) {
  return `${formatDate(value)}T${formatTime(value)}`;
}

/**
 * @param {Date} value
 */
function formatTime(value) {
  return `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}.${String(
    value.getUTCMilliseconds(),
  ).padStart(3, '0')}`;
}

/**
 * @param {number} value
 */
function pad(value) {
  return String(value).padStart(2, '0');
}

/**
 * @param {unknown} value
 * @param {boolean} withTime
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
function parseDateLike(value, withTime) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { ok: false, message: '不正な日付です' };
    return { ok: true, value: withTime ? formatDateTime(value) : formatDate(value) };
  }

  if (typeof value !== 'string') {
    return { ok: false, message: `${JSON.stringify(value)} を日付に変換できません` };
  }

  const text = value.trim();

  // タイムゾーン付きは Date に任せる（UTC に正規化）
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return { ok: false, message: `不正な日付です: ${text}` };
    return { ok: true, value: withTime ? formatDateTime(parsed) : formatDate(parsed) };
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(text);
  if (!match) {
    return {
      ok: false,
      message: `日付の書式が不正です: ${text}（例: 2026-01-31 / "2026-01-31 09:00:00"）`,
    };
  }

  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '0'] = match;
  const monthNum = Number(month);
  const dayNum = Number(day);
  const yearNum = Number(year);
  const hourNum = Number(hour);
  const minuteNum = Number(minute);
  const secondNum = Number(second);
  if (
    monthNum < 1 ||
    monthNum > 12 ||
    dayNum < 1 ||
    dayNum > 31 ||
    hourNum > 23 ||
    minuteNum > 59 ||
    secondNum > 59
  ) {
    return { ok: false, message: `不正な日付です: ${text}` };
  }

  // Date.UTC は 2/30 のような値を繰り上げるため、元の値と一致するか確認する
  const check = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
  if (
    check.getUTCFullYear() !== yearNum ||
    check.getUTCMonth() !== monthNum - 1 ||
    check.getUTCDate() !== dayNum
  ) {
    return { ok: false, message: `存在しない日付です: ${text}` };
  }

  const datePart = `${year}-${pad(monthNum)}-${pad(dayNum)}`;
  if (!withTime) return { ok: true, value: datePart };

  const millis = fraction.padEnd(3, '0').slice(0, 3);
  return {
    ok: true,
    value: `${datePart}T${pad(hourNum)}:${pad(minuteNum)}:${pad(secondNum)}.${millis}`,
  };
}

/**
 * @param {unknown} value
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
function parseTimeLike(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { ok: false, message: '不正な時刻です' };
    return { ok: true, value: formatTime(value) };
  }

  if (typeof value !== 'string') {
    return { ok: false, message: `${JSON.stringify(value)} を時刻に変換できません` };
  }

  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/.exec(value.trim());
  if (!match) {
    return { ok: false, message: `時刻の書式が不正です: ${value}（例: 09:30:00）` };
  }

  const [, hour, minute, second = '0', fraction = '0'] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) {
    return { ok: false, message: `不正な時刻です: ${value}` };
  }

  return {
    ok: true,
    value: `${pad(Number(hour))}:${pad(Number(minute))}:${pad(Number(second))}.${fraction
      .padEnd(3, '0')
      .slice(0, 3)}`,
  };
}
