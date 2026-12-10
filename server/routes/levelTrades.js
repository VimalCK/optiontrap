import { asyncRouter, withFailureMessage } from '../asyncRoutes.js';
import { subscriber } from '../authMiddleware.js';
import { levelTradeStates } from '../levelTrades.js';
import { sendError, sendOk } from '../replies.js';

/** An underlying's name as the instruments table spells it (NIFTY, M&M, BAJAJ-AUTO). */
const UNDERLYING_NAME = /^[A-Z0-9&_-]{1,30}$/;

/**
 * The routes, over the shared level trade states (injectable, for tests).
 * @param {{ stateOf: (name: string) => Promise<import('../../shared/optionAnalysis/levelTrades.js').LevelTradeState> }} states
 */
export function createLevelTradeRoutes(states) {
  const routes = asyncRouter();

  // An underlying's level trade levels and signal at the last closed minute: the Strategy card's Level trades section.
  routes.get('/api/level-trades', subscriber, withFailureMessage('Failed to load the level trades', async (req, res) => {
    const underlying = typeof req.query.underlying === 'string' ? req.query.underlying.trim().toUpperCase() : '';
    if (!UNDERLYING_NAME.test(underlying)) return sendError(res, 400, 'A valid underlying is required');
    sendOk(res, await states.stateOf(underlying));
  }));

  return routes;
}

export const levelTradeRoutes = createLevelTradeRoutes(levelTradeStates);
