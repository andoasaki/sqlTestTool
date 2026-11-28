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
 */
export async function readTextFile(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    const err = /** @type {NodeJS.ErrnoException} */ (error);
    if (err.code === 'ENOENT') {
      throw new SqlcaseError(`ファイルが見つかりません: ${file}`, { cause: error });
    }
    throw new SqlcaseError(`ファイルを読み込めません: ${file} (${err.message})`, { cause: error });
  }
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
