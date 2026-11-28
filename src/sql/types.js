import sql from 'mssql';
import { SqlcaseError, isPlainObject } from '../util.js';

/** @typedef {import('../types.js').ParamSpec} ParamSpec */
/** @typedef {import('../types.js').SqlType} SqlType */

const MAX_LENGTH = typeof sql.MAX === 'number' ? sql.MAX : 2_147_483_647;

const ALIASES = /** @type {Record<string, string>} */ ({
  bool: 'bit',
  boolean: 'bit',
  guid: 'uniqueidentifier',
  integer: 'int',
  double: 'float',
  string: 'nvarchar',
});

/**
 * 引数のない型。
 * @type {Record<string, () => SqlType>}
 */
const SIMPLE_TYPES = {
  int: () => sql.Int(),
  bigint: () => sql.BigInt(),
  smallint: () => sql.SmallInt(),
  tinyint: () => sql.TinyInt(),
  bit: () => sql.Bit(),
  float: () => sql.Float(),
  real: () => sql.Real(),
  money: () => sql.Money(),
  smallmoney: () => sql.SmallMoney(),
  text: () => sql.Text(),
  ntext: () => sql.NText(),
  image: () => sql.Image(),
  date: () => sql.Date(),
  datetime: () => sql.DateTime(),
  smalldatetime: () => sql.SmallDateTime(),
  uniqueidentifier: () => sql.UniqueIdentifier(),
  xml: () => sql.Xml(),
};

const TYPE_PATTERN = /^\s*(?:sql\.)?([A-Za-z0-9_]+)\s*(?:\(\s*(max|\d+)\s*(?:,\s*(\d+)\s*)?\))?\s*$/i;

/**
 * `"Int"`, `"NVarChar(50)"`, `"Decimal(10,2)"` のような指定を mssql の型に変換します。
 * @param {string} text
 * @param {string} location
 * @returns {SqlType}
 */
export function resolveType(text, location) {
  const match = TYPE_PATTERN.exec(text);
  if (!match) {
    throw new SqlcaseError(`${location}: 型の書式が不正です: ${text}`, {
      hint: '例: Int / NVarChar(50) / NVarChar(max) / Decimal(10,2) / DateTime2(3)',
    });
  }

  const rawName = match[1].toLowerCase();
  const name = ALIASES[rawName] ?? rawName;
  const first = match[2];
  const second = match[3];

  if (SIMPLE_TYPES[name]) {
    if (first !== undefined) {
      throw new SqlcaseError(`${location}: ${name} には引数を指定できません: ${text}`);
    }
    return SIMPLE_TYPES[name]();
  }

  switch (name) {
    case 'varchar':
    case 'nvarchar':
    case 'char':
    case 'nchar':
    case 'binary':
    case 'varbinary':
      return buildLengthType(name, first, location, text);

    case 'decimal':
    case 'numeric':
      return buildDecimalType(name, first, second, location, text);

    case 'time':
    case 'datetime2':
    case 'datetimeoffset':
      return buildScaleType(name, first, location, text);

    default:
      throw new SqlcaseError(`${location}: 未対応の型です: ${text}`, {
        hint: `対応例: ${Object.keys(SIMPLE_TYPES).join(', ')}, varchar, nvarchar, char, nchar, binary, varbinary, decimal, numeric, time, datetime2, datetimeoffset`,
      });
  }
}

/**
 * @param {string} name
 * @param {string | undefined} first
 * @param {string} location
 * @param {string} text
 */
function buildLengthType(name, first, location, text) {
  /** @type {number} */
  let length;

  if (first === undefined) {
    throw new SqlcaseError(`${location}: ${name} には長さが必要です: ${text}`, {
      hint: `例: NVarChar(50) / NVarChar(max)`,
    });
  }

  if (first.toLowerCase() === 'max') {
    if (name === 'char' || name === 'nchar' || name === 'binary') {
      throw new SqlcaseError(`${location}: ${name} に max は指定できません: ${text}`);
    }
    length = MAX_LENGTH;
  } else {
    length = Number(first);
    const limit = name === 'nvarchar' || name === 'nchar' ? 4000 : 8000;
    if (!Number.isInteger(length) || length < 1 || length > limit) {
      throw new SqlcaseError(`${location}: ${name} の長さは 1〜${limit}（または max）です: ${text}`);
    }
  }

  switch (name) {
    case 'varchar':
      return sql.VarChar(length);
    case 'nvarchar':
      return sql.NVarChar(length);
    case 'char':
      return sql.Char(length);
    case 'nchar':
      return sql.NChar(length);
    case 'binary':
      return sql.Binary(length);
    case 'varbinary':
      return sql.VarBinary(length);
    default:
      throw new SqlcaseError(`${location}: 内部エラー: 未対応の長さ型 ${name}`);
  }
}

