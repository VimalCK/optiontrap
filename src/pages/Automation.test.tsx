import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { defaultAutomationConfig } from '../../shared/automation.js';
import type { AutoTrade } from '@/services/automation';
import type { PaperOrder } from '@/services/orders';
import { marketDate } from '../../shared/marketTime.js';
import { formatNumericDate } from '@/utils/marketStatus';
import Automation, { AutoTradesTable, AutomationStatusLabel, TradeRow, automationStatus } from './Automation';
import { Horizon } from '../../shared/tradeEnums.js';
import { TEST_STRATEGIES } from '@/services/strategies.fixture';

// The strategies as if GET /api/strategies had already loaded them.
vi.mock('@/services/strategies', async (original) => {
  const { TEST_STRATEGIES } = await import('@/services/strategies.fixture');
  return { ...(await original<typeof import('@/services/strategies')>()), loadedStrategies: () => TEST_STRATEGIES };
});

describe('Automation screen', () => {
  const html = renderToStaticMarkup(<MemoryRouter><Automation /></MemoryRouter>);

  it('has the settings gear at the top right of the trades card, not in the page header, and no settings form of its own', () => {
    const firstCard = html.match(/<section class="card[ "].*?<\/section>/s)?.[0] ?? '';
    expect(firstCard).toMatch(/<h3[^>]*>Automated trades<\/h3>/);
    expect(firstCard).toMatch(/<div class="automation-section__actions">.*<button[^>]*aria-label="Trading Strategies"/s);
    expect(html.match(/<header.*?<\/header>/s)?.[0]).not.toContain('Trading Strategies');
    expect(html).not.toContain('automation-config');
  });

  it("shows only the trades list: no 'How a trade runs' card", () => {
    expect(html).not.toContain('How a trade runs');
    expect(html.match(/<section class="card[ "]/g)).toHaveLength(1);
  });

  it("opens the trades list on today's trades, From and To both today", () => {
    const today = formatNumericDate(marketDate());
    const dates = [...html.matchAll(/aria-label="(?:From|To): ([^"]*)"/g)].map((m) => m[1]);
    expect(dates).toEqual([today, today]);
  });
});

describe('automationStatus', () => {
  it('says on or off, and that nothing trades while there are no strategies', () => {
    expect(automationStatus(null, TEST_STRATEGIES)).toBeNull();
    expect(automationStatus(defaultAutomationConfig(TEST_STRATEGIES), null)).toBeNull();
    expect(automationStatus(defaultAutomationConfig([]), [])).toEqual({ on: false, detail: 'no strategies yet, nothing trades' });
    expect(automationStatus({ ...defaultAutomationConfig([]), enabled: true }, [])).toEqual({ on: true, detail: 'no strategies yet, nothing trades' });
  });

  it('says no strategy is active by default', () => {
    expect(automationStatus(defaultAutomationConfig(TEST_STRATEGIES), TEST_STRATEGIES)).toEqual({ on: false, detail: 'no strategy active' });
  });

  it('counts the active strategies once there are some', () => {
    const strategies = [{ ...TEST_STRATEGIES[0], id: 'a' }, { ...TEST_STRATEGIES[0], id: 'b' }];
    const config = (active: string[]) => {
      const config = { ...defaultAutomationConfig(strategies), enabled: true };
      for (const id of active) config.strategies[id].active = true;
      return config;
    };
    expect(automationStatus(config([]), strategies)).toEqual({ on: true, detail: 'no strategy active' });
    expect(automationStatus(config(['a']), strategies)).toEqual({ on: true, detail: '1 strategy active' });
    expect(automationStatus(config(['a', 'b']), strategies)).toEqual({ on: true, detail: '2 strategies active' });
  });

  it('shows On as a green badge and Off as a red one, then the detail', () => {
    const on = renderToStaticMarkup(<AutomationStatusLabel status={{ on: true, detail: '1 strategy active' }} />);
    expect(on).toMatch(/<span class="badge badge--positive"[^>]*>On<\/span>1 strategy active/);
    const off = renderToStaticMarkup(<AutomationStatusLabel status={{ on: false, detail: 'no strategy active' }} />);
    expect(off).toMatch(/<span class="badge badge--negative"[^>]*>Off<\/span>no strategy active/);
  });
});

