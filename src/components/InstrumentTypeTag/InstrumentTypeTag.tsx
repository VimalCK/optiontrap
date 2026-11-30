import React from 'react';
import type { InstrumentTypeId } from '../../../shared/tradeEnums.js';
import './InstrumentTypeTag.css';

const InstrumentTypeTag: React.FC<{ type: InstrumentTypeId }> = ({ type }) => (
  <span className={`instrument-type-tag instrument-type-tag--${type.toLowerCase()}`}>{type}</span>
);

export default InstrumentTypeTag;