/**
 * @param {string} name
 * @param {string | undefined} precisionText
 * @param {string | undefined} scaleText
 * @param {string} location
 * @param {string} text
 */
function buildDecimalType(name, precisionText, scaleText, location, text) {
  const precision = precisionText === undefined ? 18 : Number(precisionText);
  const scale = scaleText === undefined ? 0 : Number(scaleText);

  if (!Number.isInteger(precision) || precision < 1 || precision > 38) {
    throw new SqlcaseError(`${location}: ${name} の精度は 1〜38 です: ${text}`);
  }
  if (!Number.isInteger(scale) || scale < 0 || scale > precision) {
    throw new SqlcaseError(`${location}: ${name} の位取りは 0〜精度 の範囲です: ${text}`);
  }

  return name === 'decimal' ? sql.Decimal(precision, scale) : sql.Numeric(precision, scale);
}

/**
 * @param {string} name
 * @param {string | undefined} scaleText
 * @param {string} location
 * @param {string} text
 */
function buildScaleType(name, scaleText, location, text) {
  const scale = scaleText === undefined ? 7 : Number(scaleText);
  if (!Number.isInteger(scale) || scale < 0 || scale > 7) {
    throw new SqlcaseError(`${location}: ${name} の精度（0〜7）が必要です: ${text}`);
  }

  switch (name) {
    case 'time':
      return sql.Time(scale);
    case 'datetime2':
      return sql.DateTime2(scale);
    case 'datetimeoffset':
      return sql.DateTimeOffset(scale);
    default:
      throw new SqlcaseError(`${location}: 内部エラー: 未対応のスケール型 ${name}`);
  }
}

/**
 * case.yaml の `params` を検証し、実行用の配列に変換します。
 * @param {unknown} raw
 * @param {string} location
 * @returns {ParamSpec[]}
 */
export function parseParams(raw, location = 'params') {
  if (raw === undefined || raw === null) return [];
  if (!isPlainObject(raw)) {
    throw new SqlcaseError(`${location} は「パラメータ名: 値」のマップで指定してください`);
  }

  /** @type {ParamSpec[]} */
  const params = [];
  for (const [rawName, spec] of Object.entries(raw)) {
    params.push(parseParam(rawName, spec, `${location}.${rawName}`));
  }
  return params;
}

/**
 * @param {string} rawName
 * @param {unknown} spec
 * @param {string} location
 * @returns {ParamSpec}
 */
export function parseParam(rawName, spec, location) {
  const name = normalizeParamName(rawName, location);

  if (!isPlainObject(spec)) {
    return { name, value: spec ?? null, type: null };
  }

  const allowedKeys = new Set(['type', 'value', 'length', 'precision', 'scale']);
  for (const key of Object.keys(spec)) {
    if (!allowedKeys.has(key)) {
      throw new SqlcaseError(`${location}: 未知のキー "${key}" があります`, {
        hint: 'params の各要素で使えるのは type / value / length / precision / scale です。',
      });
    }
  }

  const hasType = spec.type !== undefined && spec.type !== null;
  const hasOverride = spec.length !== undefined || spec.precision !== undefined || spec.scale !== undefined;

  if (!hasType && !hasOverride) {
    return { name, value: spec.value ?? null, type: null };
  }

  if (!hasType) {
    throw new SqlcaseError(`${location}: length / precision / scale を指定する場合は type も指定してください`);
  }
  if (typeof spec.type !== 'string') {
    throw new SqlcaseError(`${location}: type は文字列で指定してください（例: "Int", "NVarChar(50)"）`);
  }

  /** @type {SqlType} */
  const type = resolveType(spec.type, `${location}.type`);
  applyOverrides(type, spec, location);

  return { name, value: coerceParamValue(spec.value ?? null, type, `${location}.value`), type };
}

/**
 * case.yaml の値を、tedious（mssql のドライバ）が受け取れる形に変換します。
 *
 * - 日付系: wall-clock 文字列 → Date（UTC の成分として解釈）
 * - time: 文字列 → 1970-01-01 の Date
 * - decimal / int 系: 数値
 * - bit: boolean
 * - binary: "0x..." → Buffer
 *
 * @param {unknown} value
 * @param {SqlType} type
 * @param {string} location
 */
