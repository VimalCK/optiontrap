import { apiClient } from './apiClient';
import type { LevelTradeState } from '../../shared/optionAnalysis/levelTrades.js';

export function getLevelTrades(underlying: string, signal?: AbortSignal): Promise<LevelTradeState> {
  return apiClient.get<LevelTradeState>(`/api/level-trades?underlying=${encodeURIComponent(underlying)}`, { signal });
}
