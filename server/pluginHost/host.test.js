import { describe, it, expect, vi } from 'vitest';

vi.mock('../db.js', () => ({ tryHoldNamedAdvisoryLock: vi.fn() }));

const { createPluginHost } = await import('./host.js');

/** A market clock that records what plug-ins subscribe, and starts / stops on demand. */
function fakeMarket() {
  const disposed = [];
  return {
    disposed,
    started: 0,
    stopped: 0,
    start() { this.started += 1; },
    stop() { this.stopped += 1; },
    forPlugin: (id) => ({ isOpen: () => true, onOpen: () => () => {}, onClose: () => () => {}, every: () => () => {}, dispose: () => disposed.push(id) }),
  };
}

function setup({ lock = { release: vi.fn(async () => {}) }, services, strategies } = {}) {
  const order = [];
  const plugin = (id, extra = {}) => ({
    id,
    start: vi.fn(async () => { order.push(`start ${id}`); }),
    stop: vi.fn(async () => { order.push(`stop ${id}`); }),
    status: () => ({ beats: 1 }),
    ...extra,
  });
  const market = fakeMarket();
  const timers = [];
  const logs = [];
  const holdLock = vi.fn(async () => lock);
  const engineServices = services ?? [plugin('orders'), plugin('signals')];
  const engine = createPluginHost({
    name: 'Engine',
    lockName: 'trade-engine',
    groups: [{ kind: 'Service', plugins: engineServices }, { kind: 'Strategy', plugins: strategies ?? [plugin('setups')] }],
    services: engineServices,
    market,
    holdLock,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
    logFor: (name) => (event, details) => logs.push([name, event, details]),
  });
  return { engine, order, market, timers, logs, holdLock, plugin };
}

describe('a plug-in host with services and strategies, as the trade engine', () => {
  it('starts services, then strategies, then the market clock; stops in reverse and frees the lock', async () => {
    const lock = { release: vi.fn(async () => {}) };
    const { engine, order, market } = setup({ lock });
    await engine.start();
    expect(order).toEqual(['start orders', 'start signals', 'start setups']);
    expect(market.started).toBe(1);
    expect(engine.status().running).toBe(true);
    await engine.stop();
    expect(order.slice(3)).toEqual(['stop setups', 'stop signals', 'stop orders']);
    expect(market.disposed).toEqual(['setups', 'signals', 'orders']);
    expect(lock.release).toHaveBeenCalled();
    expect(engine.status().running).toBe(false);
  });

  it('gives each plug-in the services by id, its own market scope and log', async () => {
    const { engine, plugin } = setup();
    const strategy = plugin('setups');
    const { engine: withStrategy } = setup({ strategies: [strategy] });
    await withStrategy.start();
    const ctx = strategy.start.mock.calls[0][0];
    expect(Object.keys(ctx.services)).toEqual(['orders', 'signals']);
    expect(typeof ctx.market.every).toBe('function');
    expect(typeof ctx.log).toBe('function');
    expect(engine.services).toHaveProperty('orders');
  });

  it('keeps every other plug-in running when one fails to start, and shows the failure', async () => {
    const { engine, logs } = setup({
      strategies: [
        { id: 'broken', start: async () => { throw new Error('no data'); } },
        { id: 'setups', start: async () => {} },
      ],
    });
    await engine.start();
    const states = Object.fromEntries(engine.status().plugins.map((p) => [p.id, [p.state, p.error]]));
    expect(states).toEqual({ orders: ['Running', null], signals: ['Running', null], broken: ['Failed', 'no data'], setups: ['Running', null] });
    expect(logs).toContainEqual(['Engine', 'could not start', { plugin: 'broken', error: 'no data' }]);
  });

  it("shows each running plug-in's own status", async () => {
    const { engine } = setup();
    await engine.start();
    expect(engine.status().plugins[0]).toEqual({ id: 'orders', kind: 'Service', state: 'Running', error: null, beats: 1, health: null });
  });

  it('stands by when another server holds the lock, and starts once it can take it', async () => {
    const { engine, order, timers, holdLock } = setup();
    holdLock.mockResolvedValueOnce(null);
    await engine.start();
    expect(order).toEqual([]);
    expect(engine.status().running).toBe(false);
    expect(timers).toHaveLength(1);
    await timers[0]();
    await vi.waitFor(() => expect(order).toEqual(['start orders', 'start signals', 'start setups']));
  });

  it('stops running and stands by when the lock is lost', async () => {
    const { engine, order, timers, holdLock } = setup();
    let lose;
    holdLock.mockImplementationOnce(async (_name, onLost) => { lose = onLost; return { release: async () => {} }; });
    await engine.start();
    lose();
    await vi.waitFor(() => expect(engine.status().running).toBe(false));
    expect(order).toContain('stop orders');
    expect(timers).toHaveLength(1);
  });
});

describe('the host reports', () => {
  it("gives each plug-in's own report, or its state when it has none", async () => {
    const { engine } = setup({
      services: [{ id: 'orders', label: 'Orders', start: async () => {} }],
      strategies: [
        { id: 'broken', start: async () => { throw new Error('no data'); } },
        { id: 'daily', start: async () => {}, report: async () => [{ name: 'Daily', status: 'Pass', output: 'Done for 02 Dec', time: null }] },
        { id: 'unreadable', label: 'Unreadable', start: async () => {}, report: async () => { throw new Error('db down'); } },
      ],
    });
    await engine.start();
    expect(await engine.reports()).toEqual({
      running: true,
      checks: [
        { name: 'Orders', status: 'Pass', output: 'Running on this server', time: null },
        { name: 'broken', status: 'Fail', output: 'Could not start · no data', time: null },
        { name: 'Daily', status: 'Pass', output: 'Done for 02 Dec', time: null },
        { name: 'Unreadable', status: 'Fail', output: "Couldn't read its status · db down", time: null },
      ],
    });
  });

  it('says a plug-in without a report is not running here while the host stands by', async () => {
    const { engine, holdLock } = setup({ services: [{ id: 'orders', start: async () => {} }], strategies: [] });
    holdLock.mockResolvedValueOnce(null);
    await engine.start();
    expect(await engine.reports()).toEqual({ running: false, checks: [{ name: 'orders', status: 'Warn', output: 'Not running on this server', time: null }] });
  });
});

describe('a plug-in host of scheduled jobs', () => {
  it('holds its own lock, starts its jobs with no services, and logs under its own name', async () => {
    const holdLock = vi.fn(async () => ({ release: async () => {} }));
    const logs = [];
    const job = { id: 'nightly', start: vi.fn() };
    const host = createPluginHost({
      name: 'Jobs',
      lockName: 'scheduled-jobs',
      groups: [{ kind: 'Job', plugins: [job] }],
      market: fakeMarket(),
      holdLock,
      logFor: (name) => (event, details) => logs.push([name, event, details]),
    });
    await host.start();
    expect(holdLock).toHaveBeenCalledWith('scheduled-jobs', expect.any(Function));
    expect(job.start.mock.calls[0][0].services).toEqual({});
    expect(host.status().plugins).toEqual([{ id: 'nightly', kind: 'Job', state: 'Running', error: null, health: null }]);
    expect(logs).toContainEqual(['Jobs', 'started', { Job: 1 }]);
  });
});
