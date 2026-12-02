/**
 * Health checks in the shape of the IETF "Health Check Response Format for HTTP APIs": { status, output, time }.
 * Each check is a pure function of a status() snapshot. The engine's check folds its plug-ins' own health and knows
 * no plug-in by name, the same rule the host follows.
 */
import { HealthStatus, JobRunStatus, PluginState } from '../shared/appEnums.js';

/**
 * @typedef {{ status: import('../shared/appEnums.js').HealthStatusId, output: string, time: string | null }} HealthCheck
 * @typedef {HealthCheck & { name: string }} NamedHealthCheck  one job's own check, a child row under Scheduled Jobs
 * @typedef {ReturnType<ReturnType<typeof import('./pluginHost/host.js').createPluginHost>['status']>} EngineStatus
 */

/** An epoch-ms time as a check's ISO time; null stays null. */
export const healthTime = (/** @type {number | null} */ ms) => (ms === null ? null : new Date(ms).toISOString());

/** "1 user", "2 users": a count with its noun, for a check's output. */
export const countLabel = (/** @type {number} */ n, /** @type {string} */ noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** What the engine says when every plug-in passes but none reports its own health. */
const ALL_RUNNING = 'All plug-ins running';

/**
 * The trade engine, the one check Admin Services shows for trading, folded
 * from its plug-ins: warns while it stands by (another server holds it),
 * fails when a plug-in couldn't start, then reports the first plug-in health
 * that fails, a plug-in handler that failed, or the first health that warns.
 * When all pass it joins the plug-ins' own outputs, in the engine's order,
 * timed at the first one that has a time.
 * @param {EngineStatus} engine
 * @returns {HealthCheck}
 */
export function tradeEngineHealth({ running, plugins }) {
  if (!running) return { status: HealthStatus.Warn, output: 'Standing by · not holding the engine lock', time: null };
  const notStarted = plugins.find((plugin) => plugin.state === PluginState.Failed);
  if (notStarted) return { status: HealthStatus.Fail, output: `${notStarted.id} could not start · ${notStarted.error}`, time: null };
  const checks = plugins.flatMap((plugin) => (plugin.health ? [plugin.health] : []));
  const failing = checks.find((check) => check.status === HealthStatus.Fail);
  if (failing) return failing;
  const erred = plugins.find((plugin) => plugin.error !== null);
  if (erred) return { status: HealthStatus.Warn, output: `${erred.id} failed · ${erred.error}`, time: null };
  const warning = checks.find((check) => check.status === HealthStatus.Warn);
  if (warning) return warning;
  const output = checks.map((check) => check.output).join(' · ') || ALL_RUNNING;
  return { status: HealthStatus.Pass, output, time: checks.find((check) => check.time !== null)?.time ?? null };
}

const dayLabel = (/** @type {string} */ date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });

/**
 * A job's run (scheduled_job_runs) as its check: done or running passes, failed fails with its error, and one that
 * hasn't run warns. `date` is null when the job has never run.
 * @param {string} name
 * @param {{ date: string | null, status: string | null, error?: string | null }} run
 * @returns {NamedHealthCheck}
 */
export function jobRunCheck(name, { date, status, error = null }) {
  if (status === null || date === null) {
    return { name, status: HealthStatus.Warn, output: date ? `Not run for ${dayLabel(date)}` : 'Not run yet', time: null };
  }
  const day = dayLabel(date);
  if (status === JobRunStatus.Failed) return { name, status: HealthStatus.Fail, output: `Failed for ${day} · ${error ?? 'no error saved'}`, time: null };
  if (status === JobRunStatus.Running) return { name, status: HealthStatus.Pass, output: `Running for ${day}`, time: null };
  return { name, status: HealthStatus.Pass, output: `Done for ${day}`, time: null };
}

/**
 * The scheduled jobs, one child per job's own check: fails when any job fails, warns while the host stands by or a
 * job warns, passes when every job does.
 * @param {{ running: boolean, checks: NamedHealthCheck[] }} report  the jobs host's reports()
 * @returns {HealthCheck & { children: NamedHealthCheck[] }}
 */
export function scheduledJobsHealth({ running, checks }) {
  const row = (/** @type {import('../shared/appEnums.js').HealthStatusId} */ status, /** @type {string} */ output) => ({ status, output, time: null, children: checks });
  const of = (/** @type {number} */ n) => `${n} of ${checks.length}`;
  const failing = checks.filter((check) => check.status === HealthStatus.Fail).length;
  if (failing > 0) return row(HealthStatus.Fail, `${of(failing)} failing`);
  if (!running) return row(HealthStatus.Warn, 'Standing by · not holding the jobs lock');
  const warning = checks.filter((check) => check.status === HealthStatus.Warn).length;
  if (warning > 0) return row(HealthStatus.Warn, `${of(warning)} need a look`);
  return row(HealthStatus.Pass, `All ${countLabel(checks.length, 'job')} OK`);
}

/** A check whose status couldn't be read (e.g. the database is down). */
export function unreadableHealth(/** @type {string} */ what, /** @type {unknown} */ err) {
  const reason = err instanceof Error ? err.message : String(err);
  return /** @type {HealthCheck} */ ({ status: HealthStatus.Fail, output: `Couldn't read the ${what} · ${reason}`, time: null });
}
