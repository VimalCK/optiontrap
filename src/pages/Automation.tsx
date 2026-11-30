/**
 * Automated trades and their lifecycle (selected → validated → executed → closed).
 * Rules: shared/automation.js; strategies: GET /api/strategies.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { marketDate } from '../../shared/marketTime.js';
import { rangeProblem } from '@/components/TradeJournal/journalRange';
import IconButton from '@/components/IconButton/IconButton';
import DayGroupRow, { useDayGroups } from '@/components/DayGroupRow/DayGroupRow';
import EmptyState from '@/components/EmptyState/EmptyState';
import DateRangePicker, { type DateRange } from '@/components/DateRangePicker/DateRangePicker';
import Badge from '@/components/Badge/Badge';
import TradeHorizon from '@/components/TradeSource/TradeHorizon';
import InstrumentTypeTag from '@/components/InstrumentTypeTag/InstrumentTypeTag';
import { AnalyticsIcon, AutomationIcon, ChevronDownIcon, EditIcon, SettingsIcon } from '@/components/icons/Icons';
import ModifyOrderModal from '@/components/OrderModal/ModifyOrderModal';
import { unmodifiableReason } from '@/components/OrderModal/orderTicket';
import ToastStack from '@/components/Toast/ToastStack';
import { useToasts } from '@/hooks/useToasts';
import { useLastPrices } from '@/hooks/useLastPrices';
import {
  closedPnl, eventSummary, sideLabel, sideTone, stageIsLive, stageLabel, stageTone, stepTone, symbolBeforeType, tradesByDay, waitingOrdersByTrade,
} from '@/components/Automation/autoTradeView';
import { AutomationConfig, AutoTrade, fetchAutomationConfig, fetchAutoTrades } from '@/services/automation';
import { fetchOpenOrders, type PaperOrder } from '@/services/orders';
import { isAbortError } from '@/services/apiClient';
import { useStrategies } from '@/hooks/useStrategies';
import type { StrategyInfo } from '@/services/strategies';
import { formatAmount, formatSignedAmount } from '@/utils/formatAmount';
import { istTime12Label, istTimeLabel } from '@/utils/marketStatus';
import { AnalyticsTab, MessageTone, Tone } from '@/utils/uiEnums';
import Message from '@/components/Message/Message';
import { ShimmerGroup, ShimmerTableRows, ShimmerText } from '@/components/Shimmer/Shimmer';
import '@/styles/automation.css';

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);


const price = (value: number | null) => (value == null ? '–' : formatAmount(value));

const eventTime = (at: string) => istTimeLabel(new Date(at));

/** Wait this long after the last range change before fetching. */
const FETCH_DELAY_MS = 400;

const TRADE_COLUMNS = 9;
/** Placeholder trade rows while a range loads. */
const PLACEHOLDER_ROWS = 5;
/** Columns before P&L, so a day's P&L lines up under it. */
const PNL_COLUMN = 6;

const PnlCell: React.FC<{ pnl: number | null }> = ({ pnl }) => {
  const tone = pnl == null ? '' : pnl >= 0 ? ' automation-trades__pnl--profit' : ' automation-trades__pnl--loss';
  return <td className={`automation-trades__num${tone}`}>{pnl == null ? '–' : formatSignedAmount(pnl)}</td>;
};

/** One trade's lifecycle, oldest first, as a timeline of plain sentences. */
const TradeTimeline: React.FC<{ trade: AutoTrade }> = ({ trade }) => {
  const { strategies } = useStrategies();
  return (
  <ol className="automation-timeline">
    {trade.events.map((event, i) => (
      <li key={i} className={`automation-timeline__step automation-timeline__step--${stepTone(event.stage).toLowerCase()}`}>
        <span className="automation-timeline__marker" aria-hidden="true" />
        <div className="automation-timeline__body">
          <div className="automation-timeline__head">
            <Badge tone={stepTone(event.stage)}>{stageLabel(event.stage)}</Badge>
          </div>
          <div className="automation-timeline__detail">
            <p className="automation-timeline__text">{eventSummary(event, trade, strategies ?? [])}</p>
            <time className="automation-timeline__time" dateTime={event.at}>{istTime12Label(new Date(event.at))}</time>
          </div>
        </div>
      </li>
    ))}
  </ol>
  );
};

/**
 * One trade's row; clicking it (or its chevron) shows the lifecycle beneath. A trade waiting on its entry order
 * offers to modify that order.
 */
