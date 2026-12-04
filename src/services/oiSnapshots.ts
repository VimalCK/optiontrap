/**
 * Intraday OI Snapshots Service
 * The server takes the snapshots (every minute in market hours, shared across
 * all users); the browser only reads them.
 */
import { ApiError, apiClient } from './apiClient';

import type { OiSnapshot } from '../../shared/optionAnalysis/velocityPattern.js';

/** The snapshot type and the OI velocity pattern live in shared/, used by the trade engine too. */
export * from '../../shared/optionAnalysis/velocityPattern.js';

export interface OiVelocity {
  token: number;
  currentOi: number;
  prevOi: number;
  change: number;
  changePct: number;
  intervalMinutes: number;
  isHigh: boolean;
}

/**
 * Ask the server to snapshot `symbol` for the rest of today; the
 * always-snapshot symbols always are. Resolves once the first snapshot (if any) is stored.
 */
export async function watchSnapshotSymbol(symbol: string, signal?: AbortSignal): Promise<void> {
  try {
    await apiClient.post('/api/oi-snapshots/watched-symbols', { symbol }, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn(`[OI Snapshots] Could not start snapshots for ${symbol}:`, err);
  }
}

export async function getTodaySnapshots(signal?: AbortSignal): Promise<OiSnapshot[]> {
  try {
    const snapshots = await apiClient.get<OiSnapshot[]>('/api/oi-snapshots', { signal });
    return snapshots.sort((a, b) => a.timestamp - b.timestamp);
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  }
}

/** Timestamp of today's newest snapshot row, or null. Cheap to poll. */
export async function getLatestSnapshotTimestamp(signal?: AbortSignal): Promise<number | null> {
  const latest = await apiClient.get<{ timestamp: number | null }>('/api/oi-snapshots/latest', { signal });
  return latest?.timestamp ?? null;
}

/** One minute's snapshot by its start time (epoch ms), or null when the server has none for it. */
export async function getSnapshotAt(timestamp: number, signal?: AbortSignal): Promise<OiSnapshot | null> {
  try {
    return await apiClient.get<OiSnapshot>(`/api/oi-snapshots/${timestamp}`, { signal });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export interface OiPoint {
  timestamp: number;
  timeLabel: string;
  oi: number;
}

/** One option's OI through today, a point every OI_STEP_MINUTES. */
export async function getTodayOiSeries(instrumentToken: number, signal?: AbortSignal): Promise<OiPoint[]> {
  return apiClient.get<OiPoint[]>(`/api/oi-series/${instrumentToken}`, { signal });
}

/** An option's OI points as snapshots holding just its OI, the shape the OI pattern reads. */
export const seriesSnapshots = (instrumentToken: number, points: OiPoint[]): OiSnapshot[] =>
  points.map((point) => ({ timestamp: point.timestamp, timeLabel: point.timeLabel, data: { [instrumentToken]: point.oi } }));

/** An OI change of this many % in the window is a fast move: the chart shows its arrow. */
const FAST_OI_CHANGE_PCT = 5;

/** Each option's live OI against its OI in `baseline` (the snapshot OI_STEP_MINUTES back); none without one. */
export function calculateVelocity(
  currentOiData: Map<number, number>,
  baseline: OiSnapshot | null,
  now = Date.now(),
): Map<number, OiVelocity> {
  const velocityMap = new Map<number, OiVelocity>();
  if (!baseline) return velocityMap;

  const intervalMinutes = Math.round((now - baseline.timestamp) / 60000);
  currentOiData.forEach((currentOi, token) => {
    const prevOi = Number(baseline.data[String(token)] || 0);
    if (!prevOi) return;
    const change = currentOi - prevOi;
    const changePct = (change / prevOi) * 100;
    velocityMap.set(token, { token, currentOi, prevOi, change, changePct, intervalMinutes, isHigh: Math.abs(changePct) >= FAST_OI_CHANGE_PCT });
  });
  return velocityMap;
}

