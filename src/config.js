import path from 'node:path';
import process from 'node:process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { SqlcaseError, isPlainObject, normalizeEncoding, parseDotEnv, readTextFile } from './util.js';

const ENV_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const DEFAULT_CONFIG_NAME = 'sqlcase.config.yaml';
const BUNDLED_COMPOSE_FILE = fileURLToPath(new URL('../compose.yaml', import.meta.url));

/**
 * `.env.local` と `.env` を process.env に読み込みます（既存の環境変数は上書きしません）。
 * `.env.local` を先に読むため、Next.js と同じく `.env.local` が優先されます。
 * @param {string} dir
 */
export function loadDotEnv(dir) {
  for (const name of ['.env.local', '.env']) {
    loadDotEnvFile(path.join(dir, name));
  }
}

/**
 * @param {string} file
 */
function loadDotEnvFile(file) {
  if (!existsSync(file)) return;

  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(file);
    } catch (error) {
      throw new SqlcaseError(`環境変数ファイル ${file} を読み込めません`, { cause: error });
    }
    return;
  }

  for (const [key, value] of Object.entries(parseDotEnv(file))) {
    if (!Object.hasOwn(process.env, key)) process.env[key] = value;
  }
}

/**
 * @param {string} cwd
 * @param {string | undefined} explicit
 */
export function resolveConfigPath(cwd, explicit) {
  const candidate = explicit ?? process.env.SQLCASE_CONFIG ?? DEFAULT_CONFIG_NAME;
  return path.resolve(cwd, candidate);
}

/**
 * @param {{ cwd?: string, configPath?: string }} [options]
 * @returns {Promise<import('./types.js').Config>}
 */
