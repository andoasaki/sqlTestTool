import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import YAML from 'yaml';
import { SqlcaseError, isPlainObject, readSqlFile, readTextFile, toPosixPath } from '../util.js';
import { parseParams } from '../sql/types.js';

/** @typedef {import('../types.js').CaseSpec} CaseSpec */
/** @typedef {import('../types.js').ExpectationSpec} ExpectationSpec */
/** @typedef {import('../types.js').CompareOptions} CompareOptions */
/** @typedef {import('../types.js').DefaultsConfig} DefaultsConfig */

const CASE_FILE_NAMES = ['case.yaml', 'case.yml'];
const ALLOWED_CASE_KEYS = new Set([
  'name',
  'description',
  'tags',
  'params',
  'session',
  'isolation',
  'timeoutMs',
  'setup',
  'query',
  'compare',
  'expect',
  'skip',
]);
const ALLOWED_COMPARE_KEYS = new Set(['ordered', 'key', 'exclude', 'tolerance', 'strictColumns']);
const ALLOWED_EXPECT_KEYS = new Set(['rows', 'rowCount', 'contains', 'notContains', 'columns']);

/**
 * cases ディレクトリ以下から case.yaml / case.yml のあるディレクトリを探します。
 * @param {string} casesDir
 * @returns {Promise<string[]>}
 */
export async function discoverCaseDirs(casesDir) {
  if (!existsSync(casesDir)) {
    throw new SqlcaseError(`cases ディレクトリが見つかりません: ${casesDir}`, {
      hint: 'sqlcase.config.yaml の paths.cases を確認してください。',
    });
  }

  /** @type {string[]} */
  const dirs = [];

  /**
   * @param {string} dir
   */
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    if (entries.some((entry) => entry.isFile() && CASE_FILE_NAMES.includes(entry.name))) {
      dirs.push(dir);
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'expected') {
        continue;
      }
      await walk(path.join(dir, entry.name));
    }
  };

  await walk(casesDir);
  return dirs;
}

/**
 * @param {string} caseDir
 * @param {string} casesRoot
 * @param {{ defaults: DefaultsConfig, recordMode?: boolean, sqlEncoding?: string }} options
 * @returns {Promise<CaseSpec>}
 */
export async function loadCase(caseDir, casesRoot, options) {
  const id = toPosixPath(path.relative(casesRoot, caseDir)) || path.basename(caseDir);
  const sqlEncoding = options.sqlEncoding ?? 'utf-8';
  const yamlPath = CASE_FILE_NAMES.map((name) => path.join(caseDir, name)).find((file) => existsSync(file));
  if (!yamlPath) {
    throw new SqlcaseError(`case.yaml が見つかりません: ${caseDir}`);
  }

  const text = await readTextFile(yamlPath);
  /** @type {unknown} */
  let raw;
  try {
    raw = YAML.parse(text) ?? {};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SqlcaseError(`${id}/case.yaml を解析できません\n${message}`, { cause: error });
  }

  if (!isPlainObject(raw)) {
    throw new SqlcaseError(`${id}/case.yaml のトップレベルはマップである必要があります`);
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CASE_KEYS.has(key)) {
      throw new SqlcaseError(`${id}/case.yaml: 未知のキー "${key}" があります`, {
        hint: `使えるキー: ${[...ALLOWED_CASE_KEYS].join(', ')}`,
      });
    }
  }

  const params = parseParams(raw.params, `${id}.params`);
  const session = parseSession(raw.session, id);
  const isolation = parseIsolation(raw.isolation, options.defaults.isolation, id);
  const timeoutMs = parsePositiveNumber(raw.timeoutMs, `${id}.timeoutMs`, options.defaults.timeoutMs);
  const tags = parseStringArray(raw.tags, `${id}.tags`);
  const compare = parseCompare(raw.compare, id, options.defaults);

  const setupPath = await resolveSetupPath(raw.setup, caseDir, id);
  const setupSql = setupPath ? await readSqlFile(setupPath, sqlEncoding) : null;

  const queryPath = resolveQueryPath(raw.query, caseDir, id);
  const querySql = await readSqlFile(queryPath, sqlEncoding);
  if (querySql.trim() === '') {
    throw new SqlcaseError(`${id}: テスト対象の SQL が空です: ${queryPath}`);
  }

  const expect = await parseExpectation(raw.expect, caseDir, id, Boolean(options.recordMode));

  return {
    id,
    dir: caseDir,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : id,
    tags,
    params,
    session,
    isolation,
    timeoutMs,
    setupPath,
    setupSql,
    queryPath,
    querySql,
    compare,
    expect,
    skip: raw.skip === true,
  };
}

