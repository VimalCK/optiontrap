import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import LevelSignal, { levelLines, levelStatusText } from './LevelSignal';
import type { LevelTradeState } from '../../../shared/optionAnalysis/levelTrades.js';
import type { OptionChainRow } from '@/services/optionChain';

const TIME = Date.parse('2026-12-09T12:15:00+05:30');
const STATE: LevelTradeState = {
  underlying: 'IDX', time: TIME, price: 25921, waiting: null,
  levels: [{ source: 'OpeningLow', price: 25913 }, { source: 'PreviousClose', price: 25935.4 }],
  signal: { setup: 'LevelBounce', optionType: 'CE', instrumentToken: 11, strike: 25900, time: TIME, level: { source: 'OpeningLow', price: 25913 },
    reasons: ['Floor at 25913 (opening low)', 'bottom wick 6 pts'] },
};
const CHAIN = [{ strike: 25900, ce: { instrumentToken: 11, tradingsymbol: 'IDX25900CE', lotSize: 65 }, pe: null }] as unknown as OptionChainRow[];
const render = (state: LevelTradeState | null, chain = CHAIN, error: string | null = null) => renderToStaticMarkup(
  <LevelSignal state={state} error={error} chain={chain} expiry="2026-12-15" livePrices={new Map([[11, 204.5]])} orderMode="Paper" onToast={() => {}} />,
);

describe('levelLines', () => {
  it('lists the levels from the highest down with their distance from the price', () => {
    expect(levelLines(STATE.levels, 25921)).toEqual(["25935.4 Yesterday's close (+14.4)", '25913.0 Opening low (-8.0)']);
    expect(levelLines(STATE.levels, null)).toEqual(["25935.4 Yesterday's close", '25913.0 Opening low']);
  });
});

describe('levelStatusText', () => {
  it('says why it is waiting, or what it watched at which minute', () => {
    expect(levelStatusText(null)).toBe('Level trades · loading the levels');
    expect(levelStatusText({ ...STATE, waiting: 'No admin Kite login on the server' })).toBe('Level trades · No admin Kite login on the server');
    expect(levelStatusText({ ...STATE, signal: null })).toBe('Level trades · watching 2 levels · no signal at 12:15');
  });
});

describe('LevelSignal', () => {
  it('shows the signal with its option, reasons, last price and a paper buy, and the levels', () => {
    const html = render(STATE);
    expect(html).toContain('Level bounce · 12:15');
    expect(html).toContain('Buy CE');
    expect(html).toContain('25900');
    expect(html).toContain('LTP ₹204.50');
    expect(html).toContain('bottom wick 6 pts');
    expect(html).toContain('Levels · 25935.4 Yesterday&#x27;s close (+14.4) · 25913.0 Opening low (-8.0)');
    const button = html.match(/<button[^>]*>BUY<\/button>/)?.[0] ?? '';
    expect(button).not.toContain('disabled');
  });

  it("disables the buy with a reason when the shown expiry doesn't hold the signal's option", () => {
    const button = render(STATE, []).match(/<button[^>]*>BUY<\/button>/)?.[0] ?? '';
    expect(button).toContain('disabled');
    expect(button).toContain('title="Show the nearest expiry to trade it"');
  });

  it('shows the status without a signal, and an error from the server', () => {
    const html = render({ ...STATE, signal: null }, CHAIN, 'Failed to load the level trades');
    expect(html).toContain('Level trades · watching 2 levels · no signal at 12:15');
    expect(html).toContain('Failed to load the level trades');
  });
});
