import React, { useMemo } from 'react';
import { OptionChainRow } from '@/services/optionChain';
import { OiSnapshot } from '@/services/oiSnapshots';
import { calculateMaxPain, calculatePCR } from '@/services/trapAnalysis';
import { calculateExpectedMove } from '@/services/edgeScore';
import TrapAnalyzer from '@/components/TrapAnalyzer/TrapAnalyzer';
import type { FlowReading } from '@/services/oiFlow';
import '@/styles/sellstrategy.css';
import { type TradingModeId } from '../../../shared/tradeEnums.js';
import { StrategyMode, type StrategyModeId } from '../../../shared/appEnums.js';
import { dayContext } from '../../../shared/optionAnalysis/dayBias.js';
import { expiryCallSell, isExpiryDay } from '../../../shared/optionAnalysis/expiryCallSell.js';
import type { ToastColorId } from '@/utils/uiEnums';
import StrategySummaryBar from './StrategySummaryBar';
import StrategyModeToggle from './StrategyModeToggle';
import ExpirySignal from './ExpirySignal';
import LevelSignal from './LevelSignal';
import { useLevelTrades } from './useLevelTrades';
import { useAbortSignal } from '@/hooks/useAbortSignal';

interface SellStrategyProps {
  chain: OptionChainRow[];
  /** The expiry's whole chain: the signal's call stays the same as the shown strikes move with spot. */
  expiryChain: OptionChainRow[];
  oiData: Map<number, number>;
  livePrices: Map<number, number>;
  prevDayOi: Map<number, number>;
  closePrices: Map<number, number>;
  snapshots: OiSnapshot[];
  spotPrice: number;
  daysToExpiry?: number;
  atmStrike?: number;
  orderMode: TradingModeId;
  expiry: string;
  onToast: (text: string, color: ToastColorId) => void;
  mode: StrategyModeId;
  onModeChange: (mode: StrategyModeId) => void;
  /** IV-based flow per option token, shown in the trap analyzer. */
  flowByToken?: Map<number, FlowReading>;
  /** The index whose level trades the card shows (the ones the Level trades strategy trades), or null. */
  levelIndex: string | null;
}

const SellStrategy: React.FC<SellStrategyProps> = ({
  chain,
  expiryChain,
  oiData,
  livePrices,
  prevDayOi,
  closePrices,
  snapshots,
  spotPrice,
  daysToExpiry,
  atmStrike,
  orderMode,
  expiry,
  onToast,
  mode,
  onModeChange,
  flowByToken,
  levelIndex,
}) => {
  const abortSignal = useAbortSignal();
  const levelTrades = useLevelTrades(levelIndex, abortSignal);
  const maxPain = useMemo(() => calculateMaxPain(chain, oiData), [chain, oiData]);
  const pcr = useMemo(() => calculatePCR(chain, oiData), [chain, oiData]);
  const expectedMove = useMemo(() => calculateExpectedMove(chain, atmStrike ?? 0, livePrices), [chain, atmStrike, livePrices]);

  const day = useMemo(() => {
    if (chain.length === 0 || spotPrice === 0 || snapshots.length < 2) return null;
    const { day: bias } = dayContext(chain, oiData, livePrices, snapshots, spotPrice, { now: new Date(), expiry }, atmStrike);
    return bias.readings ? bias : null;
  }, [chain, oiData, livePrices, snapshots, spotPrice, expiry, atmStrike]);

  const expiryDay = expiry !== '' && isExpiryDay(expiry, new Date());
  const signal = useMemo(
    () => (expiry ? expiryCallSell(expiryChain, snapshots, { now: new Date(), expiry }) : null),
    [expiryChain, snapshots, expiry],
  );

  return (
    <div className="sell-strategy">
      <StrategySummaryBar maxPain={maxPain} pcr={pcr} spot={spotPrice} expectedMove={expectedMove} day={day} />
      <div className="sell-strategy__tabs">
        <StrategyModeToggle mode={mode} onChange={onModeChange} />
      </div>
      {mode === StrategyMode.Analyzer ? (
        <TrapAnalyzer
          chain={chain}
          oiData={oiData}
          prevDayOi={prevDayOi}
          closePrices={closePrices}
          livePrices={livePrices}
          spotPrice={spotPrice}
          atmStrike={atmStrike ?? 0}
          daysToExpiry={daysToExpiry}
          maxPain={maxPain}
          expectedMove={expectedMove}
          flowByToken={flowByToken}
        />
      ) : (
        <>
          <ExpirySignal
            signal={signal}
            expiryDay={expiryDay}
            expiry={expiry}
            chain={expiryChain}
            livePrices={livePrices}
            orderMode={orderMode}
            onToast={onToast}
          />
          {levelIndex && (
            <LevelSignal
              state={levelTrades.state}
              error={levelTrades.error}
              chain={expiryChain}
              expiry={expiry}
              livePrices={livePrices}
              orderMode={orderMode}
              onToast={onToast}
            />
          )}
        </>
      )}
    </div>
  );
};

export default SellStrategy;
