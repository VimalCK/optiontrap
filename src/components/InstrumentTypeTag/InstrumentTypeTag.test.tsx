import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import InstrumentTypeTag from './InstrumentTypeTag';
import { InstrumentType } from '../../../shared/tradeEnums.js';

describe('InstrumentTypeTag', () => {
  it('shows the type with a lower-case modifier for its colour', () => {
    expect(renderToStaticMarkup(<InstrumentTypeTag type={InstrumentType.CE} />))
      .toBe('<span class="instrument-type-tag instrument-type-tag--ce">CE</span>');
    expect(renderToStaticMarkup(<InstrumentTypeTag type={InstrumentType.PE} />))
      .toBe('<span class="instrument-type-tag instrument-type-tag--pe">PE</span>');
  });
});
