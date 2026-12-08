import React from 'react';
import SegmentedControl, { type SegmentOption } from '@/components/SegmentedControl/SegmentedControl';
import { STRATEGY_MODES, type StrategyModeId } from '../../../shared/appEnums.js';

const OPTIONS: SegmentOption<StrategyModeId>[] = STRATEGY_MODES.map(({ id, label }) => ({ id, label }));

const StrategyModeToggle: React.FC<{ mode: StrategyModeId; onChange: (mode: StrategyModeId) => void }> = ({ mode, onChange }) => (
  <SegmentedControl options={OPTIONS} value={mode} onChange={onChange} label="Strategy view" />
);

export default StrategyModeToggle;
