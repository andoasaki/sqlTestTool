import { SqlcaseError } from '../util.js';

/**
 * ssms / sqlcmd のバッチ区切り（GO）で SQL を分割します。
 *
 * - `GO` は行単体（前後の空白・`--` コメントのみ許可）のときだけ区切りとして扱う
 * - 文字列・引用識別子・コメントの中の GO は区切りにしない
 * - `GO 3` のような繰り返し指定は未対応
 *
 * @param {string} text
 * @returns {{ sql: string, startLine: number }[]}
 */
export function splitBatches(text) {
  const source = text.replace(/^\uFEFF/, '');
  const lines = source.split(/\r\n|\n|\r/);

  /** @type {{ sql: string, startLine: number }[]} */
  const batches = [];
  /** @type {string[]} */
  let current = [];
  let currentStart = 1;
  /** @type {ScannerState} */
  let state = 'normal';
  let blockDepth = 0;

  /**
   * @param {number} nextStartLine
   */
  const flush = (nextStartLine) => {
    const sql = current.join('\n');
    if (sql.trim() !== '') batches.push({ sql, startLine: currentStart });
    current = [];
    currentStart = nextStartLine;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];

    if (state === 'normal') {
      const match = GO_PATTERN.exec(line);
      if (match) {
        if (match[1] !== undefined && Number(match[1]) !== 1) {
          throw new SqlcaseError(
            `GO ${match[1]}（繰り返し指定）は未対応です（${lineNumber} 行目）`,
            { hint: '同じ SQL を複数回流したい場合は GO を複数行に分けてください。' },
          );
        }
        flush(lineNumber + 1);
        continue;
      }
    }

    current.push(line);
    ({ state, blockDepth } = scanLine(line, state, blockDepth));
  }

  flush(lines.length + 1);

  return batches;
}

const GO_PATTERN = /^[ \t]*GO[ \t]*(?:(\d+)[ \t]*)?(?:--.*)?$/i;

/** @typedef {'normal' | 'string' | 'dquote' | 'bracket' | 'block'} ScannerState */

/**
 * 1 行分スキャンして、行末時点の字句状態を返します。
 * @param {string} line
 * @param {ScannerState} initial
 * @param {number} initialDepth
 * @returns {{ state: ScannerState, blockDepth: number }}
 */
function scanLine(line, initial, initialDepth) {
  /** @type {ScannerState} */
  let state = initial;
  let blockDepth = initialDepth;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    switch (state) {
      case 'normal':
        if (ch === '-' && line[i + 1] === '-') {
          // 行コメントの終わりは行末なので、以降は見なくてよい
          return { state, blockDepth };
        }
        if (ch === '/' && line[i + 1] === '*') {
          state = 'block';
          blockDepth = 1;
          i += 2;
          continue;
        }
        if (ch === "'") {
          state = 'string';
          i += 1;
          continue;
        }
        if (ch === '"') {
          state = 'dquote';
          i += 1;
          continue;
        }
        if (ch === '[') {
          state = 'bracket';
          i += 1;
          continue;
        }
        i += 1;
        continue;

      case 'string':
        if (ch === "'") {
          if (line[i + 1] === "'") {
            i += 2;
            continue;
          }
          state = 'normal';
          i += 1;
          continue;
        }
        i += 1;
        continue;

      case 'dquote':
        if (ch === '"') {
          if (line[i + 1] === '"') {
            i += 2;
            continue;
          }
          state = 'normal';
          i += 1;
          continue;
        }
        i += 1;
        continue;

      case 'bracket':
        if (ch === ']') {
          if (line[i + 1] === ']') {
            i += 2;
            continue;
          }
          state = 'normal';
          i += 1;
          continue;
        }
        i += 1;
        continue;

      case 'block':
        if (ch === '/' && line[i + 1] === '*') {
          blockDepth += 1;
          i += 2;
          continue;
        }
        if (ch === '*' && line[i + 1] === '/') {
          blockDepth -= 1;
          i += 2;
          if (blockDepth === 0) state = 'normal';
          continue;
        }
        i += 1;
        continue;

      default:
        i += 1;
    }
  }

  if (blockDepth === 0 && state === 'block') state = 'normal';

  return { state, blockDepth };
}
