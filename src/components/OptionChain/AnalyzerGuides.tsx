import React from 'react';
import { InfoGuide, GuideGrid, GuideSection, GuideRows, GuideTerms, GuideNote, type GuideRow, type GuideTerm } from '@/components/InfoGuide/InfoGuide';
import { IV_FLOW_ROWS } from '@/components/OiHistory/PatternGuide';
import { OiFlow, oiFlowLabel } from '../../../shared/analysisEnums.js';
import { GuideTone } from '@/utils/uiEnums';
import { STOP_MULTIPLE, TARGET_PREMIUM_OF_SPOT } from '../../../shared/optionAnalysis/expiryCallSell.js';
import { BACKTEST_NOTE } from '@/components/SellStrategy/ExpirySignal';

const OI_PRICE_ROWS: GuideRow[] = [
  { label: 'Long Buildup', tone: GuideTone.Bull, rule: 'OI ↑ · Price ↑', meaning: 'New buyers entering (bullish for the option).' },
  { label: 'Short Buildup', tone: GuideTone.Bear, rule: 'OI ↑ · Price ↓', meaning: 'New sellers entering (bearish for the option).' },
  { label: 'Long Unwinding', tone: GuideTone.Bear, rule: 'OI ↓ · Price ↓', meaning: 'Buyers exiting, giving up.' },
  { label: 'Short Covering', tone: GuideTone.Bull, rule: 'OI ↓ · Price ↑', meaning: 'Sellers exiting, bears retreating.' },
];

/** Live IV flow uses the flat 2% OI rule: there is no daily history on this screen. */
const LIVE_IV_FLOW_ROWS: GuideRow[] = IV_FLOW_ROWS.map((row) =>
  row.label === oiFlowLabel(OiFlow.Stable) ? { ...row, meaning: 'OI change under 2% since yesterday’s close.' } : row,
);

const PRICE_CAVEAT = (
  <GuideNote>
    An option premium also moves with spot, time decay and chain-wide IV, so <strong>OI + Price</strong> can mislabel who is active.
    It still drives the scores here; <strong>IV Flow</strong> is shown alongside for comparison and is not scored yet.
  </GuideNote>
);

export const OiChartGuide: React.FC = () => {
  const bars: GuideTerm[] = [
    { term: 'Green bars (left)', meaning: 'CE (call) open interest' },
    { term: 'Red bars (right)', meaning: 'PE (put) open interest' },
    { term: 'Cross-hatched top', meaning: 'OI added since yesterday’s close' },
    { term: 'Dashed marker', meaning: 'OI was higher yesterday: positions unwound' },
    { term: 'Glowing border', meaning: 'Volume-confirmed: OI moved and volume backs it' },
    { term: 'Green ▲ / red ▼', meaning: 'Velocity: OI built (▲) or unwound (▼) 5%+ in the last 5 minutes. C marks the call, P the put; hover for the exact %' },
    { term: 'Shaded zone', meaning: 'Expected range from the ATM straddle; walls outside it are stronger' },
  ];
  const heatmap: GuideRow[] = [
    { label: 'Bullish', tone: GuideTone.Bull, meaning: 'CE buyers + PE sellers' },
    { label: 'Bearish', tone: GuideTone.Bear, meaning: 'CE sellers + PE buyers' },
    { label: 'Pinning / Range', tone: GuideTone.Warn, meaning: 'Sellers on both sides' },
    { label: 'Volatility / Breakout', tone: GuideTone.Violet, meaning: 'Buyers on both sides, or sellers exiting' },
    { label: 'Mixed', tone: GuideTone.Muted, meaning: 'De-risking or conflicting signals' },
  ];
  const tooltip: GuideTerm[] = [
    { term: 'Header', meaning: 'Strike, ATM tag and the strike’s put/call ratio (PCR)' },
    { term: 'OI · Chg', meaning: 'Open interest and its change vs yesterday’s close' },
    { term: 'IV flow', meaning: 'Who is active by IV vs ATM; hover it for IV, delta-weighted OI and share of volume' },
    { term: 'Velocity', meaning: 'OI change in the last 5 minutes (% / minutes)' },
    { term: 'Sparkline', meaning: 'OI curve since market open with its trend' },
    { term: 'Signal · Volume', meaning: 'Combined heatmap stance and whether volume confirms it' },
    { term: 'Sell PE / Sell CE', meaning: 'Paper position at the current LTP' },
  ];
  const trends: GuideRow[] = [
    { label: 'Accelerating Buildup', tone: GuideTone.Bull, meaning: 'OI growing and speeding up' },
    { label: 'Steady Buildup', tone: GuideTone.Bull, meaning: 'OI growing at a steady pace' },
    { label: 'Slowing Buildup', tone: GuideTone.Bull, meaning: 'Still growing, momentum fading' },
    { label: 'Accelerating Unwind', tone: GuideTone.Bear, meaning: 'OI falling and speeding up' },
    { label: 'Steady Unwind', tone: GuideTone.Bear, meaning: 'OI falling at a steady pace' },
    { label: 'Slowing Unwind', tone: GuideTone.Bear, meaning: 'Falling, momentum fading (possible reversal)' },
    { label: 'Volatile', tone: GuideTone.Muted, meaning: 'OI alternating with no clear trend' },
    { label: 'Stable', tone: GuideTone.Muted, meaning: 'OI barely moved all day' },
  ];
  const takeaways: GuideTerm[] = [
    { term: 'Tallest CE bar', meaning: 'Strongest resistance: call writers defending it' },
    { term: 'Tallest PE bar', meaning: 'Strongest support: put writers defending it' },
    { term: 'Glow + velocity ▲', meaning: 'A wall being built right now' },
    { term: 'Slowing Unwind', meaning: 'Writers stopped exiting: the wall may hold' },
  ];

  return (
    <InfoGuide
      title="Reading the OI chart"
      intro="Each strike has a CE bar and a PE bar. Taller bars mean more open contracts. Click a strike for its details."
    >
      <GuideGrid>
        <GuideSection title="Bars and markers" subtitle="What you see on the chart">
          <GuideTerms terms={bars} />
        </GuideSection>
        <GuideSection title="Signal heatmap" subtitle="Strip below the bars · OI + Price">
          <GuideRows rows={heatmap} />
          <p>Combines each strike's CE and PE OI + Price change over the last 5 minutes. Moves under 2% OI or 0.5% price are ignored.</p>
        </GuideSection>
        <GuideSection title="Tooltip" subtitle="Click a strike">
          <GuideTerms terms={tooltip} />
        </GuideSection>
        <GuideSection title="IV flow" subtitle="In the tooltip, per side">
          <GuideRows rows={LIVE_IV_FLOW_ROWS} />
        </GuideSection>
        <GuideSection title="Velocity trend" subtitle="Sparkline in the tooltip" wide>
          <GuideRows rows={trends} twoCol />
        </GuideSection>
        <GuideSection title="Key takeaways" subtitle="Reading walls" wide>
          <GuideTerms terms={takeaways} />
        </GuideSection>
      </GuideGrid>
    </InfoGuide>
  );
};

