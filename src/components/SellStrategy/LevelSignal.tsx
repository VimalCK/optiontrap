import React, { useCallback } from 'react';
import type { OptionChainRow } from '@/services/optionChain';
import { formatAmount } from '@/utils/formatAmount';
import { istTimeLabel } from '@/utils/marketStatus';
import { MessageTone, type ToastColorId } from '@/utils/uiEnums';
import Message from '@/components/Message/Message';
import { placeSignalTrade } from './placeSignalTrade';
import { Horizon, OptionType, Side, TradingMode, type TradingModeId } from '../../../shared/tradeEnums.js';
import { levelSourceLabel, setupPatternLabel } from '../../../shared/analysisEnums.js';
import type { Level, LevelTradeSignal, LevelTradeState } from '../../../shared/optionAnalysis/levelTrades.js';

interface LevelSignalProps {
  state: LevelTradeState | null;
  error: string | null;
  /** The shown expiry's whole chain: the buy button needs the signal's option from it. */
  chain: OptionChainRow[];
  expiry: string;
  livePrices: Map<number, number>;
  orderMode: TradingModeId;
  onToast: (text: string, color: ToastColorId) => void;
}

const points = (value: number): string => value.toFixed(1);

/** The levels from the highest down, each with how far it is from the price: "25,935.4 Yesterday's close (+14.4)". */
export function levelLines(levels: Level[], price: number | null): string[] {
  return [...levels].sort((a, b) => b.price - a.price).map((level) => {
    const away = price === null ? '' : ` (${level.price >= price ? '+' : ''}${points(level.price - price)})`;
    return `${points(level.price)} ${levelSourceLabel(level.source)}${away}`;
  });
}

/** What the section says when there is no signal: why it can't read yet, or that it is watching. */
export function levelStatusText(state: LevelTradeState | null): string {
  if (!state) return 'Level trades · loading the levels';
  if (state.waiting) return `Level trades · ${state.waiting}`;
  const at = state.time === null ? '' : ` at ${istTimeLabel(new Date(state.time))}`;
  return `Level trades · watching ${state.levels.length} levels · no signal${at}`;
}

/** The signal's option in the shown chain, or undefined when another expiry is shown. */
const signalOption = (signal: LevelTradeSignal, chain: OptionChainRow[]) => {
  const row = chain.find((r) => r.strike === signal.strike);
  const option = signal.optionType === OptionType.CE ? row?.ce : row?.pe;
  return option?.instrumentToken === signal.instrumentToken ? option : undefined;
};

/** The Strategy card's level trades: the signal (bounce or break) with its reasons and a paper buy, and the levels watched. */
const LevelSignal: React.FC<LevelSignalProps> = ({ state, error, chain, expiry, livePrices, orderMode, onToast }) => {
  const signal = state?.signal ?? null;
  const option = signal ? signalOption(signal, chain) : undefined;

  const buy = useCallback(async () => {
    if (!signal || !option) return;
    await placeSignalTrade({
      tradingsymbol: option.tradingsymbol,
      instrumentToken: option.instrumentToken,
      strike: signal.strike,
      optionType: signal.optionType,
      side: Side.BUY,
      quantity: option.lotSize,
      expiry,
      horizon: Horizon.Intraday,
      note: `${setupPatternLabel(signal.setup)} · ${signal.reasons[0]}`,
    }, `${Side.BUY} ${signal.strike}${signal.optionType}`, onToast);
  }, [signal, option, expiry, onToast]);

  const lastPrice = signal ? livePrices.get(signal.instrumentToken) : undefined;
  return (
    <div className="sell-strategy__list">
      {error && <Message tone={MessageTone.Error}>{error}</Message>}
      {signal ? (
        <div className="sell-strategy__row sell-strategy__row--featured">
          <div className="sell-strategy__featured">
            <span className="sell-strategy__featured-label">{setupPatternLabel(signal.setup)} · {istTimeLabel(new Date(signal.time))}</span>
            <div className="sell-strategy__featured-head">
              <span className="sell-strategy__badge sell-strategy__badge--sellce">Buy {signal.optionType}</span>
              <span className="sell-strategy__strike">{signal.strike}</span>
              {orderMode === TradingMode.Paper && (
                <button
                  type="button"
                  className="sell-strategy__sell-btn sell-strategy__sell-btn--ce"
                  onClick={buy}
                  disabled={!option}
                  title={option ? undefined : 'Show the nearest expiry to trade it'}
                >
                  {Side.BUY}
                </button>
              )}
            </div>
            <div className="sell-strategy__facts">
              <span className="sell-strategy__fact">LTP {lastPrice !== undefined ? `₹${formatAmount(lastPrice)}` : '-'}</span>
              {signal.reasons.map((reason) => <span key={reason} className="sell-strategy__fact">{reason}</span>)}
            </div>
          </div>
        </div>
      ) : (
        <div className="sell-strategy__empty">{levelStatusText(state)}</div>
      )}
      {state && state.levels.length > 0 && (
        <div className="sell-strategy__note">Levels · {levelLines(state.levels, state.price).join(' · ')}</div>
      )}
    </div>
  );
};

export default LevelSignal;
