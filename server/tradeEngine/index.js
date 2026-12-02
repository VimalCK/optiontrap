/**
 * The one trade engine, built with the real plug-ins. Adding a strategy or service means adding it to its list; the
 * host (server/pluginHost/host.js) knows none of them by name.
 */
import { createPluginHost } from '../pluginHost/host.js';
import { PluginKind } from '../../shared/appEnums.js';
import { createOrderService } from './services/orders.js';
import { createSignalsService } from './services/signals.js';
import { createTradeMonitor } from './services/tradeMonitor.js';
import { createSessionSquareOff } from './services/sessionSquareOff.js';
import { STRATEGIES } from './strategies/index.js';

const TRADE_ENGINE_LOCK = 'trade-engine';
const services = [createOrderService(), createSignalsService(), createTradeMonitor(), createSessionSquareOff()];

/** Services first, since strategies use them through ctx.services. */
export const tradeEngine = createPluginHost({
  name: 'Engine',
  lockName: TRADE_ENGINE_LOCK,
  groups: [{ kind: PluginKind.Service, plugins: services }, { kind: PluginKind.Strategy, plugins: STRATEGIES }],
  services,
});