export async function loadConfig(options = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  loadDotEnv(cwd);

  const configPath = resolveConfigPath(cwd, options.configPath);
  const configExists = existsSync(configPath);
  const explicitConfig =
    options.configPath !== undefined ||
    (process.env.SQLCASE_CONFIG !== undefined && process.env.SQLCASE_CONFIG !== '');
  if (!configExists && explicitConfig) {
    throw new SqlcaseError(`設定ファイルが見つかりません: ${configPath}`);
  }

  // 設定ファイルと同じ場所に .env がある場合はそちらも読みます。
  const configDir = path.dirname(configPath);
  if (configDir !== cwd) loadDotEnv(configDir);

  // 設定ファイルが無い場合はデフォルト設定で解決します（カスタマイズ項目があるときだけ
  // sqlcase.config.yaml を置く想定。明示指定したのに無い場合は上でエラーにします）。
  /** @type {unknown} */
  let parsed = {};
  if (configExists) {
    const text = await readTextFile(configPath);
    try {
      parsed = YAML.parse(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SqlcaseError(`設定ファイルの YAML を解析できません: ${configPath}\n${message}`, {
        cause: error,
      });
    }
  }

  const raw = expandEnvDeep(parsed ?? {}, '');
  if (!isPlainObject(raw)) {
    throw new SqlcaseError(`設定ファイルのトップレベルはマップである必要があります: ${configPath}`);
  }

  const dockerRaw = asObject(raw.docker, 'docker');
  const docker = {
    composeFile: resolveComposeFile(configDir, dockerRaw.composeFile, configExists),
    service: asString(dockerRaw.service, 'docker.service', 'sqlserver'),
    image: asString(
      dockerRaw.image,
      'docker.image',
      envOr('SQLCASE_IMAGE', 'mcr.microsoft.com/mssql/server:2022-latest'),
    ),
    platform: asString(dockerRaw.platform, 'docker.platform', envOr('SQLCASE_PLATFORM', 'linux/amd64')),
    pid: asString(dockerRaw.pid, 'docker.pid', envOr('SQLCASE_MSSQL_PID', 'Developer')),
    autoStart: asBoolean(dockerRaw.autoStart, 'docker.autoStart', true),
    waitTimeoutMs: asPositiveNumber(dockerRaw.waitTimeoutMs, 'docker.waitTimeoutMs', 180_000),
  };

  const connectionRaw = asObject(raw.connection, 'connection');
  const optionsRaw = asObject(connectionRaw.options, 'connection.options');
  const connection = {
    server: asString(connectionRaw.server, 'connection.server', envOr('SQLCASE_SERVER', 'localhost')),
    port: asPort(connectionRaw.port, 'connection.port', envPort()),
    user: asString(connectionRaw.user, 'connection.user', envOr('SQLCASE_USER', 'sa')),
    password: asString(
      connectionRaw.password,
      'connection.password',
      envOr('SQLCASE_SA_PASSWORD', ''),
    ),
    database: asString(connectionRaw.database, 'connection.database', envOr('SQLCASE_DB', 'sqlcase_work')),
    createDatabase: asBoolean(connectionRaw.createDatabase, 'connection.createDatabase', true),
    options: {
      encrypt: asBoolean(optionsRaw.encrypt, 'connection.options.encrypt', true),
      trustServerCertificate: asBoolean(
        optionsRaw.trustServerCertificate,
        'connection.options.trustServerCertificate',
        true,
      ),
    },
  };

  if (!connection.password) {
    throw new SqlcaseError('connection.password が空です', {
      hint: '.env.local（または .env）の SQLCASE_SA_PASSWORD を設定してください。',
    });
  }

  const pathsRaw = asObject(raw.paths, 'paths');
  const paths = {
    schema: asOptionalPath(pathsRaw.schema, 'paths.schema', configDir, './db/schema'),
    dacpac: asOptionalPath(pathsRaw.dacpac, 'paths.dacpac', configDir, './db/schema.dacpac'),
    seed: asOptionalPath(pathsRaw.seed, 'paths.seed', configDir, './db/seed'),
    cases: resolveFrom(configDir, asString(pathsRaw.cases, 'paths.cases', './cases')),
  };

  const filesRaw = asObject(raw.files, 'files');
  const files = {
    sqlEncoding: normalizeEncoding(
      asString(filesRaw.sqlEncoding, 'files.sqlEncoding', 'utf-8'),
      'files.sqlEncoding',
    ),
  };

  const sqlcmdRaw = asObject(raw.sqlcmd, 'sqlcmd');
  const sqlcmd = {
    enabled: asBoolean(sqlcmdRaw.enabled, 'sqlcmd.enabled', true),
    variables: asStringMap(sqlcmdRaw.variables, 'sqlcmd.variables'),
  };

  const dacpacRaw = asObject(raw.dacpac, 'dacpac');
  const dacpac = {
    sqlPackage: asString(dacpacRaw.sqlPackage, 'dacpac.sqlPackage', 'sqlpackage'),
    dropObjectsNotInSource: asBoolean(
      dacpacRaw.dropObjectsNotInSource,
      'dacpac.dropObjectsNotInSource',
      false,
    ),
    blockOnPossibleDataLoss: asBoolean(
      dacpacRaw.blockOnPossibleDataLoss,
      'dacpac.blockOnPossibleDataLoss',
      true,
    ),
    scriptDatabaseOptions: asBoolean(
      dacpacRaw.scriptDatabaseOptions,
      'dacpac.scriptDatabaseOptions',
      false,
    ),
    ignorePermissions: asBoolean(dacpacRaw.ignorePermissions, 'dacpac.ignorePermissions', true),
    ignoreRoleMembership: asBoolean(
      dacpacRaw.ignoreRoleMembership,
      'dacpac.ignoreRoleMembership',
      true,
    ),
    ignoreUserSettingsObjects: asBoolean(
      dacpacRaw.ignoreUserSettingsObjects,
      'dacpac.ignoreUserSettingsObjects',
      true,
    ),
    ignoreLoginSids: asBoolean(dacpacRaw.ignoreLoginSids, 'dacpac.ignoreLoginSids', true),
    variables: asStringMap(dacpacRaw.variables, 'dacpac.variables'),
    timeoutMs: asPositiveNumber(dacpacRaw.timeoutMs, 'dacpac.timeoutMs', 300_000),
  };

  const defaultsRaw = asObject(raw.defaults, 'defaults');
  const isolation = asString(defaultsRaw.isolation, 'defaults.isolation', 'transaction');
  if (isolation !== 'transaction' && isolation !== 'database') {
    throw new SqlcaseError(
      `defaults.isolation は "transaction" か "database" を指定してください（指定値: ${isolation}）`,
    );
  }

  const defaults = {
    isolation: /** @type {import('./types.js').IsolationMode} */ (isolation),
    timeoutMs: asPositiveNumber(defaultsRaw.timeoutMs, 'defaults.timeoutMs', 30_000),
    ordered: asBoolean(defaultsRaw.ordered, 'defaults.ordered', false),
    strictColumns: asBoolean(defaultsRaw.strictColumns, 'defaults.strictColumns', true),
    tolerance: asNonNegativeNumber(defaultsRaw.tolerance, 'defaults.tolerance', 0),
  };

  return {
    path: configPath,
    dir: configDir,
    docker,
    connection,
    paths,
    files,
    sqlcmd,
    dacpac,
    defaults,
  };
}

/**
 * @param {unknown} value
 * @param {string} location
 * @returns {Record<string, string>}
 */
function asStringMap(value, location) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw new SqlcaseError(`${location} はマップで指定してください`);
  }

  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new SqlcaseError(
        `${location}.${key} は SQLCMD 変数名として使えません（英数字と _ のみ、先頭は英字か _）`,
      );
    }
    if (item === undefined || item === null) continue;
    if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') {
      throw new SqlcaseError(`${location}.${key} は文字列・数値・真偽値で指定してください`);
    }
    out[key] = String(item);
  }
  return out;
}

