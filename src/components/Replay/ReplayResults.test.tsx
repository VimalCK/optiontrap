import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionRow } from './ReplayResults';
import type { ReplaySession } from '@/services/replay';
import { ReplaySessionStatus } from '../../../shared/appEnums.js';

const session: ReplaySession = {
  id: 's1', underlying: 'NIFTY', date: '2026-11-30', expiry: '2026-12-01', lotSize: 65, attempt: 1,
  status: ReplaySessionStatus.Open, startedAt: '2026-11-30T10:00:00.000Z', finishedAt: null, tradeCount: 1, net: 2714.61,
};
const row = (s: ReplaySession) => renderToStaticMarkup(<table><tbody><SessionRow session={s} /></tbody></table>);

describe('SessionRow', () => {
  it("shows a session left early with its trades and net so far", () => {
    expect(row(session)).toBe(
      '<table><tbody><tr><td>2026-11-30</td><td>NIFTY</td><td>First</td><td>1</td>'
      + '<td class="replay--profit">+2,714.61</td><td>Left early</td></tr></tbody></table>',
    );
  });

  it('shows a finished session as played to the close', () => {
    const html = row({ ...session, attempt: 2, status: ReplaySessionStatus.Finished, net: -120.5 });
    expect(html).toContain('<td>Repeat 2</td>');
    expect(html).toContain('<td class="replay--loss">-120.50</td>');
    expect(html).toContain('<td>Played to the close</td>');
  });
});
