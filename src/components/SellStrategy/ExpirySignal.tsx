import React, { useCallback } from 'react';
import type { OptionChainRow } from '@/services/optionChain';
import { tradeErrorMessage } from '@/services/positions';
import { placeMarketTrade, placedOrderMessage, placedOrderRefused } from '@/services/orders';
import { formatCalendarDate } from '@/utils/marketStatus';
import { ToastColor, type ToastColorId } from '@/utils/uiEnums';
import { Horizon, OptionType, Side, TradingMode, type TradingModeId } from '../../../shared/tradeEnums.js';
import { STOP_MULTIPLE, type ExpiryCallSell } from '../../../shared/optionAnalysis/expiryCallSell.js';

/** The backtest behind the signal, shown under it. */
export const BACKTEST_NOTE = 'Backtest 2019–2026 on 1,061 NSE index expiries, sold at the open: 78% of trades in profit after charges.';

interface ExpirySignalProps {
  signal: ExpiryCallSell | null;
  expiryDay: boolean;
  expiry: string;
  chain: OptionChainRow[];
  livePrices: Map<number, number>;
  orderMode: TradingModeId;
  onToast: (text: string, color: ToastColorId) => void;
}

const rupees = (value: number): string => `₹${value.toFixed(2)}`;

/** Why there is no signal: not the expiry day, or today's first snapshot hasn't priced the calls yet. */
export function noSignalText(expiryDay: boolean, expiry: string): string {
  if (!expiryDay) return `No trade today · this signal trades only on expiry day (${formatCalendarDate(expiry, { day: 'numeric', month: 'short' })}).`;
  return "Expiry day · waiting for today's first OI snapshot to pick the call.";
}

/** Where the trade stands at the last price: still open (held to the close) or stopped out. */
export function signalStatus(signal: ExpiryCallSell, lastPrice: number | undefined): string {
  if (lastPrice === undefined) return 'Hold to the close';
  return lastPrice >= signal.stop ? 'Stop reached · exit' : 'Hold to the close';
}

/** The day's expiry call sell: the call, its entry and stop, the last price, and a paper sell with the stop set. */
const ExpirySignal: React.FC<ExpirySignalProps> = ({ signal, expiryDay, expiry, chain, livePrices, orderMode, onToast }) => {
  const sell = useCallback(async () => {
    if (!signal) return;
    const instrument = chain.find((row) => row.strike === signal.strike)?.ce;
    if (!instrument) return;
    try {
      const placed = await placeMarketTrade({
        tradingsymbol: instrument.tradingsymbol,
        instrumentToken: instrument.instrumentToken,
        strike: signal.strike,
        optionType: OptionType.CE,
        side: Side.SELL,
        quantity: instrument.lotSize,
        expiry,
        horizon: Horizon.Intraday,
        note: `Expiry call sell · entry ${rupees(signal.entry)} at ${signal.entryTimeLabel}`,
        stopLossPrice: Number(signal.stop.toFixed(2)),
      });
      onToast(placedOrderMessage(placed, `${Side.SELL} ${signal.strike}CE`), placedOrderRefused(placed) ? ToastColor.Red : ToastColor.Green);
    } catch (err) {
      onToast(tradeErrorMessage(err), ToastColor.Red);
    }
  }, [signal, chain, expiry, onToast]);

  if (!signal) return <div className="sell-strategy__empty">{noSignalText(expiryDay, expiry)}</div>;

  const lastPrice = livePrices.get(signal.instrumentToken);
  return (
    <div className="sell-strategy__list">
      <div className="sell-strategy__row sell-strategy__row--featured">
        <div className="sell-strategy__featured">
          <span className="sell-strategy__featured-label">Expiry call sell</span>
          <div className="sell-strategy__featured-head">
            <span className="sell-strategy__badge sell-strategy__badge--sellce">Sell CE</span>
            <span className="sell-strategy__strike">{signal.strike}</span>
            {orderMode === TradingMode.Paper && (
              <button type="button" className="sell-strategy__sell-btn sell-strategy__sell-btn--ce" onClick={sell}>{Side.SELL}</button>
            )}
          </div>
          <div className="sell-strategy__facts">
            <span className="sell-strategy__premium" title="The call's price at today's first OI snapshot">Entry {rupees(signal.entry)} · {signal.entryTimeLabel}</span>
            <span className="sell-strategy__fact" title={`Exit if the price reaches ${STOP_MULTIPLE}× the entry`}>Stop {rupees(signal.stop)}</span>
            <span className="sell-strategy__fact">LTP {lastPrice !== undefined ? rupees(lastPrice) : '-'}</span>
            <span className="sell-strategy__fact">{signalStatus(signal, lastPrice)}</span>
          </div>
          <div className="sell-strategy__note">{BACKTEST_NOTE}</div>
        </div>
      </div>
    </div>
  );
};

export default ExpirySignal;
