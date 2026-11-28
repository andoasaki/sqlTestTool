import { spawn } from 'node:child_process';
import { SqlcaseError } from './util.js';

/** @typedef {import('./types.js').Config} Config */

/**
 * @param {Config} config
 * @param {string[]} args
 */
function composeArgs(config, args) {
  return ['compose', '-f', config.docker.composeFile, '--project-directory', config.dir, ...args];
}

/**
 * 設定値を compose.yaml の ${...} に渡します（設定ファイルを単一の情報源にするため）。
 * @param {Config} config
 */
function composeEnv(config) {
  return {
    ...process.env,
    SQLCASE_IMAGE: config.docker.image,
    SQLCASE_PLATFORM: config.docker.platform,
    SQLCASE_MSSQL_PID: config.docker.pid,
    SQLCASE_PORT: String(config.connection.port),
    SQLCASE_SA_PASSWORD: config.connection.password,
  };
}

/**
 * @param {Config} config
 * @returns {Promise<boolean>}
 */
export async function isDockerAvailable() {
  const result = await spawnCapture('docker', ['info', '--format', '{{.ServerVersion}}']);
  return result.code === 0;
}

/**
 * @param {Config} config
 * @returns {Promise<void>}
 */
export async function ensureDockerUp(config) {
  if (!(await isDockerAvailable())) {
    throw new SqlcaseError('Docker に接続できません', {
      hint: 'Docker Desktop（または docker daemon）が起動しているか確認してください。',
    });
  }

  const waitSeconds = Math.max(1, Math.ceil(config.docker.waitTimeoutMs / 1000));
  const result = await spawnCapture(
    'docker',
    composeArgs(config, ['up', '-d', '--wait', '--wait-timeout', String(waitSeconds)]),
    { env: composeEnv(config), cwd: config.dir, timeoutMs: config.docker.waitTimeoutMs + 60_000 },
  );

  if (result.code !== 0) {
    throw new SqlcaseError('SQL Server コンテナを起動できませんでした', {
      hint: result.stderr.trim() || undefined,
    });
  }
}

/**
 * @param {Config} config
 * @returns {Promise<void>}
 */
export async function ensureDockerDown(config) {
  const result = await spawnCapture('docker', composeArgs(config, ['down']), {
    env: composeEnv(config),
    cwd: config.dir,
    timeoutMs: 120_000,
  });

  if (result.code !== 0) {
    throw new SqlcaseError('コンテナを停止できませんでした', { hint: result.stderr.trim() || undefined });
  }
}

/**
 * コンテナ内の sqlcmd で対話シェルを開きます。
 * @param {Config} config
 */
export async function openSqlShell(config) {
  const db = JSON.stringify(config.connection.database);
  const user = JSON.stringify(config.connection.user);
  const script = [
    'if [ -x /opt/mssql-tools18/bin/sqlcmd ]; then',
    '  exec /opt/mssql-tools18/bin/sqlcmd -S 127.0.0.1 -U ' + user + ' -P "$MSSQL_SA_PASSWORD" -d ' + db + ' -C',
    'fi',
    'if [ -x /opt/mssql-tools/bin/sqlcmd ]; then',
    '  exec /opt/mssql-tools/bin/sqlcmd -S 127.0.0.1 -U ' + user + ' -P "$MSSQL_SA_PASSWORD" -d ' + db,
    'fi',
    'echo "コンテナ内に sqlcmd が見つかりません（Azure SQL Edge など）。" >&2',
    'exit 1',
  ].join('\n');

  const result = await spawnCapture(
    'docker',
    composeArgs(config, ['exec', config.docker.service, 'sh', '-c', script]),
    { env: composeEnv(config), cwd: config.dir, inherit: true },
  );

  if (result.code !== 0) {
    throw new SqlcaseError('sqlcmd を起動できませんでした');
  }
}

/**
 * Apple Silicon で公式イメージを使うときの注意書きを返します。
 * @param {Config} config
 * @returns {string | null}
 */
export function platformAdvisory(config) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return null;

  if (/mssql\/server/.test(config.docker.image) && config.docker.platform === 'linux/amd64') {
    return 'Apple Silicon で公式 SQL Server イメージ（amd64）を実行します。Docker Desktop の「Use Rosetta for x86_64/amd64 emulation」を有効にしてください。初回起動には 1〜2 分かかります。';
  }
  if (/azure-sql-edge/.test(config.docker.image) && config.docker.platform !== 'linux/arm64') {
    return 'Azure SQL Edge は arm64 イメージです。SQLCASE_PLATFORM=linux/arm64 を指定してください。';
  }
  return null;
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, timeoutMs?: number, inherit?: boolean }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function spawnCapture(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill('SIGKILL');
        }, options.timeoutMs)
      : null;

    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      const err = /** @type {NodeJS.ErrnoException} */ (error);
      reject(
        new SqlcaseError(
          err.code === 'ENOENT'
            ? `${command} コマンドが見つかりません`
            : `${command} の実行に失敗しました: ${err.message}`,
          { cause: error, hint: err.code === 'ENOENT' ? 'Docker Desktop をインストールしてください。' : undefined },
        ),
      );
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