describe('AutoTradesTable', () => {
  const trade: AutoTrade = {
    id: 't1', horizon: Horizon.Intraday, kind: 'IndexOption', mode: 'Paper', tradingsymbol: 'NIFTY26NOV24000PE',
    instrumentToken: 1, instrumentType: 'PE', side: 'SELL', quantity: 75, stage: 'Rejected', reason: 'Max open positions reached',
    entryPrice: null, exitPrice: null, charges: null, positionId: null, createdAt: '2026-11-05T05:00:00.000Z', updatedAt: '2026-11-05T05:00:00.000Z',
    events: [],
  };

  it('says there are no trades yet', () => {
    expect(renderToStaticMarkup(<AutoTradesTable trades={[]} />)).toContain('No automated trades in this range');
  });

  it("shows the headings over placeholder rows while a range loads, not the last range's trades", () => {
    const table = renderToStaticMarkup(<AutoTradesTable trades={[trade]} loading />);
    expect(table).toContain('<th class="automation-trades__stage">Stage</th>');
    expect(table).toContain('shimmer-row');
    expect(table).not.toContain('NIFTY26NOV24000PE');
    expect(table).not.toContain('No automated trades in this range');
  });

  it('shows each trade with its type tag, horizon, side and stage, timed in IST', () => {
    const table = renderToStaticMarkup(<AutoTradesTable trades={[trade]} />);
    expect(table).toContain('<span class="automation-trades__symbol">NIFTY26NOV24000<span class="instrument-type-tag instrument-type-tag--pe">PE</span><span class="trade-source trade-source--horizon" title="Trade type">Intraday</span></span>');
    expect(table).toContain('<span class="badge badge--negative">Sell</span>');
    expect(table).toContain('<span class="badge badge--negative">Rejected</span>');
    expect(table).not.toContain('Max open positions reached'); // the reason is in the expanded lifecycle only
    expect(table).not.toContain('>Reason<');
    expect(table).toContain('<span class="automation-trades__time">10:30</span>'); // 05:00 UTC
  });

  it('groups trades under their IST day, newest first, with the count and closed P&L', () => {
    const lateWin = { ...trade, id: 'w', stage: 'Closed' as const, entryPrice: 100, exitPrice: 90, createdAt: '2026-11-05T19:00:00.000Z' }; // Fri 6 Nov 00:30 IST
    const morning = { ...trade, id: 'm' }; // Thu 5 Nov 10:30 IST
    const table = renderToStaticMarkup(<AutoTradesTable trades={[lateWin, morning]} />);
    const days = [...table.matchAll(/<tr class="day-group-row"><th[^>]*>([^<]+)<span[^>]*>([^<]+)<\/span><\/th><td class="([^"]*)">([^<]+)</g)]
      .map(([, label, count, , pnl]) => [label, count, pnl]);
    expect(days).toEqual([['Fri, 6 Nov, 2026', ' · 1 trade', '+750.00'], ['Thu, 5 Nov, 2026', ' · 1 trade', '–']]);
    expect(table.match(/<tbody>/g)).toHaveLength(2);
  });

  it("has a chevron per day that hides or shows the day's trades, expanded at first", () => {
    const table = renderToStaticMarkup(<AutoTradesTable trades={[trade]} />);
    const chevron = [...table.matchAll(/<button[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes('aria-label="Hide this day&#x27;s trades"')) ?? '';
    expect(chevron).toContain('aria-expanded="true"');
    expect(table).toContain('automation-trades__symbol">NIFTY26NOV24000<');
  });

  it('marks an open position live, and shows closed P&L in profit or loss colours', () => {
    const open = { ...trade, id: 'o', stage: 'Executed' as const, reason: null, entryPrice: 100 };
    const won = { ...open, id: 'w', stage: 'Closed' as const, exitPrice: 90 };
    const lost = { ...open, id: 'l', stage: 'Closed' as const, exitPrice: 120 };
    const table = renderToStaticMarkup(<AutoTradesTable trades={[open, won, lost]} />);
    expect(table).toContain('<span class="badge badge--accent"><span class="badge__dot" aria-hidden="true"></span>Executed</span>');
    expect(table).toContain('<td class="automation-trades__num automation-trades__pnl--profit">+750.00</td>');
    expect(table).toContain('<td class="automation-trades__num automation-trades__pnl--loss">-1,500.00</td>');
  });

  it('has a chevron button per trade for its lifecycle, closed at first', () => {
    const table = renderToStaticMarkup(<AutoTradesTable trades={[trade]} />);
    const chevron = [...table.matchAll(/<button[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes('aria-label="Show lifecycle"')) ?? '';
    expect(chevron).toContain('aria-expanded="false"');
    expect(chevron).toContain('type="button"');
    expect(table).not.toContain('automation-timeline');
  });

  it("shows each trade's own fill, even when trades merge into one position", () => {
    const first = { ...trade, id: 'a', stage: 'Executed' as const, reason: null, entryPrice: 1000, positionId: 'p1' };
    const second = { ...first, id: 'b', quantity: 500, entryPrice: 1010 };
    const table = renderToStaticMarkup(<AutoTradesTable trades={[first, second]} />);
    expect(table).toContain('<td class="automation-trades__num">1,000.00</td><td class="automation-trades__num">–</td>');
    expect(table).toContain('<td class="automation-trades__num">1,010.00</td><td class="automation-trades__num">–</td>');
  });
});

const waitingOrder = (extra: Partial<PaperOrder> = {}): PaperOrder => ({
  id: 'o1', tradingsymbol: 'NIFTY26N0924550PE', instrumentToken: 1, instrumentType: 'PE', exchange: 'NFO', strike: 24550, optionType: 'PE',
  expiry: '2026-11-09', side: 'SELL', quantity: 65, orderType: 'Limit', limitPrice: 101, status: 'Open', statusReason: null, fillPrice: null,
  positionId: null, closesPosition: false, note: '', targetPrice: null, stopLossPrice: null, trailAmount: null, confidence: null, source: 'Auto',
  horizon: Horizon.Intraday, autoTradeId: 't', createdAt: '2026-11-06T07:00:29.000Z', updatedAt: '2026-11-06T07:00:29.000Z', ...extra, // Fri 12:30 IST
});

describe('TradeRow', () => {
  it('shows the lifecycle as a timeline of plain sentences when open, each with its IST time beneath', () => {
    const trade: AutoTrade = {
      id: 't', horizon: Horizon.Intraday, kind: 'IndexOption', mode: 'Paper', tradingsymbol: 'NIFTY26N0924550PE', instrumentToken: 1, instrumentType: 'PE',
      side: 'SELL', quantity: 65, stage: 'Executed', reason: null, entryPrice: 98.8, exitPrice: null, charges: null, positionId: 'p',
      createdAt: '2026-11-06T07:00:29.000Z', updatedAt: '2026-11-06T07:00:29.000Z',
      events: [
        { stage: 'Selected', at: '2026-11-06T07:00:29.000Z', detail: { strategyId: 'option-analyzer-setups', reason: 'Wall Defense · score 53' } },
        { stage: 'Executed', at: '2026-11-06T07:00:29.000Z', detail: { entryPrice: 98.8 } },
      ],
    };
    const html = renderToStaticMarkup(<table><tbody><TradeRow trade={trade} open onToggle={() => {}} /></tbody></table>);
    expect(html).toContain('aria-label="Hide lifecycle"');
    expect(html).toContain('<span class="automation-trades__time">12:30</span>'); // 07:00 UTC
    expect(html).toContain('<time class="automation-timeline__time" dateTime="2026-11-06T07:00:29.000Z">12:30 PM</time>');
    expect(html).toContain('<p class="automation-timeline__text">Option Analyzer setups · Wall Defense · score 53</p>');
    expect(html).toContain('<p class="automation-timeline__text">Opened a paper position at ₹98.80</p>');
    expect(html).not.toContain('strategyId');
  });
});

describe('TradeRow modify', () => {
  const validated: AutoTrade = {
    id: 't', horizon: Horizon.Intraday, kind: 'IndexOption', mode: 'Paper', tradingsymbol: 'NIFTY26N0924550PE', instrumentToken: 1, instrumentType: 'PE',
    side: 'SELL', quantity: 65, stage: 'Validated', reason: null, entryPrice: null, exitPrice: null, charges: null, positionId: null,
    createdAt: '2026-11-06T07:00:29.000Z', updatedAt: '2026-11-06T07:00:29.000Z', events: [],
  };
  const row = (order?: PaperOrder) => renderToStaticMarkup(
    <table><tbody><TradeRow trade={validated} open={false} onToggle={() => {}} waitingOrder={order} onModify={() => {}} /></tbody></table>,
  );
  const modifyButton = (html: string) => html.match(/<button[^>]*aria-label="(?:Modify entry order|Only option orders can be modified)"[^>]*>/)?.[0];

  it('offers to modify the entry order of a trade waiting on one', () => {
    const button = modifyButton(row(waitingOrder()));
    expect(button).toContain('type="button"');
    expect(button).not.toContain('disabled');
  });

  it('offers nothing to a trade with no waiting order', () => {
    expect(modifyButton(row())).toBeUndefined();
  });

  it("shows it disabled with the reason when the order isn't for an option", () => {
    expect(modifyButton(row(waitingOrder({ instrumentType: 'FUT', strike: null, optionType: null })))).toMatch(/aria-label="Only option orders can be modified"[^>]*disabled|disabled[^>]*aria-label="Only option orders can be modified"/);
  });
});

describe('AutoTradesTable controls', () => {
  it("shows the range controls in the card's header, and says when the range has no trades", () => {
    const html = renderToStaticMarkup(<AutoTradesTable trades={[]} controls={<span id="controls" />} />);
    expect(html).toMatch(/<div class="automation-section__head"><h3[^>]*>Automated trades<\/h3><span id="controls"><\/span><\/div>/);
    expect(html).toContain('No automated trades in this range');
  });
});
