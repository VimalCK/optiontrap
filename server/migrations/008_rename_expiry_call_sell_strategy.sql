-- The Option Analyzer setups strategy trades only the expiry call sell, and is renamed Expiry call sell: its stored id
-- 'option-analyzer-setups' becomes 'expiry-call-sell' everywhere a strategy id is kept, so its users' settings, trades,
-- positions, orders and trade timelines carry on under the new id. A one-off rename; each statement touches only the
-- rows that still hold the old id, so running it again changes nothing.

-- Each user's settings for it (config -> 'strategies' is keyed by strategy id): GET/PUT /api/automation, the signals
-- service's getStoredAutomatedUsers.
UPDATE algo_configuration
SET config = jsonb_set(config, '{strategies}',
      ((config -> 'strategies') - 'option-analyzer-setups')
      || jsonb_build_object('expiry-call-sell', (config -> 'strategies') -> 'option-analyzer-setups')),
    updated_at = now()
WHERE (config -> 'strategies') ? 'option-analyzer-setups';

-- Its automated trades (the Algo Trading page, Win/Loss Patterns by strategy, the entry rules' recent exits).
UPDATE algo_trades SET strategy_id = 'expiry-call-sell' WHERE strategy_id = 'option-analyzer-setups';

-- Its positions and orders (each strategy's own leg; the trade monitor and the entry rules read them by strategy).
UPDATE positions SET strategy_id = 'expiry-call-sell' WHERE strategy_id = 'option-analyzer-setups';
UPDATE orders SET strategy_id = 'expiry-call-sell' WHERE strategy_id = 'option-analyzer-setups';

-- The Selected step of its trades' timelines names the strategy that picked them.
UPDATE algo_trade_events
SET detail = jsonb_set(detail, '{strategyId}', '"expiry-call-sell"')
WHERE detail ->> 'strategyId' = 'option-analyzer-setups';