export const TradeRow: React.FC<{
  trade: AutoTrade;
  open: boolean;
  onToggle: () => void;
  waitingOrder?: PaperOrder;
  onModify?: (order: PaperOrder) => void;
}> = ({ trade: t, open, onToggle, waitingOrder, onModify }) => {
  return (
    <>
      <tr className={`automation-trades__row${open ? ' automation-trades__row--open' : ''}`} onClick={onToggle}>
        <td><span className="automation-trades__time">{eventTime(t.createdAt)}</span></td>
        <td>
          <span className="automation-trades__symbol">
            {symbolBeforeType(t)}
            {t.instrumentType && <InstrumentTypeTag type={t.instrumentType} />}
            <TradeHorizon horizon={t.horizon} />
          </span>
        </td>
        <td><Badge tone={sideTone(t.side)}>{sideLabel(t.side)}</Badge></td>
        <td className="automation-trades__num">{t.quantity}</td>
        <td className="automation-trades__num">{price(t.entryPrice)}</td>
        <td className="automation-trades__num">{price(t.exitPrice)}</td>
        <PnlCell pnl={closedPnl(t)} />
        <td className="automation-trades__stage"><Badge tone={stageTone(t.stage)} dot={stageIsLive(t.stage)}>{stageLabel(t.stage)}</Badge></td>
        <td className="automation-trades__toggle" onClick={(e) => e.stopPropagation()}>
          {waitingOrder && onModify && (
            <IconButton
              icon={<EditIcon size={18} />}
              label={unmodifiableReason(waitingOrder) ?? 'Modify entry order'}
              onClick={() => onModify(waitingOrder)}
              disabled={unmodifiableReason(waitingOrder) !== null}
              className="automation-trades__modify"
            />
          )}
          <IconButton
            icon={<ChevronDownIcon />}
            label={open ? 'Hide lifecycle' : 'Show lifecycle'}
            expanded={open}
            onClick={onToggle}
            className="automation-trades__chevron"
          />
        </td>
      </tr>
      {open && (
        <tr className="automation-trades__details">
          <td colSpan={TRADE_COLUMNS}><TradeTimeline trade={t} /></td>
        </tr>
      )}
    </>
  );
};

/** The trades table with its headings; its day groups (or placeholder rows) come as children. */
const AutoTradesFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="automation-trades__scroll">
    <table className="automation-table automation-trades">
      <thead className="sticky-head">
        <tr>
          <th>Time</th>
          <th>Instrument</th>
          <th>Side</th>
          <th className="automation-trades__num">Qty</th>
          <th className="automation-trades__num">Entry</th>
          <th className="automation-trades__num">Exit</th>
          <th className="automation-trades__num">P&amp;L</th>
          <th className="automation-trades__stage">Stage</th>
          <th><span className="automation-trades__sr">Lifecycle</span></th>
        </tr>
      </thead>
      {children}
    </table>
  </div>
);

export const AutoTradesTable: React.FC<{
  trades: AutoTrade[];
  loading?: boolean;
  error?: string | null;
  controls?: React.ReactNode;
  /** The entry orders of trades waiting to execute, by trade id. */
  waitingOrders?: ReadonlyMap<string, PaperOrder>;
  onModify?: (order: PaperOrder) => void;
}> = ({ trades, loading, error, controls, waitingOrders, onModify }) => {
  const [open, setOpen] = useState<string | null>(null);
  const days = useDayGroups();

  return (
    <section className="card automation-trades-card" aria-labelledby="automation-trades-title">
      <div className="automation-section__head">
        <h3 id="automation-trades-title" className="card__title">Automated trades</h3>
        {controls}
      </div>
      {error && <Message tone={MessageTone.Error}>{error}</Message>}
      {loading && (
        <ShimmerGroup label="Loading automated trades">
          <AutoTradesFrame><tbody><ShimmerTableRows rows={PLACEHOLDER_ROWS} columns={TRADE_COLUMNS} /></tbody></AutoTradesFrame>
        </ShimmerGroup>
      )}
      {!loading && !error && trades.length === 0 && (
        <EmptyState
          icon={<AutomationIcon size={64} />}
          title="No automated trades in this range"
          description="Each one will show here with every stage of its lifecycle."
        />
      )}
      {!loading && trades.length > 0 && (
        <AutoTradesFrame>
          {tradesByDay(trades).map((group) => (
            <tbody key={group.day}>
              <DayGroupRow
                day={group.day}
                count={group.trades.length}
                noun="trade"
                pnl={group.pnl}
                pnlColumn={PNL_COLUMN}
                columns={TRADE_COLUMNS}
                expanded={days.isExpanded(group.day)}
                onToggle={() => days.toggle(group.day)}
              />
              {days.isExpanded(group.day) && group.trades.map((t) => (
                <TradeRow key={t.id} trade={t} open={open === t.id} onToggle={() => setOpen(open === t.id ? null : t.id)}
                  waitingOrder={waitingOrders?.get(t.id)} onModify={onModify} />
              ))}
            </tbody>
          ))}
        </AutoTradesFrame>
      )}
    </section>
  );
};

