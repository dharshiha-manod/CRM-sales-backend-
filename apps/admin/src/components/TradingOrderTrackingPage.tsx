// FILE: admin/src/components/TradingOrderTrackingPage.tsx
// Read-only "Order & Shipment Tracking" dashboard for the Trading industry.
//
// It writes nothing. It reads the same Trading resources every other
// Trading page already uses (via loadTradingTables in lib/tradingChain.ts,
// which is industry-scoped and cached for 30s) and joins them in the
// browser:
//
//   Sales Order -> Shipment(s) -> Logistics -> Customer Invoice -> Payment
//
// Tracking data is whatever users entered on those pages (manual). When
// carrier / GPS integration is added later, this page needs no change: it
// will simply read the fresher status the integration writes.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIndustryScope } from '../industry/useIndustryScope';
import { kpiClick } from '../lib/kpiClick';
import { buildChain, chainStatus, loadTradingTables, num } from '../lib/tradingChain';
import type { ChainRow, ChainTables } from '../lib/tradingChain';
import './MasterDataPages.css';
import './TradingOrderTrackingPage.css';

const REFRESH_MS = 60_000;

const str = (v: unknown): string => (v == null ? '' : String(v));
const eq = (a: unknown, b: unknown): boolean => str(b) !== '' && str(a) === str(b);
const day = (v: unknown): string => str(v).slice(0, 10);
const today = (): string => new Date().toISOString().slice(0, 10);
const fmtDate = (v: unknown): string => {
  const d = day(v);
  if (!d) return '—';
  const date = new Date(`${d}T00:00:00`);
  return Number.isNaN(date.getTime()) ? d : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};
const money = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

// ---- Delivery state, derived from shipment statuses + dates --------------
const MOVING = ['Dispatched', 'In Transit', 'At Destination', 'Out for Delivery'];
const CLOSED_ORDER = ['Completed', 'Cancelled'];

type DeliveryState = 'Not shipped' | 'Planned' | 'In transit' | 'Delayed' | 'Delivered' | 'Cancelled';
const STATE_ORDER: DeliveryState[] = ['Not shipped', 'Planned', 'In transit', 'Delayed', 'Delivered', 'Cancelled'];
const STATE_TONE: Record<DeliveryState, string> = {
  'Not shipped': 'muted',
  Planned: 'blue',
  'In transit': 'amber',
  Delayed: 'red',
  Delivered: 'green',
  Cancelled: 'muted',
};

type PaymentState = 'Not invoiced' | 'Unpaid' | 'Part paid' | 'Paid';
const PAY_TONE: Record<PaymentState, string> = { 'Not invoiced': 'muted', Unpaid: 'red', 'Part paid': 'amber', Paid: 'green' };

