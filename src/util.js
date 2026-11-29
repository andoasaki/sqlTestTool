import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

/**
 * 想定内のエラー。CLI はこれを捕捉してメッセージとヒントを表示します。
 */
export class SqlcaseError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, hint?: string, cause?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SqlcaseError';
    this.code = options.code ?? 'ESQLCASE';
    this.hint = options.hint;
  }
}

/**
 * @param {boolean} [enabled]
 */
export function createColors(enabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR) {
  /**
   * @param {number} open
   * @param {number} close
   */
  const wrap = (open, close) => (/** @type {unknown} */ text) =>
    enabled ? `\u001b[${open}m${String(text)}\u001b[${close}m` : String(text);

  return {
    enabled,
    green: wrap(32, 39),
    red: wrap(31, 39),
    yellow: wrap(33, 39),
    cyan: wrap(36, 39),
    dim: wrap(2, 22),
    bold: wrap(1, 22),
  };
}

/**
 * @param {number} ms
 */
export function formatDuration(ms) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string} file
 * @returns {Promise<Buffer>}
 */
async function readBinaryFile(file) {
  try {
    return await readFile(file);
  } catch (error) {
    const err = /** @type {NodeJS.ErrnoException} */ (error);
    if (err.code === 'ENOENT') {
      throw new SqlcaseError(`ファイルが見つかりません: ${file}`, { cause: error });
    }
    throw new SqlcaseError(`ファイルを読み込めません: ${file} (${err.message})`, { cause: error });
  }
}

/**
 * YAML / JSON など UTF-8 前提のファイルを読みます。
 * @param {string} file
 */
export async function readTextFile(file) {
  return (await readBinaryFile(file)).toString('utf8');
}

const ENCODING_ALIASES = new Map([
  ['utf-8', 'utf-8'],
  ['utf8', 'utf-8'],
  ['shift_jis', 'shift_jis'],
  ['shift-jis', 'shift_jis'],
  ['sjis', 'shift_jis'],
  ['cp932', 'shift_jis'],
  ['windows-31j', 'shift_jis'],
]);

/**
 * 設定値の文字コード名を TextDecoder のラベルに正規化します。
 * @param {string} value
 * @param {string} [location]
 * @returns {'utf-8' | 'shift_jis'}
 */
export function normalizeEncoding(value, location = 'encoding') {
  const normalized = ENCODING_ALIASES.get(value.trim().toLowerCase());
  if (!normalized) {
    throw new SqlcaseError(
      `${location} は utf-8 か shift_jis を指定してください（指定値: ${value}）`,
      { hint: 'Shift_JIS の SQL を扱う場合は shift_jis（cp932）を指定します。' },
    );
  }
  return /** @type {'utf-8' | 'shift_jis'} */ (normalized);
}

/**
 * BOM から実際の文字コードを判定します。
 * @param {Buffer} buffer
 * @returns {{ encoding: 'utf-8' | 'utf-16le' | 'utf-16be', offset: number } | null}
 */
function detectBom(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { encoding: 'utf-8', offset: 3 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { encoding: 'utf-16le', offset: 2 };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { encoding: 'utf-16be', offset: 2 };
  }
  return null;
}

/**
 * SQL ファイルを指定の文字コードで読みます。
 * BOM がある場合は BOM の文字コードを優先します。
 * @param {string} file
 * @param {string} [encoding]
 * @returns {Promise<string>}
 */
export async function readSqlFile(file, encoding = 'utf-8') {
  const normalized = normalizeEncoding(encoding);
  const buffer = await readBinaryFile(file);
  const bom = detectBom(buffer);
  const actual = bom?.encoding ?? normalized;
  const body = bom ? buffer.subarray(bom.offset) : buffer;

  /** @type {string} */
  let text;
  try {
    text = new TextDecoder(actual, { fatal: true }).decode(body);
  } catch (error) {
    throw new SqlcaseError(`SQL ファイルを ${actual} として読み込めません: ${file}`, {
      cause: error,
      hint:
        actual === 'utf-8'
          ? 'UTF-8 以外の SQL を扱う場合は sqlcase.config.yaml の files.sqlEncoding に shift_jis を指定してください。'
          : 'files.sqlEncoding の指定と SQL ファイルの文字コードが一致しているか確認してください。',
    });
  }

  return text.replace(/^\uFEFF/, '');
}

/**
 * 同期的に .env を読むフォールバック（process.loadEnvFile が無い場合）。
 * @param {string} file
 * @returns {Record<string, string>}
 */
export function parseDotEnv(file) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!existsSync(file)) return out;
  const text = readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(' #');
      if (comment !== -1) value = value.slice(0, comment).trim();
    }
    out[match[1]] = value;
  }
  return out;
}

/**
 * @param {unknown} value
 */
export function formatValue(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  return String(value);
}

/**
 * @param {Record<string, unknown>} row
 */
export function formatRow(row) {
  const body = Object.entries(row)
    .map(([name, value]) => `${name}: ${formatValue(value)}`)
    .join(', ');
  return `{ ${body} }`;
}

/**
 * SQL Server の識別子をクォートします。
 * @param {string} name
 */
export function quoteIdent(name) {
  return `[${name.replaceAll(']', ']]')}]`;
}

/**
 * DB 名に使える文字だけに丸めます（最大 128 文字制限対策）。
 * @param {string} input
 * @param {number} [maxLength]
 */
export function sanitizeDbName(input, maxLength = 96) {
  const cleaned = input.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_');
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 9)}_${shortHash(input, 8)}`;
}

/**
 * @param {string} input
 * @param {number} [length]
 */
export function shortHash(input, length = 8) {
  return createHash('sha1').update(input).digest('hex').slice(0, length);
}

/**
 * Windows でもレポート表示を安定させるため、区切り文字を `/` に揃えます。
 * @param {string} value
 */
export function toPosixPath(value) {
  return value.replaceAll('\\', '/');
}

/**
 * @param {string} text
 * @param {number} spaces
 */
export function indent(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => (line ? pad + line : line))
    .join('\n');
}

/**
 * 数値として解釈できる値か確認しつつ number にします。
 * @param {unknown} value
 * @returns {number | null}
 */
export function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}
