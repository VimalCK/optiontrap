-- An automated trade's instrument type (CE / PE / FUT / EQ), so the Algo Trading
-- page (GET /api/automation/trades) can show the coloured type tag without
-- reading it from the symbol. The signals service saves it with each new trade.
ALTER TABLE algo_trades ADD COLUMN IF NOT EXISTS instrument_type TEXT;

-- Existing trades: from their position, else their entry order, else the
-- instrument list, else from the kind (an option's Kite symbol ends in CE / PE).
UPDATE algo_trades t
SET instrument_type = COALESCE(
  (SELECT p.instrument_type FROM positions p WHERE p.id = t.position_id),
  (SELECT o.instrument_type FROM orders o WHERE o.algo_trade_id = t.id LIMIT 1),
  (SELECT i.instrument_type FROM instruments i WHERE i.instrument_token = t.instrument_token),
  CASE
    WHEN t.kind = 'Stock' THEN 'EQ'
    WHEN t.kind IN ('StockFuture', 'IndexFuture') THEN 'FUT'
    WHEN right(t.tradingsymbol, 2) IN ('CE', 'PE') THEN right(t.tradingsymbol, 2)
  END
)
WHERE t.instrument_type IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'algo_trades_instrument_type_check') THEN
    ALTER TABLE algo_trades ADD CONSTRAINT algo_trades_instrument_type_check
      CHECK (instrument_type IN ('CE', 'PE', 'FUT', 'EQ'));
  END IF;
  -- A trade whose type couldn't be found stays null rather than failing the migration.
  IF NOT EXISTS (SELECT 1 FROM algo_trades WHERE instrument_type IS NULL) THEN
    ALTER TABLE algo_trades ALTER COLUMN instrument_type SET NOT NULL;
  END IF;
END $$;

-- Replay: a session's trade_count and net now grow as each trade is saved
-- (addReplayTrade), so the Results tab's session list (GET /api/replay-sessions)
-- shows them for a session left before the close too. Sessions left early
-- before this kept 0: fill them from their trades (replay_trades_session_idx).
UPDATE replay_sessions s
SET trade_count = t.trade_count, net = t.net
FROM (SELECT session_id, COUNT(*)::int AS trade_count, SUM(net) AS net FROM replay_trades GROUP BY session_id) t
WHERE t.session_id = s.id AND s.finished_at IS NULL;
