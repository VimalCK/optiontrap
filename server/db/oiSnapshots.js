import { firstRow, getTodayMidnight, query, rows, withNamedAdvisoryLock } from './pool.js';

const OI_SNAPSHOT_MAPS = {
  prices: 'prices',
  close: 'close',
  volumes: 'volumes',
  bids: 'bids',
  asks: 'asks',
  tradeTimes: 'trade_times',
  contracts: 'contracts',
};
const OI_SNAPSHOT_MAP_COLUMNS = Object.values(OI_SNAPSHOT_MAPS);

const parseJsonMap = (value) => (typeof value === 'string' ? JSON.parse(value) : value);

const MINUTE_MS = 60 * 1000;

/** Merges a capture into its minute's row: one shared row per minute for all users' symbols. */
export async function saveOiSnapshot(snapshot) {
  const rounded = Math.floor(snapshot.timestamp / MINUTE_MS) * MINUTE_MS;
  const newData = parseJsonMap(snapshot.data);
  const newMaps = Object.keys(OI_SNAPSHOT_MAPS).map((field) => (snapshot[field] ? parseJsonMap(snapshot[field]) : null));
  const newSpot = snapshot.spot || null;

  // Serialize the read-modify-write per row (cross-process) so concurrent
  // watchers on the same/different scrips can't lose each other's tokens.
  await withNamedAdvisoryLock(`oi-snapshot:${rounded}`, async () => {
    const existing = await firstRow(
      `SELECT id, data, spot, ${OI_SNAPSHOT_MAP_COLUMNS.join(', ')} FROM oi_snapshots WHERE timestamp = $1`,
      [rounded],
    );

    if (existing) {
      const data = { ...JSON.parse(existing.data), ...newData };
      const maps = OI_SNAPSHOT_MAP_COLUMNS.map((column, i) => {
        const merged = { ...(existing[column] ? JSON.parse(existing[column]) : {}), ...(newMaps[i] ?? {}) };
        return Object.keys(merged).length > 0 ? JSON.stringify(merged) : null;
      });
      const sets = OI_SNAPSHOT_MAP_COLUMNS.map((column, i) => `${column} = $${i + 3}`).join(', ');
      await query(
        `UPDATE oi_snapshots SET data = $1, spot = $2, ${sets} WHERE id = $${OI_SNAPSHOT_MAP_COLUMNS.length + 3}`,
        [JSON.stringify(data), newSpot || existing.spot || null, ...maps, existing.id],
      );
    } else {
      const columns = ['data', 'spot', ...OI_SNAPSHOT_MAP_COLUMNS];
      const placeholders = columns.map((_, i) => `$${i + 3}`).join(', ');
      await query(
        `INSERT INTO oi_snapshots (timestamp, time_label, ${columns.join(', ')})
         VALUES ($1, $2, ${placeholders})
         ON CONFLICT (timestamp) DO UPDATE SET ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`,
        [rounded, snapshot.timeLabel, JSON.stringify(newData), newSpot, ...newMaps.map((map) => (map ? JSON.stringify(map) : null))],
      );
    }
  });
}

/**
 * Rows on a 10-minute mark, which the Strategy card and the setups strategy read, as when snapshots were taken every
 * 10 minutes. The partial index oi_snapshots_ten_minute_idx serves these reads; its predicate must stay the same text.
 */
const ON_TEN_MINUTE_MARK = 'timestamp % 600000 = 0';

export async function getTodayOiSnapshots() {
  const maxRow = await firstRow('SELECT MAX(timestamp) AS max_ts FROM oi_snapshots');
  if (!maxRow || maxRow.max_ts === null) return [];

  // The newest snapshot's IST day, independent of the server's own time zone.
  const midnightMs = getTodayMidnight(Number(maxRow.max_ts));

  const result = await rows(
    `SELECT timestamp, time_label, data, prices, close, spot, volumes FROM oi_snapshots WHERE timestamp >= $1 AND ${ON_TEN_MINUTE_MARK} ORDER BY timestamp`,
    [midnightMs],
  );

  return result.map((obj) => ({
    timestamp: Number(obj.timestamp),
    timeLabel: obj.time_label,
    data: JSON.parse(obj.data),
    prices: obj.prices ? JSON.parse(obj.prices) : undefined,
    close: obj.close ? JSON.parse(obj.close) : undefined,
    spot: obj.spot || undefined,
    volumes: obj.volumes ? JSON.parse(obj.volumes) : undefined,
  }));
}

