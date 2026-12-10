/** Credentials (apiKey + apiSecret) live only in the browser's localStorage; the server never persists them. */

export {
  closeDb,
  initDb,
  pingDb,
  query,
  tryHoldNamedAdvisoryLock,
  withAdvisoryLock,
  withNamedAdvisoryLock,
} from './db/pool.js';
export {
  deleteUser,
  getAdminKiteSessions,
  getAdminUsers,
  getUsageStats,
  isUserAdmin,
  upsertUser,
} from './db/users.js';
export {
  activateSubscription,
  adminActivateSubscription,
  adminCancelSubscription,
  adminExtendSubscription,
  getActiveSubscriptionPlans,
  getUserSubscription,
  SubscriptionPlanNotFoundError,
} from './db/subscriptions.js';
export {
  createFeedback,
  getFeedbackCounts,
  getFeedbackList,
  updateFeedbackStatus,
} from './db/feedback.js';
export {
  cleanExpiredSessions,
  deleteSession,
  getSessionById,
  setSessionData,
  touchSession,
} from './db/sessions.js';
export {
  addWatchlistItem,
  createWatchlist,
  deleteWatchlist,
  getWatchlistItems,
  getWatchlists,
  removeWatchlistItem,
  renameWatchlist,
  reorderWatchlistItems,
} from './db/watchlists.js';
export {
  createPriceAlert,
  deletePriceAlert,
  getPriceAlerts,
  resetPriceAlert,
  triggerPriceAlert,
} from './db/priceAlerts.js';
export {
  addReplayTrade,
  createReplaySession,
  finishReplaySession,
  getOpenReplaySession,
  getReplaySessions,
  getReplayStats,
} from './db/replay.js';
export {
  getStoredAutomatedUsers,
  getStoredAutomationConfig,
  getStoredAutomationConfigs,
  storeAutomationConfig,
  storeAutomationEnabled,
  storeStrategyActive,
} from './db/automationConfigs.js';
export {
  advanceAutoTrade,
  closeAutoTrades,
  createAutoTrade,
  getAutoTradeResults,
  getAutoTrades,
  getExecutedAutoTrades,
  getTodayAutoExits,
  getTodayAutoRealisedPnl,
} from './db/algoTrades.js';
export {
  averageIntoPosition,
  closeOpenPosition,
  findOpenPosition,
  getAllOpenAutoPositions,
  getAllOpenManualPositionsWithExits,
  getDailyPnl,
  getOpenAutoPositions,
  getOpenManualPositionsWithExits,
  getOpenIntradayPositionsBefore,
  getOpenPosition,
  getPositions,
  getPositionStats,
  insertPosition,
  setPositionQuantity,
  withPositionLock,
} from './db/positions.js';
export {
  cancelOpenOrdersPlacedBefore,
  cancelOrder,
  cancelUnfilledOrder,
  claimOrderFill,
  createOrder,
  getOpenOrders,
  getOrders,
  getUserOpenOrders,
  getUserOrder,
  getWaitingAutoOrders,
  modifyOpenOrder,
  recordClosingOrder,
  setOrderPosition,
} from './db/orders.js';
export {
  getAlwaysSnapshotSymbols,
  getCashStock,
  getFnoSymbols,
  getInstruments,
  getInstrumentsDate,
  getMarketReference,
  getNearestExpiryOptions,
  getStrikeStepSize,
  getUnderlying,
  getUnderlyings,
  saveInstruments,
  setAlwaysSnapshot,
} from './db/instruments.js';
export { findLongTextCell, getExportColumns, getExportPage } from './db/tableExports.js';
export {
  getLatestOiSnapshotTimestamp,
  getNewestOiSnapshotTimestamp,
  getOiSnapshotAt,
  getOiSnapshotTokensBetween,
  getOptionPointsSince,
  getTodayOiSeries,
  getTodayOiSnapshots,
  getTodayOiSnapshotTokens,
  saveOiSnapshot,
} from './db/oiSnapshots.js';
export { getFnoMinuteDays, getFnoMinuteOptions, saveFnoMinuteDay } from './db/fnoMinuteCandles.js';
export {
  createOiHistoryTable,
  deleteOiHistoryByExpiryMonth,
  deleteOiHistoryByMonth,
  deleteOiHistoryByScrip,
  getOiHistoryDataByExpiryMonth,
  getOiHistoryDatesForExpiryMonth,
  getOiHistoryFuturesData,
  getOptionsForAtm,
  getOptionsForStrikes,
  getRecentOiHistoryScrips,
  getStoredOiHistoryExpiryMonths,
  getStoredOiHistoryStrikes,
  insertOiHistoryFuturesRows,
  insertOiHistoryRows,
} from './db/oiHistory.js';
export {
  deleteTradeSetupSignal,
  evaluateTradeSetupSignalOutcomes,
  getTradeSetupSignals,
  saveTradeSetupSignal,
  updateTradeSetupSignalOutcome,
} from './db/tradeSetupSignals.js';
export {
  claimScheduledJobRun,
  finishScheduledJobRun,
  getScheduledJobRuns,
  getScheduledJobRunsByPrefix,
  getScheduledJobRunsOn,
  getScheduledJobStatus,
  runSqlScript,
} from './db/scheduledJobs.js';
export {
  getOpenStockSetupSignals,
  getStockCandles,
  getStockCandleSync,
  getStockScansForUser,
  getStockSetupSignals,
  getStockSetupStats,
  getWatchlistStocks,
  insertStockSetupSignals,
  saveStockCandles,
  saveStockScan,
  updateStockSetupSignal,
} from './db/stocks.js';
