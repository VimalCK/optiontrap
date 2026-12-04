-- OI snapshots are now taken every minute (server/oiSnapshotJob.js); the rows on a 10-minute mark stay the series the
-- Strategy card and the setups strategy read (db/oiSnapshots.js: today's snapshots, the latest one). This index serves
-- those reads without scanning the minute rows; its predicate matches theirs exactly.
CREATE INDEX IF NOT EXISTS oi_snapshots_ten_minute_idx ON oi_snapshots ("timestamp") WHERE "timestamp" % 600000 = 0;
