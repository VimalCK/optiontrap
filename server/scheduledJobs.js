/**
 * Background data jobs on their own plug-in host, apart from the trade engine, so the jobs and the engine never wait
 * on each other. Each job says when it runs through ctx.market, so "08:30 IST" and "after the close" are decided in
 * one place (server/pluginHost/market.js). Adding a job means adding it to JOBS.
 */
import { createPluginHost } from './pluginHost/host.js';
import { signalOutcomesJob } from './signalOutcomesJob.js';
import { instrumentSyncJob } from './instrumentSyncJob.js';
import { oiSnapshotJob } from './oiSnapshotJob.js';
import { oiHistoryJob } from './oiHistoryJob.js';
import { fnoMinuteCandlesJob } from './fnoMinuteCandlesJob.js';
import { stockSetupJob } from './stockSetupJob.js';
import { nightlyJobsJob } from './nightlyJobs.js';
import { PluginKind } from '../shared/appEnums.js';

const JOBS_LOCK = 'scheduled-jobs';

const JOBS = [signalOutcomesJob, instrumentSyncJob, oiSnapshotJob, oiHistoryJob, fnoMinuteCandlesJob, stockSetupJob, nightlyJobsJob];

const jobLogger = (/** @type {string} */ name) => (/** @type {string} */ event, /** @type {Record<string, unknown>} */ details = {}) => {
  const detail = Object.entries(details).map(([key, value]) => `${key}=${value}`).join(' ');
  console.log(`[Jobs] ${name} · ${event}${detail ? ` · ${detail}` : ''}`);
};

export const scheduledJobs = createPluginHost({
  name: 'Jobs',
  lockName: JOBS_LOCK,
  groups: [{ kind: PluginKind.Job, plugins: JOBS }],
  logFor: jobLogger,
});