/**
 * @param {import('../types.js').Config} config
 * @param {{ recordMode?: boolean }} [options]
 * @returns {Promise<CaseSpec[]>}
 */
export async function loadAllCases(config, options = {}) {
  const dirs = await discoverCaseDirs(config.paths.cases);
  /** @type {CaseSpec[]} */
  const cases = [];

  for (const dir of dirs) {
    cases.push(
      await loadCase(dir, config.paths.cases, {
        defaults: config.defaults,
        sqlEncoding: config.files.sqlEncoding,
        ...options,
      }),
    );
  }

  return cases;
}

/**
 * @param {CaseSpec[]} cases
 * @param {{ paths?: string[], tags?: string[] }} filter
 */
export function filterCases(cases, filter) {
  const paths = (filter.paths ?? []).filter((value) => value !== '');
  const tags = (filter.tags ?? []).filter((value) => value !== '');

  if (paths.length === 0 && tags.length === 0) return cases;

  return cases.filter((spec) => {
    const pathMatched = paths.length === 0 || paths.some((prefix) => spec.id.includes(prefix));
    const tagMatched = tags.length === 0 || tags.some((tag) => spec.tags.includes(tag));
    return pathMatched && tagMatched;
  });
}

/**
 * `--update` 用に期待値ファイルのパスを返します。
 * @param {CaseSpec} spec
 */
export function expectedRowsTarget(spec) {
  if (spec.expect.rowsInline) {
    throw new SqlcaseError(`${spec.id}: rows を case.yaml に直接書いているため --update できません`, {
      hint: 'expect.rows を expected/rows.json などのファイルパスにしてください。',
    });
  }
  return spec.expect.rowsPath ?? path.join(spec.dir, 'expected', 'rows.json');
}

/**
 * @param {CaseSpec} spec
 * @param {Array<Record<string, unknown>>} rows
 * @returns {Promise<string>}
 */
export async function writeExpectedRows(spec, rows) {
  const target = expectedRowsTarget(spec);
  await mkdir(path.dirname(target), { recursive: true });

  const text = /\.ya?ml$/i.test(target)
    ? YAML.stringify(rows)
    : `${JSON.stringify(rows, null, 2)}\n`;

  await writeFile(target, text, 'utf8');
  return target;
}

/**
 * @param {unknown} raw
 * @param {string} id
 * @returns {string[]}
 */
function parseSession(raw, id) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw) && raw.every((item) => typeof item === 'string')) return raw;
  throw new SqlcaseError(`${id}.session は文字列または文字列の配列で指定してください`);
}

/**
 * @param {unknown} raw
 * @param {import('../types.js').IsolationMode} fallback
 * @param {string} id
 * @returns {import('../types.js').IsolationMode}
 */
function parseIsolation(raw, fallback, id) {
  if (raw === undefined || raw === null) return fallback;
  if (raw !== 'transaction' && raw !== 'database') {
    throw new SqlcaseError(`${id}.isolation は "transaction" か "database" を指定してください`);
  }
  return raw;
}

/**
 * @param {unknown} raw
 * @param {string} id
 * @param {DefaultsConfig} defaults
 * @returns {CompareOptions}
 */
function parseCompare(raw, id, defaults) {
  if (raw === undefined || raw === null) {
    return {
      ordered: defaults.ordered,
      key: [],
      exclude: [],
      tolerance: defaults.tolerance,
      strictColumns: defaults.strictColumns,
    };
  }
  if (!isPlainObject(raw)) {
    throw new SqlcaseError(`${id}.compare はマップで指定してください`);
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_COMPARE_KEYS.has(key)) {
      throw new SqlcaseError(`${id}.compare: 未知のキー "${key}" があります`, {
        hint: `使えるキー: ${[...ALLOWED_COMPARE_KEYS].join(', ')}`,
      });
    }
  }

  return {
    ordered: parseBoolean(raw.ordered, `${id}.compare.ordered`, defaults.ordered),
    key: parseStringArray(raw.key, `${id}.compare.key`),
    exclude: parseStringArray(raw.exclude, `${id}.compare.exclude`),
    tolerance: parseNonNegativeNumber(raw.tolerance, `${id}.compare.tolerance`, defaults.tolerance),
    strictColumns: parseBoolean(raw.strictColumns, `${id}.compare.strictColumns`, defaults.strictColumns),
  };
}

