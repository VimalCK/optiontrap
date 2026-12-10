import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';

vi.mock('../authMiddleware.js', () => ({ subscriber: [(_req, _res, next) => next()] }));
vi.mock('../levelTrades.js', () => ({ levelTradeStates: { stateOf: vi.fn() } }));

const { createLevelTradeRoutes } = await import('./levelTrades.js');

const STATE = { underlying: 'IDX', time: 1, price: 25921, levels: [], signal: null, waiting: null };
const states = { stateOf: vi.fn(async () => STATE) };
let server;
let base;

beforeAll(async () => {
  const app = express();
  app.use(createLevelTradeRoutes(states));
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

describe('GET /api/level-trades', () => {
  it("answers the underlying's state, upper-cased", async () => {
    const res = await fetch(`${base}/api/level-trades?underlying=idx`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', data: STATE });
    expect(states.stateOf).toHaveBeenCalledWith('IDX');
  });

  it('refuses a missing or odd underlying with 400', async () => {
    for (const query of ['', '?underlying=', '?underlying=bad%20name']) {
      const res = await fetch(`${base}/api/level-trades${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ status: 'error', message: 'A valid underlying is required' });
    }
  });

  it('answers 500 with its own message when the state fails', async () => {
    states.stateOf.mockRejectedValueOnce(new Error('Kite down'));
    const res = await fetch(`${base}/api/level-trades?underlying=IDX`);
    expect(res.status).toBe(500);
    expect((await res.json()).message).toBe('Failed to load the level trades');
  });
});
