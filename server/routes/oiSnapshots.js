import { asyncRouter, withFailureMessage } from '../asyncRoutes.js';
import { subscriber } from '../authMiddleware.js';
import { getLatestOiSnapshotTimestamp, getOiSnapshotAt, getTodayOiSeries, getTodayOiSnapshots } from '../db.js';
import { watchOiSnapshotSymbol } from '../oiSnapshotJob.js';
import { sendError, sendOk } from '../replies.js';
import { OI_STEP_MINUTES } from '../../shared/optionAnalysis/velocityPattern.js';

export const oiSnapshotRoutes = asyncRouter();

oiSnapshotRoutes.get('/api/oi-snapshots', subscriber, withFailureMessage('Failed to load OI snapshots', async (_req, res) => {
  sendOk(res, await getTodayOiSnapshots());
}));

oiSnapshotRoutes.get('/api/oi-snapshots/latest', subscriber, withFailureMessage('Failed to load the latest OI snapshot time', async (_req, res) => {
  sendOk(res, { timestamp: await getLatestOiSnapshotTimestamp() });
}));

// One minute's snapshot by its start time (epoch ms): what the OI chart's arrows and signal strip compare live data with.
oiSnapshotRoutes.get('/api/oi-snapshots/:timestamp', subscriber, withFailureMessage('Failed to load the OI snapshot', async (req, res) => {
  const timestamp = Number(req.params.timestamp);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return sendError(res, 400, 'A snapshot time in epoch milliseconds is required');
  const snapshot = await getOiSnapshotAt(timestamp);
  if (!snapshot) return sendError(res, 404, 'No OI snapshot for that minute');
  sendOk(res, snapshot);
}));

// One option's OI through today, a point every OI_STEP_MINUTES: the OI chart tooltip's pattern line.
oiSnapshotRoutes.get('/api/oi-series/:instrumentToken', subscriber, withFailureMessage("Failed to load the option's OI", async (req, res) => {
  const token = Number(req.params.instrumentToken);
  if (!Number.isSafeInteger(token) || token <= 0) return sendError(res, 400, 'A valid instrument token is required');
  sendOk(res, await getTodayOiSeries(String(token), OI_STEP_MINUTES));
}));

// Snapshot a symbol's option chain for the rest of today (the always-snapshot
// symbols always are). The analyzer calls this when a symbol is opened; the first
// snapshot is taken before responding so the chart has data straight away.
oiSnapshotRoutes.post('/api/oi-snapshots/watched-symbols', subscriber, withFailureMessage('Failed to start snapshots for this symbol', async (req, res) => {
  const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
  if (!/^[A-Z0-9&_-]{1,30}$/.test(symbol)) {
    return sendError(res, 400, 'A valid symbol is required');
  }
  sendOk(res, await watchOiSnapshotSymbol(symbol));
}));