/**
 * @param {unknown} raw
 * @param {string} caseDir
 * @param {string} id
 * @returns {Promise<string | null>}
 */
async function resolveSetupPath(raw, caseDir, id) {
  if (raw === null || raw === false) return null;

  const candidate = typeof raw === 'string' ? path.resolve(caseDir, raw) : path.join(caseDir, 'setup.sql');
  if (typeof raw === 'string' && !existsSync(candidate)) {
    throw new SqlcaseError(`${id}: setup に指定されたファイルが見つかりません: ${candidate}`);
  }
  return existsSync(candidate) ? candidate : null;
}

/**
 * @param {unknown} raw
 * @param {string} caseDir
 * @param {string} id
 */
function resolveQueryPath(raw, caseDir, id) {
  if (raw === undefined || raw === null) return path.join(caseDir, 'query.sql');
  if (typeof raw !== 'string') {
    throw new SqlcaseError(`${id}.query はファイルパスで指定してください`);
  }
  const candidate = path.resolve(caseDir, raw);
  if (!existsSync(candidate)) {
    throw new SqlcaseError(`${id}: query に指定されたファイルが見つかりません: ${candidate}`);
  }
  return candidate;
}

/**
 * @param {unknown} raw
 * @param {string} caseDir
 * @param {string} id
 * @param {boolean} recordMode
 * @returns {Promise<ExpectationSpec>}
 */
async function parseExpectation(raw, caseDir, id, recordMode) {
  const empty = {
    rows: null,
    rowsPath: null,
    rowsInline: false,
    rowCount: null,
    contains: null,
    notContains: null,
    columns: null,
  };

  if (raw === undefined || raw === null) {
    if (recordMode) return empty;
    throw new SqlcaseError(`${id}: expect を定義してください`, {
      hint: '初回は `sqlcase run --update` で期待値を作れます（expect なしでも実行できます）。',
    });
  }

  if (!isPlainObject(raw)) {
    throw new SqlcaseError(`${id}.expect はマップで指定してください`);
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_EXPECT_KEYS.has(key)) {
      throw new SqlcaseError(`${id}.expect: 未知のキー "${key}" があります`, {
        hint: `使えるキー: ${[...ALLOWED_EXPECT_KEYS].join(', ')}`,
      });
    }
  }

  /** @type {ExpectationSpec} */
  const expect = { ...empty };

  if (raw.rows !== undefined && raw.rows !== null) {
    if (Array.isArray(raw.rows)) {
      expect.rows = parseRows(raw.rows, `${id}.expect.rows`);
      expect.rowsInline = true;
    } else if (typeof raw.rows === 'string') {
      const rowsPath = path.resolve(caseDir, raw.rows);
      expect.rowsPath = rowsPath;
      expect.rows = await loadRowsFile(rowsPath, id, recordMode);
    } else {
      throw new SqlcaseError(`${id}.expect.rows は配列またはファイルパスで指定してください`);
    }
  }

  if (raw.rowCount !== undefined && raw.rowCount !== null) {
    expect.rowCount = parseRowCount(raw.rowCount, `${id}.expect.rowCount`);
  }

  if (raw.contains !== undefined && raw.contains !== null) {
    expect.contains = parsePatterns(raw.contains, `${id}.expect.contains`);
  }
  if (raw.notContains !== undefined && raw.notContains !== null) {
    expect.notContains = parsePatterns(raw.notContains, `${id}.expect.notContains`);
  }
  if (raw.columns !== undefined && raw.columns !== null) {
    expect.columns = parseStringArray(raw.columns, `${id}.expect.columns`);
    if (expect.columns.length === 0) {
      throw new SqlcaseError(`${id}.expect.columns は 1 つ以上の列名を指定してください`);
    }
  }

  const hasExpectation =
    expect.rows !== null ||
    expect.rowCount !== null ||
    expect.contains !== null ||
    expect.notContains !== null ||
    expect.columns !== null;

  if (!hasExpectation) {
    if (recordMode) return empty;
    throw new SqlcaseError(`${id}.expect に比較条件がありません`, {
      hint: 'rows / rowCount / contains / notContains / columns のいずれかを指定してください。',
    });
  }

  return expect;
}