interface TrackedOrder {
  key: string;
  order: ChainRow;
  deal?: ChainRow;
  shipments: ChainRow[];
  ship?: ChainRow; // the shipment the row summary is based on
  logistics: ChainRow[];
  invoices: ChainRow[];
  state: DeliveryState;
  expected: string;
  actual: string;
  daysLate: number;
  payment: PaymentState;
  invoiced: number;
  paid: number;
  balance: number;
  collected: number | null;
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00`).getTime();
  const b = new Date(`${toIso}T00:00:00`).getTime();
  return Math.round((b - a) / 86_400_000);
}

function buildRows(t: ChainTables): TrackedOrder[] {
  const now = today();
  return t.orders.map((order, idx) => {
    const orderNo = str(order.order_number);
    const dealNo = str(order.deal_number);
    const deal = dealNo ? t.deals.find((d) => eq(d.deal_number, dealNo)) : undefined;

    const shipments = t.shipments
      .filter((s) => eq(s.order_number, orderNo) || eq(s.shipment_number, order.shipment_number) || eq(s.deal_number, dealNo))
      .sort((a, b) => day(b.shipment_date).localeCompare(day(a.shipment_date)));
    const shipNos = new Set(shipments.map((s) => str(s.shipment_number)).filter(Boolean));
    const logistics = t.logistics.filter((l) => shipNos.has(str(l.shipment_number)));
    const invoices = t.customerInvoices.filter((i) => shipNos.has(str(i.shipment_number)) || eq(i.deal_number, dealNo));

    // Summary shipment: prefer one that is not finished yet, else the newest.
    const ship = shipments.find((s) => !['Delivered', 'Cancelled'].includes(str(s.status))) ?? shipments[0];

    const live = shipments.filter((s) => str(s.status) !== 'Cancelled');
    const expected = day(ship?.expected_delivery_date) || day(order.expected_delivery_date);
    const actual = day(ship?.actual_delivery_date);

    let state: DeliveryState;
    if (str(order.status) === 'Cancelled') state = 'Cancelled';
    else if (!live.length) state = 'Not shipped';
    else if (live.every((s) => str(s.status) === 'Delivered')) state = 'Delivered';
    else {
      const anyDelayed = live.some((s) => str(s.status) === 'Delayed');
      const overdue = Boolean(expected) && expected < now && str(order.status) !== 'Completed';
      if (anyDelayed || overdue) state = 'Delayed';
      else if (live.some((s) => MOVING.includes(str(s.status)))) state = 'In transit';
      else state = 'Planned';
    }

    const daysLate = state === 'Delayed' && expected ? Math.max(0, daysBetween(expected, now)) : 0;

    const invoiced = invoices.reduce((s, i) => s + (num(i.total_amount) ?? 0), 0);
    const paid = invoices.reduce((s, i) => s + (num(i.paid_amount) ?? 0), 0);
    const balance = invoices.reduce((s, i) => s + (num(i.balance_amount) ?? Math.max(0, (num(i.total_amount) ?? 0) - (num(i.paid_amount) ?? 0))), 0);

    // Payment status uses the SAME rule as every other Trading page (chainStatus): Paid when Trade Finance,
    // Collections or the customer invoices say so. Reading only the invoices disagreed with Collections.
    const chain = buildChain(t, { deal_number: dealNo || undefined, order_number: orderNo || undefined });
    const cs = chainStatus(chain);
    const collected = cs.collectedAmount;
    let payment: PaymentState = 'Not invoiced';
    if (cs.paid) payment = 'Paid';
    else if (cs.paymentStatus === 'Partially Paid') payment = 'Part paid';
    else if (invoices.length || chain.finance.length) payment = 'Unpaid';

    return { key: str(order.id) || `${orderNo}-${idx}`, order, deal, shipments, ship, logistics, invoices, state, expected, actual, daysLate, payment, invoiced, paid, balance, collected };
  });
}

// ---- Small UI pieces ----------------------------------------------------
function Pill({ tone, children }: { tone: string; children: string }) {
  return <span className={`tot-pill tot-pill-${tone}`}>{children}</span>;
}

function BarList({ title, data }: { title: string; data: { label: string; value: number; tone: string }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="tot-card">
      <h3>{title}</h3>
      {data.every((d) => d.value === 0) ? <p className="tot-empty">No data yet.</p> : (
        <ul className="tot-bars">
          {data.map((d) => (
            <li key={d.label}>
              <span className="tot-bar-label">{d.label}</span>
              <span className="tot-bar-track"><span className={`tot-bar-fill tot-fill-${d.tone}`} style={{ width: `${(d.value / max) * 100}%` }} /></span>
              <span className="tot-bar-value">{d.value}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Which KPI card is selected. Each one maps to a row filter, so the table below
// always shows exactly the orders behind the number on the card.
type KpiKey = 'all' | 'open' | 'transit' | 'delivered' | 'delayed' | 'ontime' | 'awaiting';
const KPI_LABEL: Record<Exclude<KpiKey, 'all'>, string> = {
  open: 'Open orders',
  transit: 'In transit',
  delivered: 'Delivered',
  delayed: 'Delayed',
  ontime: 'Delivered on time',
  awaiting: 'Awaiting payment',
};
const KPI_TEST: Record<Exclude<KpiKey, 'all'>, (r: TrackedOrder) => boolean> = {
  open: (r) => !CLOSED_ORDER.includes(str(r.order.status)),
  transit: (r) => r.state === 'In transit',
  delivered: (r) => r.state === 'Delivered',
  delayed: (r) => r.state === 'Delayed',
  ontime: (r) => r.state === 'Delivered' && Boolean(r.actual) && Boolean(r.expected) && r.actual <= r.expected,
  awaiting: (r) => r.payment === 'Unpaid' || r.payment === 'Part paid',
};

interface Step { label: string; status: string; date: string; detail?: string; done: boolean; current?: boolean }

function stepsFor(r: TrackedOrder): Step[] {
  const o = r.order;
  const steps: Step[] = [];
  if (r.deal) steps.push({ label: `Deal ${str(r.deal.deal_number)}`, status: str(r.deal.status), date: fmtDate(r.deal.deal_date), done: true });
  steps.push({ label: `Order ${str(o.order_number)}`, status: str(o.status) || '—', date: fmtDate(o.order_date), done: true });

  if (!r.shipments.length) {
    steps.push({ label: 'Shipment', status: 'Not created yet', date: '—', done: false, current: true });
  } else {
    for (const s of r.shipments) {
      const st = str(s.status);
      steps.push({
        label: `Shipment ${str(s.shipment_number)}`,
        status: st || '—',
        date: fmtDate(s.shipment_date),
        detail: [str(s.transporter), str(s.tracking_number) && `Track #${str(s.tracking_number)}`, str(s.vehicle_container_number)].filter(Boolean).join(' · '),
        done: st !== '' && st !== 'Planned',
        current: MOVING.includes(st) || st === 'Delayed',
      });
      for (const l of r.logistics.filter((x) => eq(x.shipment_number, s.shipment_number))) {
        steps.push({
          label: `Logistics ${str(l.logistics_number)}`,
          status: str(l.status) || '—',
          date: fmtDate(l.actual_departure_date || l.pickup_date || l.estimated_departure_date),
          detail: [str(l.current_location) && `At ${str(l.current_location)}`, str(l.estimated_arrival_date) && `ETA ${fmtDate(l.estimated_arrival_date)}`, str(l.driver_contact)].filter(Boolean).join(' · '),
          done: Boolean(l.actual_departure_date || l.actual_delivery_date),
        });
      }
    }
  }

  steps.push({
    label: 'Delivery',
    status: r.state === 'Delivered' ? 'Delivered' : r.state === 'Delayed' ? `Delayed ${r.daysLate ? `${r.daysLate}d` : ''}`.trim() : 'Pending',
    date: r.actual ? fmtDate(r.actual) : `Expected ${fmtDate(r.expected)}`,
    done: r.state === 'Delivered',
  });
  steps.push({
    label: r.invoices.length ? `Invoice ${r.invoices.map((i) => str(i.invoice_number)).filter(Boolean).join(', ')}` : 'Invoice',
    status: r.invoices.length ? `${money(r.invoiced)} billed` : 'Not invoiced',
    date: r.invoices.length ? fmtDate(r.invoices[0].invoice_date) : '—',
    done: r.invoices.length > 0,
  });
  steps.push({
    label: 'Payment',
    status: r.payment,
    date: [
      r.invoices.length ? `Billed ${money(r.invoiced)}` : '',
      r.collected != null ? `Collected ${money(r.collected)}` : '',
      r.invoices.length ? `Invoice balance ${money(r.balance)}` : '',
    ].filter(Boolean).join(' · ') || '—',
    done: r.payment === 'Paid',
  });

  // Only one step is "current": the first one that is not done.
  const firstPending = steps.findIndex((s) => !s.done);
  return steps.map((s, i) => ({ ...s, current: i === firstPending }));
}

