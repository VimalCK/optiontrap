-- 1-minute candles of the always-snapshot underlyings, for studies and backtests only: the index (SPOT, no strike,
-- expiry or OI) and its options of the two nearest expiries, 20 listed strikes beyond the day's range, with OI. Saved
-- daily by server/fnoMinuteCandlesJob.js and never purged: Kite drops a contract's history when it expires, so this is
-- the only lasting record. contract_type: SnapshotContractType. The key serves the job's upsert and a contract's
-- minutes in order.
CREATE TABLE IF NOT EXISTS fno_minute_candles (
  instrument_token BIGINT NOT NULL,
  candle_time      TIMESTAMPTZ NOT NULL,
  scrip            TEXT NOT NULL,
  contract_type    TEXT NOT NULL CHECK (contract_type IN ('CE', 'PE', 'SPOT')),
  strike           DOUBLE PRECISION,
  expiry           TEXT,
  open             DOUBLE PRECISION NOT NULL,
  high             DOUBLE PRECISION NOT NULL,
  low              DOUBLE PRECISION NOT NULL,
  close            DOUBLE PRECISION NOT NULL,
  volume           BIGINT NOT NULL,
  oi               BIGINT,
  PRIMARY KEY (instrument_token, candle_time)
);

-- Studies read an underlying's minutes over a date range.
CREATE INDEX IF NOT EXISTS fno_minute_candles_scrip_time_idx ON fno_minute_candles (scrip, candle_time);

-- Which days the job has handled per underlying (status: FnoMinuteDayStatus), so each run fetches only the missing
-- ones; the key serves its per-underlying read.
CREATE TABLE IF NOT EXISTS fno_minute_days (
  scrip       TEXT NOT NULL,
  trade_date  TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('Fetched', 'NoSession', 'Expired')),
  contracts   INTEGER NOT NULL DEFAULT 0,
  candles     INTEGER NOT NULL DEFAULT 0,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scrip, trade_date)
);