/**
 * @param {string} configDir
 * @param {string} value
 */
function resolveFrom(configDir, value) {
  return path.isAbsolute(value) ? value : path.resolve(configDir, value);
}

/**
 * compose ファイルを解決します。
 * 優先順位: 明示指定 > 設定階層の compose.yaml（設定ファイルがある場合のみ）> 同梱。
 * 設定ファイルが無い場合（隠蔽モード）は同梱を常に使い、プロジェクト側の
 * compose.yaml（Next.js アプリ用のものなど）を誤って拾わないようにします。
 * @param {string} configDir
 * @param {unknown} specified
 * @param {boolean} configExists
 * @returns {string}
 */
function resolveComposeFile(configDir, specified, configExists) {
  if (specified !== undefined && specified !== null) {
    return resolveFrom(configDir, asString(specified, 'docker.composeFile', './compose.yaml'));
  }
  if (!configExists) return BUNDLED_COMPOSE_FILE;
  const local = path.join(configDir, 'compose.yaml');
  return existsSync(local) ? local : BUNDLED_COMPOSE_FILE;
}

/**
 * 環境変数が設定されていればその値、無ければ fallback を返します。
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
function envOr(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/**
 * 接続ポートの既定値（環境変数 SQLCASE_PORT があればそれ）。
 * @returns {number}
 */
function envPort() {
  const raw = process.env.SQLCASE_PORT;
  if (raw === undefined || raw === '') return 14333;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65_535) {
    throw new SqlcaseError(`環境変数 SQLCASE_PORT が不正です: ${raw}（1〜65535 の整数）`);
  }
  return num;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {string} configDir
 * @param {string} fallback
 * @returns {string | null}
 */
function asOptionalPath(value, location, configDir, fallback) {
  if (value === null || value === '') return null;
  return resolveFrom(configDir, asString(value, location, fallback));
}

/**
 * @param {unknown} value
 * @param {string} location
 * @returns {Record<string, unknown>}
 */
function asObject(value, location) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw new SqlcaseError(`${location} はマップで指定してください`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {string} fallback
 */
function asString(value, location, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') {
    throw new SqlcaseError(`${location} は文字列で指定してください（指定値: ${String(value)}）`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {boolean} fallback
 */
function asBoolean(value, location, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') {
    throw new SqlcaseError(`${location} は true / false で指定してください（指定値: ${String(value)}）`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {number} fallback
 */
function asPositiveNumber(value, location, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new SqlcaseError(`${location} は正の数値で指定してください（指定値: ${String(value)}）`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {number} fallback
 */
function asNonNegativeNumber(value, location, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SqlcaseError(`${location} は 0 以上の数値で指定してください（指定値: ${String(value)}）`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} location
 * @param {number} fallback
 */
function asPort(value, location, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isInteger(num) || num < 1 || num > 65_535) {
    throw new SqlcaseError(`${location} は 1〜65535 の整数で指定してください（指定値: ${String(value)}）`);
  }
  return num;
}

/**
 * 文字列中の ${VAR} / ${VAR:-default} を環境変数で展開します。
 * @param {unknown} value
 * @param {string} location
 * @returns {unknown}
 */
function expandEnvDeep(value, location) {
  if (typeof value === 'string') return expandEnvString(value, location);
  if (Array.isArray(value)) return value.map((item, index) => expandEnvDeep(item, `${location}[${index}]`));
  if (isPlainObject(value)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = expandEnvDeep(item, location ? `${location}.${key}` : key);
    }
    return out;
  }
  return value;
}

/**
 * @param {string} value
 * @param {string} location
 */
function expandEnvString(value, location) {
  return value.replace(ENV_PATTERN, (match, name, fallback) => {
    if (Object.hasOwn(process.env, name)) return process.env[name] ?? '';
    if (fallback !== undefined) return fallback;
    throw new SqlcaseError(`環境変数 ${name} が未設定です${location ? `（${location}）` : ''}`, {
      hint: `.env.local に ${name}=... を追加するか、シェルで export してください。`,
    });
  });
}