function Timeline({ row }: { row: TrackedOrder }) {
  const steps = stepsFor(row);
  return (
    <div className="tot-timeline-wrap">
      <ol className="tot-timeline">
        {steps.map((s, i) => (
          <li key={`${s.label}-${i}`} className={`${s.done ? 'done' : ''} ${s.current ? 'current' : ''}`}>
            <span className="tot-dot" aria-hidden="true">{s.done ? '✓' : ''}</span>
            <div>
              <strong>{s.label}</strong>
              <span className="tot-step-status">{s.status}</span>
              <small>{s.date}</small>
              {s.detail && <small>{s.detail}</small>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---- Page ---------------------------------------------------------------
export function TradingOrderTrackingPage() {
  const { activeIndustryTypeId } = useIndustryScope();
  const [tables, setTables] = useState<ChainTables | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | DeliveryState>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [kpiFilter, setKpiFilter] = useState<KpiKey>('all');
  const tableRef = useRef<HTMLDivElement>(null);

  /** Click a KPI card: filter the table to it (click again to clear) and scroll down to the table. */
  const pickKpi = (key: Exclude<KpiKey, 'all'>) => {
    const next = kpiFilter === key ? 'all' : key;
    setKpiFilter(next);
    setStateFilter('all');
    setSearch('');
    setOpenKey(null);
    if (next !== 'all') window.setTimeout(() => tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const load = useCallback(async (force: boolean) => {
    if (!activeIndustryTypeId) return; // never fetch un-scoped data
    setLoading(true);
    try {
      setTables(await loadTradingTables(activeIndustryTypeId, force));
      setUpdatedAt(new Date());
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeIndustryTypeId]);

  useEffect(() => {
    if (!activeIndustryTypeId) { setTables(null); return undefined; }
    void load(false);
    const timer = window.setInterval(() => void load(true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [activeIndustryTypeId, load]);

  const rows = useMemo(() => (tables ? buildRows(tables) : []), [tables]);

  const kpis = useMemo(() => {
    const open = rows.filter((r) => !CLOSED_ORDER.includes(str(r.order.status))).length;
    const count = (s: DeliveryState) => rows.filter((r) => r.state === s).length;
    const done = rows.filter((r) => r.state === 'Delivered' && r.actual && r.expected);
    const onTime = done.filter((r) => r.actual <= r.expected).length;
    return {
      open,
      inTransit: count('In transit'),
      delivered: count('Delivered'),
      delayed: count('Delayed'),
      onTimePct: done.length ? `${Math.round((onTime / done.length) * 100)}%` : '—',
      awaitingPayment: rows.filter((r) => r.payment === 'Unpaid' || r.payment === 'Part paid').length,
    };
  }, [rows]);

  const stateBars = useMemo(
    () => STATE_ORDER.map((s) => ({ label: s, value: rows.filter((r) => r.state === s).length, tone: STATE_TONE[s] })),
    [rows],
  );
  const orderBars = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(str(r.order.status) || 'No status', (counts.get(str(r.order.status) || 'No status') ?? 0) + 1);
    return [...counts.entries()].map(([label, value]) => ({ label, value, tone: label === 'Completed' ? 'green' : label === 'Cancelled' ? 'muted' : 'blue' }));
  }, [rows]);

  const delayed = useMemo(() => rows.filter((r) => r.state === 'Delayed').sort((a, b) => b.daysLate - a.daysLate), [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (kpiFilter !== 'all' && !KPI_TEST[kpiFilter](r)) return false;
      if (stateFilter !== 'all' && r.state !== stateFilter) return false;
      if (!q) return true;
      const hay = [
        r.order.order_number, r.order.deal_number, r.order.customer_name, r.order.product_name,
        ...r.shipments.flatMap((s) => [s.shipment_number, s.tracking_number, s.transporter, s.vehicle_container_number]),
        ...r.invoices.map((i) => i.invoice_number),
      ].map((v) => str(v).toLowerCase()).join(' ');
      return hay.includes(q);
    });
  }, [rows, search, stateFilter, kpiFilter]);

  return (
    <section className="page-panel master-page tot-page">
      <div className="page-panel-heading">
        <div>
          <h2>Order &amp; shipment tracking</h2>
          <p className="tot-sub">
            Sales order → shipment → logistics → delivery → invoice → payment, in one view.
            {updatedAt && ` Updated ${updatedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.`}
          </p>
        </div>
        <div className="master-actions">
          <button type="button" className="quiet-button" onClick={() => void load(true)} disabled={loading || !activeIndustryTypeId}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <p className="error-message">{error}</p>}

      <div className="kpi-grid" style={{ ['--kpi-count' as string]: 6 }}>
        <div className="kpi-card" data-tone="ink" {...kpiClick(kpiFilter === 'open', () => pickKpi('open'))}><div className="kpi-icon kpi-icon-ink">🧾</div><div><span>Open orders</span><strong>{kpis.open}</strong></div></div>
        <div className="kpi-card" data-tone="amber" {...kpiClick(kpiFilter === 'transit', () => pickKpi('transit'))}><div className="kpi-icon kpi-icon-amber">↗</div><div><span>In transit</span><strong>{kpis.inTransit}</strong></div></div>
        <div className="kpi-card" data-tone="green" {...kpiClick(kpiFilter === 'delivered', () => pickKpi('delivered'))}><div className="kpi-icon kpi-icon-green">✔</div><div><span>Delivered</span><strong>{kpis.delivered}</strong></div></div>
        <div className="kpi-card" data-tone="red" {...kpiClick(kpiFilter === 'delayed', () => pickKpi('delayed'))}><div className="kpi-icon kpi-icon-red">⚠</div><div><span>Delayed</span><strong>{kpis.delayed}</strong></div></div>
        <div className="kpi-card" data-tone="blue" {...kpiClick(kpiFilter === 'ontime', () => pickKpi('ontime'))}><div className="kpi-icon kpi-icon-blue">⏱</div><div><span>On-time delivery</span><strong>{kpis.onTimePct}</strong></div></div>
        <div className="kpi-card" data-tone="amber" {...kpiClick(kpiFilter === 'awaiting', () => pickKpi('awaiting'))}><div className="kpi-icon kpi-icon-amber">₹</div><div><span>Awaiting payment</span><strong>{kpis.awaitingPayment}</strong></div></div>
      </div>

      <div className="tot-grid-2">
        <BarList title="Orders by delivery status" data={stateBars} />
        <BarList title="Orders by order status" data={orderBars} />
      </div>

      <div className="tot-card">
        <h3>Delayed / overdue ({delayed.length})</h3>
        {delayed.length === 0 ? <p className="tot-empty">Nothing is delayed right now.</p> : (
          <div className="data-table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Customer</th><th>Shipment</th><th>Expected</th><th>Days late</th><th>Current location</th></tr></thead>
              <tbody>
                {delayed.map((r) => (
                  <tr key={r.key} className="tot-click" onClick={() => { setKpiFilter('delayed'); setStateFilter('all'); setSearch(''); setOpenKey(r.key); tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                    <td>{str(r.order.order_number)}</td>
                    <td>{str(r.order.customer_name) || '—'}</td>
                    <td>{str(r.ship?.shipment_number) || '—'}</td>
                    <td>{fmtDate(r.expected)}</td>
                    <td><strong className="tot-late">{r.daysLate}</strong></td>
                    <td>{str(r.logistics.find((l) => str(l.current_location))?.current_location) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="tot-card" ref={tableRef}>
        <div className="tot-filters">
          <h3>{kpiFilter === 'all' ? 'All orders' : KPI_LABEL[kpiFilter]} ({filtered.length})</h3>
          {kpiFilter !== 'all' && (
            <button type="button" className="quiet-button" onClick={() => setKpiFilter('all')}>Clear filter ✕</button>
          )}
          <input type="search" placeholder="Search order, deal, customer, shipment, tracking no…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={stateFilter} onChange={(e) => { setStateFilter(e.target.value as 'all' | DeliveryState); setKpiFilter('all'); }} aria-label="Delivery status">
            <option value="all">All delivery status</option>
            {STATE_ORDER.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>

        {!activeIndustryTypeId || (loading && !tables) ? <p className="tot-empty">Loading…</p> : filtered.length === 0 ? (
          <p className="tot-empty">{rows.length ? 'No orders match the filter.' : 'No sales orders yet. Confirm a deal to create one.'}</p>
        ) : (
          <div className="data-table-wrap">
            <table>
              <thead>
                <tr><th /><th>Order</th><th>Customer</th><th>Product</th><th>Order status</th><th>Shipment</th><th>Delivery</th><th>Tracking / carrier</th><th>Expected</th><th>Delivered</th><th>Payment</th></tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const open = openKey === r.key;
                  return (
                    <Fragment key={r.key}>
                      <tr className="tot-click" onClick={() => setOpenKey(open ? null : r.key)}>
                        <td className="tot-caret">{open ? '▾' : '▸'}</td>
                        <td><strong>{str(r.order.order_number)}</strong><small className="tot-block">{str(r.order.deal_number)}</small></td>
                        <td>{str(r.order.customer_name) || '—'}</td>
                        <td>{str(r.order.product_name) || '—'}{str(r.order.quantity) && <small className="tot-block">{str(r.order.quantity)} {str(r.order.unit)}</small>}</td>
                        <td>{str(r.order.status) || '—'}</td>
                        <td>{str(r.ship?.shipment_number) || '—'}{r.shipments.length > 1 && <small className="tot-block">+{r.shipments.length - 1} more</small>}</td>
                        <td><Pill tone={STATE_TONE[r.state]}>{r.state === 'Delayed' && r.daysLate ? `Delayed ${r.daysLate}d` : r.state}</Pill></td>
                        <td>{str(r.ship?.tracking_number) || '—'}<small className="tot-block">{str(r.ship?.transporter)}</small></td>
                        <td>{fmtDate(r.expected)}</td>
                        <td>{fmtDate(r.actual)}</td>
                        <td><Pill tone={PAY_TONE[r.payment]}>{r.payment}</Pill></td>
                      </tr>
                      {open && (
                        <tr className="tot-detail-row">
                          <td colSpan={11}><Timeline row={r} /></td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}