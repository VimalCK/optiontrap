import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ExpirySignal, { signalStatus } from './ExpirySignal';
import { TradingMode } from '../../../shared/tradeEnums.js';

const SIGNAL = { strike: 26200, instrumentToken: 7, entry: 20, stop: 50, entryTimeLabel: '09:20' };
const render = (props: Partial<React.ComponentProps<typeof ExpirySignal>>) => renderToStaticMarkup(
  <ExpirySignal signal={SIGNAL} expiryDay expiry="2026-12-08" chain={[]} livePrices={new Map([[7, 12.5]])} orderMode={TradingMode.Paper} onToast={() => {}} {...props} />,
);

describe('ExpirySignal', () => {
  it('shows the call to sell with its entry, stop and last price, and a Sell button in paper mode', () => {
    const html = render({});
    expect(html).toContain('26200');
    expect(html).toContain('Entry ₹20.00 · 09:20');
    expect(html).toContain('Stop ₹50.00');
    expect(html).toContain('LTP ₹12.50');
    expect(html).toContain('Hold to the close');
    expect(html).toContain('>SELL</button>');
  });

  it('says why there is no trade: not the expiry day, or no snapshot yet', () => {
    expect(render({ signal: null, expiryDay: false })).toContain('No trade today · this signal trades only on expiry day (8 Dec)');
    expect(render({ signal: null })).toContain('waiting for today&#x27;s first OI snapshot');
  });

  it('marks the stop as reached once the last price is at or over it', () => {
    expect(signalStatus(SIGNAL, 50)).toBe('Stop reached · exit');
    expect(signalStatus(SIGNAL, 49.95)).toBe('Hold to the close');
  });
});
