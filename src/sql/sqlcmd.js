import { SqlcaseError } from '../util.js';

/** @typedef {'exit' | 'ignore'} OnErrorMode */

const VARIABLE_REFERENCE = /\$\(([^)]*)\)/g;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DIRECTIVE = /^[ \t]*:([A-Za-z][A-Za-z0-9_]*)(.*)$/;
const SHELL_COMMAND = /^[ \t]*!!/;

/**
 * `db/schema` の SQL を sqlcmd スクリプトとして前処理します。
 *
 * 対応する構文:
 * - `:setvar NAME value`
 * - `$(NAME)`（変数名は大文字小文字を区別しない）
 * - `:on error exit|ignore`
 *
 * ディレクティブ行は空行に置き換えるため、行番号は元のファイルと一致します。
 *
 * @param {string} text
 * @param {{ file: string, variables?: Record<string, string> }} options
 * @returns {{ text: string, onErrorByLine: OnErrorMode[] }}
 */
export function preprocessSqlcmdScript(text, options) {
  const file = options.file;
  const source = text.replace(/^\uFEFF/, '');
  const lines = source.split(/\r\n|\n|\r/);
  /** @type {Map<string, { name: string, value: string }>} */
  const variables = new Map();

  for (const [name, value] of Object.entries(options.variables ?? {})) {
    if (!VARIABLE_NAME.test(name)) {
      throw new SqlcaseError(`sqlcmd 変数名として使えません: ${name}`, {
        hint: '変数名は英数字と _ のみ使えます（先頭は英字か _）。',
      });
    }
    variables.set(name.toLowerCase(), { name, value: String(value) });
  }

  /** @type {OnErrorMode} */
  let onError = 'exit';
  /** @type {OnErrorMode[]} */
  const onErrorByLine = [];
  /** @type {string[]} */
  const output = [];

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];

    if (SHELL_COMMAND.test(line)) {
      throw new SqlcaseError(
        `${file}:${lineNumber}: シェルコマンド（!!）は sqlcase では実行できません`,
        { hint: '!! の行を削除するか、必要な処理を SQL で書き直してください。' },
      );
    }

    const directive = DIRECTIVE.exec(line);
    if (directive) {
      const name = directive[1].toLowerCase();
      const rest = directive[2];

      if (name === 'setvar') {
        applySetvar(variables, rest, file, lineNumber);
      } else if (name === 'on') {
        onError = applyOnError(rest, file, lineNumber);
      } else {
        throw unsupportedDirective(file, lineNumber, `:${directive[1]}`);
      }

      output.push('');
      onErrorByLine.push(onError);
      continue;
    }

    if (/^[ \t]*:/.test(line)) {
      throw unsupportedDirective(file, lineNumber, line.trim());
    }

    output.push(replaceVariables(line, variables, file, lineNumber));
    onErrorByLine.push(onError);
  }

  return { text: output.join('\n'), onErrorByLine };
}

/**
 * バッチの実行時に適用される `:on error` のモードを返します。
 * sqlcmd はバッチを送信する時点の設定を使うため、バッチ末尾の行のモードを採用します。
 *
 * @param {{ sql: string, startLine: number }} batch
 * @param {OnErrorMode[]} onErrorByLine
 * @returns {OnErrorMode}
 */
export function batchOnError(batch, onErrorByLine) {
  const lineCount = batch.sql.split('\n').length;
  const index = batch.startLine + lineCount - 2;
  return onErrorByLine[index] ?? 'exit';
}

/**
 * @param {Map<string, { name: string, value: string }>} variables
 * @param {string} rest `:setvar` より後ろの文字列
 * @param {string} file
 * @param {number} lineNumber
 */
function applySetvar(variables, rest, file, lineNumber) {
  const match = /^[ \t]+(\S+)(?:[ \t]+(.*))?$/.exec(rest);
  if (!match) {
    throw new SqlcaseError(`${file}:${lineNumber}: :setvar の書式が不正です`, {
      hint: ':setvar NAME value の形式で指定してください。',
    });
  }

  const name = unquote(match[1]);
  if (!VARIABLE_NAME.test(name)) {
    throw new SqlcaseError(`${file}:${lineNumber}: sqlcmd 変数名として使えません: ${name}`, {
      hint: '変数名は英数字と _ のみ使えます（先頭は英字か _）。',
    });
  }

  if (match[2] === undefined) {
    variables.delete(name.toLowerCase());
    return;
  }

  const value = replaceVariables(unquote(match[2]), variables, file, lineNumber);
  variables.set(name.toLowerCase(), { name, value });
}

/**
 * @param {string} rest `:on` より後ろの文字列
 * @param {string} file
 * @param {number} lineNumber
 * @returns {OnErrorMode}
 */
function applyOnError(rest, file, lineNumber) {
  const match = /^[ \t]+error[ \t]+(exit|ignore)[ \t]*$/i.exec(rest);
  if (!match) {
    throw new SqlcaseError(`${file}:${lineNumber}: :on error の書式が不正です`, {
      hint: ':on error exit または :on error ignore を指定してください。',
    });
  }
  return /** @type {OnErrorMode} */ (match[1].toLowerCase());
}

/**
 * @param {string} line
 * @param {Map<string, { name: string, value: string }>} variables
 * @param {string} file
 * @param {number} lineNumber
 */
function replaceVariables(line, variables, file, lineNumber) {
  return line.replace(VARIABLE_REFERENCE, (match, rawName) => {
    const name = String(rawName).trim();
    if (!VARIABLE_NAME.test(name)) {
      throw new SqlcaseError(
        `${file}:${lineNumber}: sqlcmd 変数名として使えません: ${name || '(空)'}`,
        { hint: '$(NAME) の NAME は英数字と _ のみ使えます（先頭は英字か _）。' },
      );
    }

    const variable = variables.get(name.toLowerCase());
    if (!variable) {
      throw new SqlcaseError(
        `${file}:${lineNumber}: sqlcmd 変数 $(${name}) が定義されていません`,
        {
          hint:
            `:setvar ${name} value を追加するか、` +
            `sqlcase.config.yaml の sqlcmd.variables.${name} に値を設定してください。`,
        },
      );
    }
    return variable.value;
  });
}

/**
 * @param {string} value
 */
function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('""', '"');
  }
  return trimmed;
}

/**
 * @param {string} file
 * @param {number} lineNumber
 * @param {string} directive
 */
function unsupportedDirective(file, lineNumber, directive) {
  return new SqlcaseError(`${file}:${lineNumber}: sqlcmd の ${directive} は未対応です`, {
    hint:
      '対応している sqlcmd 構文は :setvar / $(NAME) / :on error です。' +
      ':r（インクルード）や :connect などは使えません。',
  });
}
