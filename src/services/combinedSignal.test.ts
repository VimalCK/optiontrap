import { describe, it, expect } from 'vitest';
import { computeStrikeSignals } from './combinedSignal';
import type { OiSnapshot } from './oiSnapshots';
import type { OptionChainRow } from './optionChain';
import { OiSignal } from '../../shared/analysisEnums.js';
import { OptionType } from '../../shared/tradeEnums.js';

const option = (instrumentToken: number, instrumentType: typeof OptionType.CE | typeof OptionType.PE) => ({
  instrumentToken, exchangeToken: 0, tradingsymbol: `NIFTY24000${instrumentType}`, name: 'NIFTY', expiry: '2026-12-08', strike: 24000, instrumentType, lotSize: 65,
});
const chain: OptionChainRow[] = [{ strike: 24000, ce: option(1, OptionType.CE), pe: option(2, OptionType.PE) }];

// 12:42 IST, the snapshot 5 minutes before a 12:47 reading.
const fiveMinutesBack: OiSnapshot = { timestamp: Date.parse('2026-12-03T07:12:00Z'), timeLabel: '12:42', data: { 1: 50_00_000, 2: 40_00_000 }, prices: { 1: 100, 2: 80 } };

describe('computeStrikeSignals', () => {
  it("reads each option's OI and price change against the snapshot 5 minutes back", () => {
    // CE: OI +6%, price −10% (writers adding); PE: OI and price barely moved.
    const signals = computeStrikeSignals(chain, new Map([[1, 53_00_000], [2, 40_10_000]]), new Map([[1, 90], [2, 80.1]]), fiveMinutesBack);
    expect(signals.get(24000)).toMatchObject({ ceSignal: OiSignal.ShortBuildup, peSignal: OiSignal.Neutral });
  });

  it('shows nothing without that snapshot, or when it has no prices', () => {
    const live = [new Map([[1, 53_00_000]]), new Map([[1, 90]])] as const;
    expect(computeStrikeSignals(chain, ...live, null).size).toBe(0);
    expect(computeStrikeSignals(chain, ...live, { ...fiveMinutesBack, prices: undefined }).size).toBe(0);
  });
});