export const ExpirySignalGuide: React.FC = () => (
  <InfoGuide
    title="How Signal works"
    intro={`On the expiry day of the chosen expiry, sell the expiring call priced nearest ${(TARGET_PREMIUM_OF_SPOT * 100).toFixed(3)}% of spot at today's first OI snapshot (about ₹20 with spot at 26,000). Exit if its price reaches ${STOP_MULTIPLE}× the entry, else hold it to the close. On other days there is no trade.`}
  >
    <GuideGrid>
      <GuideSection title="On this tab" subtitle="What each part shows" wide>
        <GuideRows rows={[
          { label: 'Entry', tone: GuideTone.Plain, rule: 'First snapshot', meaning: "The call's price at today's first OI snapshot: the price the Option Analyzer setups automation sells at." },
          { label: 'Stop', tone: GuideTone.Plain, rule: `${STOP_MULTIPLE}× entry`, meaning: 'The price that ends the trade with a loss (₹20 → ₹50). The Sell button sets it as the stop-loss.' },
          { label: 'LTP', tone: GuideTone.Plain, rule: 'Last price', meaning: 'The last price, and whether the trade is still held or the stop was reached.' },
        ]} />
      </GuideSection>
      <GuideSection title="Why it works" subtitle="Backtest" wide>
        <p>{BACKTEST_NOTE} On expiry day a cheap call has only hours left, so its price falls fast unless the index rallies to it.</p>
      </GuideSection>
    </GuideGrid>
  </InfoGuide>
);

export const PositionAnalyzerGuide: React.FC = () => (
  <InfoGuide
    title="How Position Analyzer works"
    intro="Combines max pain, OI activity, PCR, OI walls and time to expiry into a trap score for a position at the chosen strike."
  >
    <GuideGrid>
      <GuideSection title="OI Signal" subtitle="OI + Price · scored">
        <GuideRows rows={OI_PRICE_ROWS} />
      </GuideSection>
      <GuideSection title="IV Flow" subtitle="Shown below OI Signal · not scored">
        <GuideRows rows={LIVE_IV_FLOW_ROWS} />
      </GuideSection>
      <GuideSection title="Max pain and PCR" subtitle="Where the chain leans">
        <GuideTerms terms={[
          { term: 'Max pain', meaning: 'Strike where most options expire worthless. Price tends to drift toward it near expiry.' },
          { term: 'PCR > 1.5', meaning: 'Heavy put writing: a fall is less likely (bullish lean)' },
          { term: 'PCR < 0.7', meaning: 'Heavy call writing: a rise is less likely (bearish lean)' },
          { term: 'PCR ≈ 1.0', meaning: 'Balanced, no strong lean' },
        ]} />
      </GuideSection>
      <GuideSection title="OI walls" subtitle="Levels writers defend">
        <GuideTerms terms={[
          { term: 'High CE OI', meaning: 'Resistance: call writers defend against a rise through it' },
          { term: 'High PE OI', meaning: 'Support: put writers defend against a fall through it' },
        ]} />
      </GuideSection>
      <GuideSection title="Trap score" subtitle="Points against your position (max 9)">
        <GuideRows rows={[
          { label: 'Max Pain', tone: GuideTone.Plain, rule: '+2', meaning: 'Strike on the wrong side of max pain' },
          { label: 'OI Wall', tone: GuideTone.Plain, rule: '+2', meaning: 'Heavy wall blocking your direction' },
          { label: 'OI Signal', tone: GuideTone.Plain, rule: '+2', meaning: 'Activity against your position' },
          { label: 'PCR', tone: GuideTone.Plain, rule: '+1', meaning: 'PCR skewed against you' },
          { label: 'Time', tone: GuideTone.Plain, rule: '+1 / +2', meaning: 'Within 3 days of expiry / expiry day' },
        ]} />
      </GuideSection>
      <GuideSection title="Verdict" subtitle="From the trap score">
        <GuideRows rows={[
          { label: 'Safe', tone: GuideTone.Bull, rule: '0–1', meaning: 'Nothing significant against you' },
          { label: 'Caution', tone: GuideTone.Warn, rule: '2–3', meaning: 'Some risk, not conclusive' },
          { label: 'Likely Trapped', tone: GuideTone.Bear, rule: '4+', meaning: 'Several strong signals against you' },
        ]} />
      </GuideSection>
    </GuideGrid>
    {PRICE_CAVEAT}
  </InfoGuide>
);
