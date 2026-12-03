import 'dotenv/config';
import { resolveSessionSecret } from './sessionSecret.js';

export const PORT = parseInt(process.env.PORT || '3001', 10);
export const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
export const IS_PROD = process.env.NODE_ENV === 'production';
/**
 * Whether the 1-minute candle backtest job (fnoMinuteCandlesJob.js) runs on this server. Its table is large and never
 * purged, too big for production's disk, so it is off in production unless SAVE_FNO_MINUTE_CANDLES=true, and on
 * elsewhere unless set to false.
 */
export const SAVE_FNO_MINUTE_CANDLES = process.env.SAVE_FNO_MINUTE_CANDLES
  ? process.env.SAVE_FNO_MINUTE_CANDLES === 'true'
  : !IS_PROD;
export const APP_VERSION = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || 'local').slice(0, 7);

const sessionSecret = resolveSessionSecret({ secret: process.env.SESSION_SECRET, isProd: IS_PROD });
if (sessionSecret.error) throw new Error(sessionSecret.error);
export const SESSION_SECRET = sessionSecret.value;

export const SESSION_COOKIE = 'optiontrap_sid';
