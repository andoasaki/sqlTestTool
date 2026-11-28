/** @typedef {import('../types.js').CaseRunResult} CaseRunResult */
/** @typedef {import('../types.js').Summary} Summary */

/**
 * CI 向けの JSON レポート。
 * @param {{ results: CaseRunResult[], summary: Summary, version: string }} input
 */
export function toJsonReport({ results, summary, version }) {
  return {
    version,
    summary,
    cases: results.map((result) => ({
      id: result.spec.id,
      name: result.spec.name,
      status: result.status,
      durationMs: Math.round(result.durationMs),
      updated: result.updated,
      rowCount: result.actualRows ? result.actualRows.length : null,
      error: result.error
        ? {
            message: result.error instanceof Error ? result.error.message : String(result.error),
            number: /** @type {any} */ (result.error)?.number ?? null,
            sql:
              /** @type {any} */ (result.error)?.sqlcase ??
              null,
          }
        : null,
      failures: result.failures,
    })),
  };
}