/**
 * @param {string} file
 * @param {string} id
 * @param {boolean} recordMode
 * @returns {Promise<Array<Record<string, unknown>> | null>}
 */
async function loadRowsFile(file, id, recordMode) {
  if (!existsSync(file)) {
    if (recordMode) return null;
    throw new SqlcaseError(`${id}: 期待値ファイルが見つかりません: ${file}`, {
      hint: '`sqlcase run --update` で生成できます。',
    });
  }

  const text = await readTextFile(file);
  /** @type {unknown} */
  let parsed;
  try {
    parsed = /\.json$/i.test(file) ? JSON.parse(text) : YAML.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SqlcaseError(`${id}: 期待値ファイルを解析できません: ${file}\n${message}`, { cause: error });
  }

  if (!Array.isArray(parsed)) {
    throw new SqlcaseError(`${id}: 期待値ファイルは配列である必要があります: ${file}`);
  }
  return parseRows(parsed, `${id}.expect.rows`);
}

/**
 * @param {unknown[]} rows
 * @param {string} location
 * @returns {Array<Record<string, unknown>>}
 */
function parseRows(rows, location) {
  return rows.map((row, index) => {
    if (!isPlainObject(row)) {
      throw new SqlcaseError(`${location}[${index}] はマップ（列名: 値）で指定してください`);
    }
    if (Object.keys(row).length === 0) {
      throw new SqlcaseError(`${location}[${index}] が空です`, {
        hint: '空の期待値行は比較条件にならないため許可していません。',
      });
    }
    return row;
  });
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @returns {number | import('../types.js').RowCountExpectation}
 */
function parseRowCount(raw, location) {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) {
      throw new SqlcaseError(`${location} は 0 以上の整数で指定してください`);
    }
    return raw;
  }
  if (isPlainObject(raw)) {
    const allowed = new Set(['min', 'max']);
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) {
        throw new SqlcaseError(`${location}: 未知のキー "${key}" があります（min / max のみ）`);
      }
    }
    const min = raw.min === undefined ? undefined : parseCountValue(raw.min, `${location}.min`);
    const max = raw.max === undefined ? undefined : parseCountValue(raw.max, `${location}.max`);
    if (min !== undefined && max !== undefined && min > max) {
      throw new SqlcaseError(`${location}: min (${min}) が max (${max}) を超えています`);
    }
    if (min === undefined && max === undefined) {
      throw new SqlcaseError(`${location}: min か max を指定してください`);
    }
    return { min, max };
  }
  throw new SqlcaseError(`${location} は整数または { min, max } で指定してください`);
}

/**
 * @param {unknown} raw
 * @param {string} location
 */
function parseCountValue(raw, location) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new SqlcaseError(`${location} は 0 以上の整数で指定してください`);
  }
  return raw;
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @returns {Array<Record<string, unknown>>}
 */
function parsePatterns(raw, location) {
  if (!Array.isArray(raw)) {
    throw new SqlcaseError(`${location} は配列で指定してください`);
  }
  return raw.map((pattern, index) => {
    if (!isPlainObject(pattern) || Object.keys(pattern).length === 0) {
      throw new SqlcaseError(`${location}[${index}] は空でないマップで指定してください`);
    }
    return pattern;
  });
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @param {string[]} [fallback]
 * @returns {string[]}
 */
function parseStringArray(raw, location, fallback = []) {
  if (raw === undefined || raw === null) return fallback;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || item === '')) {
    throw new SqlcaseError(`${location} は空でない文字列の配列で指定してください`);
  }
  return [...new Set(raw)];
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @param {boolean} fallback
 */
function parseBoolean(raw, location, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'boolean') {
    throw new SqlcaseError(`${location} は true / false で指定してください`);
  }
  return raw;
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @param {number} fallback
 */
function parsePositiveNumber(raw, location, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new SqlcaseError(`${location} は正の数値で指定してください`);
  }
  return raw;
}

/**
 * @param {unknown} raw
 * @param {string} location
 * @param {number} fallback
 */
function parseNonNegativeNumber(raw, location, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new SqlcaseError(`${location} は 0 以上の数値で指定してください`);
  }
  return raw;
}