export async function getLatestOiSnapshotTimestamp() {
  const row = await firstRow(
    `SELECT MAX(timestamp) AS ts FROM oi_snapshots WHERE timestamp >= $1 AND ${ON_TEN_MINUTE_MARK}`,
    [getTodayMidnight()],
  );
  return row && row.ts !== null ? Number(row.ts) : null;
}

/** Served by the unique index on timestamp (one entry read). */
export async function getNewestOiSnapshotTimestamp() {
  const row = await firstRow('SELECT MAX(timestamp) AS ts FROM oi_snapshots');
  return row && row.ts !== null ? Number(row.ts) : null;
}

export async function getTodayOiSnapshotTokens() {
  const result = await rows(
    'SELECT DISTINCT jsonb_object_keys(data::jsonb) AS token FROM oi_snapshots WHERE timestamp >= $1',
    [getTodayMidnight()],
  );
  return result.map((r) => r.token);
}

/**
 * The tokens in each row from `from` to `to` (epoch ms, inclusive), by row time, for the job's catch-up. Served by
 * the unique index on timestamp.
 * @returns {Promise<Map<number, Set<string>>>}
 */
export async function getOiSnapshotTokensBetween(from, to) {
  const result = await rows(
    'SELECT timestamp, jsonb_object_keys(data::jsonb) AS token FROM oi_snapshots WHERE timestamp BETWEEN $1 AND $2',
    [from, to],
  );
  const byRow = new Map();
  for (const row of result) {
    const time = Number(row.timestamp);
    if (!byRow.has(time)) byRow.set(time, new Set());
    byRow.get(time).add(row.token);
  }
  return byRow;
}

/**
 * One option's OI through today, a point every `stepMinutes` (the OI chart tooltip's pattern line): read from the rows on
 * each step, by the unique index on timestamp over today's range.
 * @param {string} token
 * @param {number} stepMinutes
 * @returns {Promise<{ timestamp: number, timeLabel: string, oi: number }[]>}
 */
export async function getTodayOiSeries(token, stepMinutes) {
  const result = await rows(
    `SELECT timestamp, time_label, (data::jsonb ->> $2)::numeric AS oi FROM oi_snapshots
     WHERE timestamp >= $1 AND timestamp % $3 = 0 AND data::jsonb ? $2 ORDER BY timestamp`,
    [getTodayMidnight(), token, stepMinutes * MINUTE_MS],
  );
  return result.map((row) => ({ timestamp: Number(row.timestamp), timeLabel: row.time_label, oi: Number(row.oi) }));
}

/**
 * Some options' last price and OI in each minute row from `fromMs` on, oldest first (the level trades' option turns):
 * read by the unique index on timestamp over that range.
 * @param {string[]} tokens
 * @param {number} fromMs
 * @returns {Promise<{ timestamp: number, token: string, price: number, oi: number }[]>}
 */
export async function getOptionPointsSince(tokens, fromMs) {
  const result = await rows(
    `SELECT s.timestamp, t.token, (s.prices::jsonb ->> t.token)::numeric AS price, (s.data::jsonb ->> t.token)::numeric AS oi
     FROM oi_snapshots s CROSS JOIN unnest($2::text[]) AS t(token)
     WHERE s.timestamp >= $1 AND s.data::jsonb ? t.token AND s.prices::jsonb ? t.token
     ORDER BY s.timestamp`,
    [fromMs, tokens],
  );
  return result.map((row) => ({ timestamp: Number(row.timestamp), token: row.token, price: Number(row.price), oi: Number(row.oi) }));
}

/**
 * One minute's snapshot (its OI and prices by token), or null when there is none: what the OI chart's arrows and
 * signal strip compare live data with. Served by the unique index on timestamp.
 * @param {number} timestamp  the minute's start (epoch ms)
 */
export async function getOiSnapshotAt(timestamp) {
  const row = await firstRow('SELECT timestamp, time_label, data, prices FROM oi_snapshots WHERE timestamp = $1', [timestamp]);
  if (!row) return null;
  return { timestamp: Number(row.timestamp), timeLabel: row.time_label, data: JSON.parse(row.data), prices: row.prices ? JSON.parse(row.prices) : undefined };
}