export function coerceParamValue(value, type, location) {
  if (value === null || value === undefined) return null;

  const declaration = type.type?.declaration;
  switch (declaration) {
    case 'date':
      return coerceDate(value, location, false);
    case 'datetime':
    case 'datetime2':
    case 'smalldatetime':
    case 'datetimeoffset':
      return coerceDate(value, location, true);
    case 'time':
      return coerceTime(value, location);
    case 'decimal':
    case 'numeric':
    case 'money':
    case 'smallmoney':
    case 'float':
    case 'real':
    case 'int':
    case 'smallint':
    case 'tinyint': {
      const num =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : Number.NaN;
      if (!Number.isFinite(num)) {
        throw new SqlcaseError(`${location}: 数値に変換できません: ${JSON.stringify(value)}`);
      }
      return num;
    }
    case 'bigint':
      if (typeof value === 'number' && !Number.isInteger(value)) {
        throw new SqlcaseError(`${location}: bigint には整数を指定してください: ${value}`);
      }
      return value;
    case 'bit':
      return coerceBit(value, location);
    case 'binary':
    case 'varbinary':
    case 'image':
      return coerceBinary(value, location);
    case 'uniqueidentifier':
      return String(value);
    default:
      return value;
  }
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {boolean} withTime
 * @returns {Date}
 */
function coerceDate(value, location, withTime) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new SqlcaseError(`${location}: 不正な日付です`);
    return value;
  }
  if (typeof value !== 'string') {
    throw new SqlcaseError(
      `${location}: 日付は "2026-01-31" または "2026-01-31 09:00:00" の形式で指定してください`,
    );
  }

  const text = value.trim();

  // タイムゾーン付きは絶対時刻として解釈する
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
      throw new SqlcaseError(`${location}: 不正な日付です: ${text}`);
    }
    return parsed;
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(text);
  if (!match) {
    throw new SqlcaseError(
      `${location}: 日付の書式が不正です: ${text}（例: 2026-01-31 / "2026-01-31 09:00:00"）`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = withTime ? Number(match[4] ?? 0) : 0;
  const minute = withTime ? Number(match[5] ?? 0) : 0;
  const second = withTime ? Number(match[6] ?? 0) : 0;
  const millis = withTime && match[7] ? Math.round(Number(`0.${match[7]}`) * 1000) : 0;

  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    throw new SqlcaseError(`${location}: 存在しない日付です: ${text}`);
  }
  return date;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @returns {Date}
 */
function coerceTime(value, location) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new SqlcaseError(`${location}: 不正な時刻です`);
    return new Date(
      Date.UTC(1970, 0, 1, value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds(), value.getUTCMilliseconds()),
    );
  }
  if (typeof value !== 'string') {
    throw new SqlcaseError(`${location}: 時刻は "09:30:00" の形式で指定してください`);
  }

  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/.exec(value.trim());
  if (!match) {
    throw new SqlcaseError(`${location}: 時刻の書式が不正です: ${value}（例: 09:30:00）`);
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  const millis = match[4] ? Math.round(Number(`0.${match[4]}`) * 1000) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    throw new SqlcaseError(`${location}: 存在しない時刻です: ${value}`);
  }
  return new Date(Date.UTC(1970, 0, 1, hour, minute, second, millis));
}

/**
 * @param {unknown} value
 * @param {string} location
 * @returns {boolean}
 */
function coerceBit(value, location) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  throw new SqlcaseError(`${location}: bit には true / false / 1 / 0 を指定してください`);
}

/**
 * @param {unknown} value
 * @param {string} location
 * @returns {Buffer}
 */
function coerceBinary(value, location) {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(value)) {
    return Buffer.from(value.slice(2), 'hex');
  }
  throw new SqlcaseError(`${location}: binary には "0x..." の 16 進文字列を指定してください`);
}

/**
 * `type: Decimal` + `precision` / `scale` のような指定を反映します。
 * @param {SqlType} type
 * @param {Record<string, unknown>} spec
 * @param {string} location
 */
function applyOverrides(type, spec, location) {
  const { length, precision, scale } = spec;
  if (length === undefined && precision === undefined && scale === undefined) return;

  if (length !== undefined) {
    if (typeof length !== 'number' || !Number.isInteger(length) || length < 1) {
      throw new SqlcaseError(`${location}: length は 1 以上の整数で指定してください`);
    }
    type.length = length;
  }
  if (precision !== undefined) {
    if (typeof precision !== 'number' || !Number.isInteger(precision) || precision < 1 || precision > 38) {
      throw new SqlcaseError(`${location}: precision は 1〜38 の整数で指定してください`);
    }
    type.precision = precision;
  }
  if (scale !== undefined) {
    if (typeof scale !== 'number' || !Number.isInteger(scale) || scale < 0 || scale > 7) {
      throw new SqlcaseError(`${location}: scale は 0〜7 の整数で指定してください`);
    }
    type.scale = scale;
  }
}

/**
 * mssql の input() は名前に空白や引用符を許さないため、先に検証します。
 * 先頭の `@` は任意で、付いていても外します。
 * @param {string} raw
 * @param {string} location
 */
export function normalizeParamName(raw, location) {
  const name = raw.startsWith('@') ? raw.slice(1) : raw;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new SqlcaseError(
      `${location}: パラメータ名 "${raw}" が不正です（英数字と _ のみ、先頭は英字か _）`,
    );
  }
  return name;
}