export interface AutomationStatus {
  on: boolean;
  /** Whether anything can trade: a strategy must exist and be active. */
  detail: string;
}

/** null until both have loaded. */
export function automationStatus(config: AutomationConfig | null, strategies: Pick<StrategyInfo, 'id'>[] | null): AutomationStatus | null {
  if (!config || !strategies) return null;
  const on = config.enabled;
  if (strategies.length === 0) return { on, detail: 'no strategies yet, nothing trades' };
  const active = strategies.filter((s) => config.strategies[s.id]?.active).length;
  if (active === 0) return { on, detail: 'no strategy active' };
  return { on, detail: `${active} strateg${active === 1 ? 'y' : 'ies'} active` };
}

export const AutomationStatusLabel: React.FC<{ status: AutomationStatus }> = ({ status }) => (
  <>
    <Badge tone={status.on ? Tone.Positive : Tone.Negative} label={`Algo Trading ${status.on ? 'on' : 'off'}`}>{status.on ? 'On' : 'Off'}</Badge>
    {status.detail}
  </>
);

const Automation: React.FC = () => {
  const navigate = useNavigate();
  const [config, setConfig] = useState<AutomationConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const { strategies, error: strategiesError } = useStrategies();
  // Opens on today's trades; From / To fetches any other range.
  const [range, setRange] = useState<DateRange>(() => ({ from: marketDate(), to: marketDate() }));
  const [trades, setTrades] = useState<AutoTrade[]>([]);
  const [tradesLoading, setTradesLoading] = useState(true);
  const [tradesError, setTradesError] = useState<string | null>(null);
  const [openOrders, setOpenOrders] = useState<PaperOrder[]>([]);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [modifying, setModifying] = useState<PaperOrder | null>(null);
  // Bumped after a modify, which may have filled the order and moved its trade on.
  const [reloads, setReloads] = useState(0);
  const { toasts, showToast } = useToasts();
  const waitingOrders = useMemo(() => waitingOrdersByTrade(openOrders), [openOrders]);
  const prices = useLastPrices('algo-trading', [...waitingOrders.values()]);
  const problem = rangeProblem(range.from, range.to);
  const status = automationStatus(config, strategies);

  useEffect(() => {
    const controller = new AbortController();
    fetchAutomationConfig(controller.signal)
      .then(setConfig)
      .catch((err) => { if (!isAbortError(err)) setConfigError(errorText(err, 'Could not load the settings')); });
    return () => controller.abort();
  }, []);

  // Fetch exactly the range picked, shortly after the last change to it.
  useEffect(() => {
    if (problem) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setTradesLoading(true);
      setTradesError(null);
      fetchAutoTrades(range, controller.signal)
        .then(setTrades)
        .catch((err) => { if (!isAbortError(err)) setTradesError(errorText(err, 'Could not load automated trades')); })
        .finally(() => { if (!controller.signal.aborted) setTradesLoading(false); });
    }, FETCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [range, problem, reloads]);

  // The open orders, for the trades still waiting on their entry order.
  useEffect(() => {
    const controller = new AbortController();
    fetchOpenOrders(controller.signal)
      .then((orders) => { setOpenOrders(orders); setOrdersError(null); })
      .catch((err) => { if (!isAbortError(err)) setOrdersError(errorText(err, 'Could not load the waiting entry orders')); });
    return () => controller.abort();
  }, [reloads]);

  return (
    <div className="automation automation--trades">
      <header className="automation-header">
        <h1 className="automation-header__title">Algo Trading</h1>
        <span className="automation-header__status">
          {configError || strategiesError ? 'Settings could not be loaded' : <ShimmerText loading={status === null} width="12em">{status && <AutomationStatusLabel status={status} />}</ShimmerText>}
        </span>
      </header>

      <AutoTradesTable
        trades={trades}
        loading={tradesLoading && !problem}
        error={problem ?? tradesError ?? ordersError}
        waitingOrders={waitingOrders}
        onModify={setModifying}
        controls={(
          <div className="automation-section__actions">
            <DateRangePicker range={range} onChange={setRange} />
            <IconButton
              icon={<AnalyticsIcon size={18} />}
              label="Win/Loss Patterns"
              onClick={() => navigate(`/analytics?tab=${AnalyticsTab.WinLoss}`)}
            />
            <IconButton
              icon={<SettingsIcon size={18} />}
              label="Trading Strategies"
              onClick={() => navigate('/automation/settings')}
            />
          </div>
        )}
      />

      {modifying && (
        <ModifyOrderModal
          key={modifying.id}
          order={modifying}
          lastPrice={prices.get(modifying.instrumentToken)}
          onClose={() => setModifying(null)}
          onModified={() => setReloads((n) => n + 1)}
          onToast={showToast}
        />
      )}
      <ToastStack toasts={toasts} />
    </div>
  );
};

export default Automation;