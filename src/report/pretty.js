import { formatDuration, formatRow, indent } from '../util.js';
import { describeSqlError } from '../sql/runner.js';

/** @typedef {import('../types.js').Failure} Failure */
/** @typedef {import('../types.js').CaseRunResult} CaseRunResult */
/** @typedef {import('../types.js').Summary} Summary */

const MAX_FAILURES = 15;

/**
 * @param {{ out: NodeJS.WritableStream, colors: ReturnType<typeof import('../util.js').createColors> }} options
 */
export function createPrettyReporter({ out, colors }) {
  return {
    /**
     * @param {{ version: string, config: import('../types.js').Config, caseCount: number }} info
     */
    header({ version, config, caseCount }) {
      out.write(`${colors.bold(`sqlcase ${version}`)}\n`);
      out.write(
        colors.dim(
          `  SQL Server: ${config.connection.server}:${config.connection.port} / ${config.connection.database}\n` +
            `  cases:      ${config.paths.cases} (${caseCount} 件)\n\n`,
        ),
      );
    },

    /**
     * @param {CaseRunResult} result
     */
    result(result) {
      const { spec } = result;
      const id = spec.id.padEnd(40);

      if (result.status === 'skipped') {
        out.write(`  ${colors.yellow('-')} ${id} ${colors.dim('skipped')}\n`);
        return;
      }

      if (result.status === 'passed') {
        const rows = result.actualRows ? `${result.actualRows.length} rows` : '';
        const updated = result.updated ? colors.yellow(' (updated)') : '';
        out.write(
          `  ${colors.green('✓')} ${id} ${rows.padEnd(8)} ${colors.dim(formatDuration(result.durationMs))}${updated}\n`,
        );
        return;
      }

      out.write(
        `  ${colors.red('✗')} ${id} ${colors.dim(formatDuration(result.durationMs))} ${colors.dim(
          `(${spec.name})`,
        )}\n`,
      );

      if (result.error) {
        const lines = describeSqlError(result.error);
        out.write(`${indent(lines, 6)}\n`);
        return;
      }

      const shown = result.failures.slice(0, MAX_FAILURES);
      for (const failure of shown) {
        out.write(`${indent(formatFailure(failure), 6)}\n`);
      }
      if (result.failures.length > shown.length) {
        out.write(`${indent(colors.dim(`... 他 ${result.failures.length - shown.length} 件`), 6)}\n`);
      }
      if (result.actualRows) {
        out.write(`${indent(colors.dim(`実際の行数: ${result.actualRows.length}`), 6)}\n`);
      }
    },

    /**
     * @param {Summary} summary
     * @param {{ caseCount: number, bailed?: boolean }} extra
     */
    summary(summary, extra) {
      const parts = [];
      parts.push(colors.green(`${summary.passed} passed`));
      if (summary.failed > 0) parts.push(colors.red(`${summary.failed} failed`));
      if (summary.skipped > 0) parts.push(colors.yellow(`${summary.skipped} skipped`));
      if (summary.updated > 0) parts.push(colors.yellow(`${summary.updated} updated`));

      out.write('\n');
      out.write(`  ${parts.join(', ')} / ${summary.total} cases`);
      out.write(colors.dim(` (${formatDuration(summary.durationMs)})\n`));

      if (extra.bailed && summary.total < extra.caseCount) {
        out.write(colors.dim(`  --bail のため残り ${extra.caseCount - summary.total} 件は実行していません\n`));
      }
    },
  };
}

/**
 * @param {Failure} failure
 */
function formatFailure(failure) {
  const key = failure.key ? ` [${formatRow(failure.key)}]` : '';
  const row = failure.row ? formatRow(failure.row) : '';

  switch (failure.type) {
    case 'columnSet':
      return `列の集合が違います\n  期待: ${(failure.expected ?? []).join(', ')}\n  実際: ${(failure.actual ?? []).join(', ')}`;
    case 'rowCount':
      return `件数が違います: 期待 ${String(failure.expected)} / 実際 ${String(failure.actual)}`;
    case 'missingColumns':
      return `結果に存在しない列があります: ${(failure.columns ?? []).join(', ')}`;
    case 'extraColumns':
      return `期待値にない列があります: ${(failure.columns ?? []).join(', ')}`;
    case 'invalidExpected':
      return `期待値の型が不正です${failure.column ? ` (列 ${failure.column})` : ''}: ${failure.message ?? ''}${
        failure.expected !== undefined ? ` << ${formatInline(failure.expected)}` : ''
      }`;
    case 'missingRow':
      return `不足している行${key}: ${row}`;
    case 'unexpectedRow':
      return `余分な行${key}: ${row}`;
    case 'cellDiff':
      return `セル差分${key}${failure.rowIndex !== undefined ? ` [行 ${failure.rowIndex + 1}]` : ''} 列 ${failure.column}: 期待 ${formatInline(
        failure.expected,
      )} / 実際 ${formatInline(failure.actual)}`;
    case 'contains':
      return `contains に一致する行がありません: ${row}`;
    case 'notContains':
      return `notContains に一致する行があります: ${row}`;
    default:
      return `比較エラー (${failure.type}): ${failure.message ?? JSON.stringify(failure)}`;
  }
}

/**
 * @param {unknown} value
 */
function formatInline(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null || value === undefined) return 'null';
  return String(value);
}
