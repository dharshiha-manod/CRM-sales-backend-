/* eslint-disable @typescript-eslint/no-explicit-any */
// FILE: admin/src/components/TextileReportsPage.tsx
// Textile: Customer outstanding (with "Send reminder"), GST sales register and HSN summary. All three can be downloaded as CSV.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useIndustryScope } from '../industry/useIndustryScope';

type Row = Record<string, any>;
type Tab = 'outstanding' | 'gst' | 'hsn';
const msgOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const money = (v: unknown) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(v ?? 0));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const BORDER = 'var(--border, #e5e2dc)';
const th: React.CSSProperties = { textAlign: 'left', fontSize: 11, fontWeight: 600, letterSpacing: 0.5, textTransform: 'uppercase', padding: '10px 12px', color: 'var(--text-muted, #6b6b6b)', background: 'rgba(0,0,0,.025)', borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '10px 12px', fontSize: 14, borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap' };
const num: React.CSSProperties = { ...td, textAlign: 'right' };
const input: React.CSSProperties = { padding: '6px 8px', borderRadius: 8, border: `1px solid ${BORDER}`, fontSize: 13 };

function downloadCsv(name: string, headers: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const text = [headers, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\ufeff${text}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

export function TextileReportsPage() {
  const { activeIndustryTypeId: it } = useIndustryScope();
  const [tab, setTab] = useState<Tab>('outstanding');
  const [from, setFrom] = useState(() => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 2)).slice(0, 8) + '01'; });
  const [to, setTo] = useState(() => iso(new Date()));
  const [dues, setDues] = useState<{ rows: Row[]; by_client: Row[]; totals: Row } | null>(null);
  const [gst, setGst] = useState<Row | null>(null);
  const [hsn, setHsn] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!it) return;
    setLoading(true); setError('');
    const q = `industryTypeId=${encodeURIComponent(it)}`;
    const r = `${q}&from=${from}&to=${to}`;
    try {
      if (tab === 'outstanding') setDues((await api<{ data: any }>(`/textile/customer-outstanding?${q}`)).data);
      if (tab === 'gst') setGst((await api<{ data: Row }>(`/textile/reports/gst-sales-register?${r}`)).data);
      if (tab === 'hsn') setHsn((await api<{ data: Row }>(`/textile/reports/hsn-summary?${r}`)).data);
    } catch (e) { setError(msgOf(e)); } finally { setLoading(false); }
  }, [it, tab, from, to]);
  useEffect(() => { void load(); }, [load]);

  async function remind(d: Row) {
    setBusyId(d.invoice_id); setError(''); setMessage('');
    try {
      const res = await api<{ data: { sent_to: string[] } }>(`/textile/customer-outstanding/${d.invoice_id}/remind`, { method: 'POST', body: JSON.stringify({ industryTypeId: it }) });
      setMessage(`Reminder sent to ${res.data.sent_to.join(', ')}.`);
    } catch (e) { setError(msgOf(e)); } finally { setBusyId(''); }
  }

  const tabBtn = (id: Tab, label: string) => (
    <button type="button" className={tab === id ? 'primary-action' : 'quiet-button'} onClick={() => { setTab(id); setMessage(''); }}>{label}</button>
  );
  const dateBar = useMemo(() => (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
      <label>From <input type="date" style={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>To <input type="date" style={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
    </span>
  ), [from, to]);

  return (
    <section style={{ padding: 24 }}>
      <h2 style={{ margin: 0 }}>Reports &amp; outstanding</h2>
      <p style={{ color: 'var(--text-muted, #6b6b6b)', marginTop: 4 }}>Who owes you money, and your GST sales data for filing.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '14px 0' }}>
        {tabBtn('outstanding', 'Customer outstanding')}{tabBtn('gst', 'GST sales register')}{tabBtn('hsn', 'HSN summary')}
        {tab !== 'outstanding' && <span style={{ marginLeft: 'auto' }}>{dateBar}</span>}
      </div>
      {error && <p role="alert" style={{ color: '#b3261e' }}>{error}</p>}
      {message && <p role="status" style={{ color: '#1f6f4a' }}>{message}</p>}
      {loading && <p>Loading…</p>}

      {tab === 'outstanding' && dues && (
        <>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', margin: '8px 0 14px' }}>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>TOTAL OUTSTANDING</div><strong style={{ fontSize: 22 }}>{money(dues.totals.open)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>OVERDUE</div><strong style={{ fontSize: 22, color: '#b3261e' }}>{money(dues.totals.overdue)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>OPEN INVOICES</div><strong style={{ fontSize: 22 }}>{dues.totals.invoices}</strong></div>
            <button type="button" className="quiet-button" style={{ marginLeft: 'auto' }} onClick={() => downloadCsv('customer-outstanding.csv', ['Client', 'Invoice', 'Invoice date', 'Due date', 'Total', 'Open', 'Days overdue', 'Status'], dues.rows.map((d) => [d.client_name, d.invoice_number, d.invoice_date, d.due_date, d.total, d.open, Math.max(0, d.days_overdue), d.status]))}>Download CSV</button>
          </div>
          <h3 style={{ margin: '8px 0' }}>Ageing by customer</h3>
          <div style={{ overflowX: 'auto', border: `1px solid ${BORDER}`, borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Customer</th><th style={th}>Invoices</th><th style={th}>Not due</th><th style={th}>1-30 days</th><th style={th}>31-60 days</th><th style={th}>60+ days</th><th style={th}>Total</th></tr></thead>
              <tbody>{dues.by_client.map((c) => (
                <tr key={c.client_id}><td style={td}>{c.client_name}</td><td style={num}>{c.invoices}</td><td style={num}>{money(c.not_due)}</td><td style={num}>{money(c.overdue_1_30)}</td><td style={num}>{money(c.overdue_31_60)}</td><td style={{ ...num, color: c.overdue_60_plus > 0 ? '#b3261e' : undefined }}>{money(c.overdue_60_plus)}</td><td style={{ ...num, fontWeight: 700 }}>{money(c.open)}</td></tr>
              ))}{!dues.by_client.length && <tr><td style={td} colSpan={7}>Nothing outstanding. All invoices are paid.</td></tr>}</tbody>
            </table>
          </div>
          <h3 style={{ margin: '18px 0 8px' }}>Open invoices</h3>
          <div style={{ overflowX: 'auto', border: `1px solid ${BORDER}`, borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Invoice</th><th style={th}>Customer</th><th style={th}>Due date</th><th style={th}>Total</th><th style={th}>Open</th><th style={th}>Status</th><th style={th} /></tr></thead>
              <tbody>{dues.rows.map((d) => (
                <tr key={d.invoice_id}>
                  <td style={td}>{d.invoice_number}</td><td style={td}>{d.client_name}</td><td style={td}>{d.due_date}</td><td style={num}>{money(d.total)}</td><td style={{ ...num, fontWeight: 700 }}>{money(d.open)}</td>
                  <td style={{ ...td, color: d.days_overdue > 0 ? '#b3261e' : undefined }}>{d.status}{d.days_overdue > 0 ? ` · ${d.days_overdue} d` : ''}</td>
                  <td style={td}><button type="button" className="quiet-button" disabled={busyId === d.invoice_id || (!d.email && !d.phone)} title={!d.email && !d.phone ? 'No email or phone saved for this client' : 'Email / WhatsApp a payment reminder now'} onClick={() => void remind(d)}>{busyId === d.invoice_id ? 'Sending…' : 'Send reminder'}</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'gst' && gst && (
        <>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', margin: '8px 0 14px' }}>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>NET TAXABLE</div><strong style={{ fontSize: 20 }}>{money(gst.totals.taxable)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>CGST</div><strong style={{ fontSize: 20 }}>{money(gst.totals.cgst)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>SGST</div><strong style={{ fontSize: 20 }}>{money(gst.totals.sgst)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>IGST</div><strong style={{ fontSize: 20 }}>{money(gst.totals.igst)}</strong></div>
            <div><div style={{ fontSize: 12, color: '#6b6b6b' }}>NET TOTAL</div><strong style={{ fontSize: 20 }}>{money(gst.totals.total)}</strong></div>
            <button type="button" className="quiet-button" style={{ marginLeft: 'auto' }} onClick={() => downloadCsv(`gst-sales-register-${from}-to-${to}.csv`, ['Type', 'Number', 'Date', 'Customer', 'GSTIN', 'Place of supply', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'],
              [...gst.invoices.map((i: Row) => ['Invoice', i.invoice_number, i.date, i.client_name, i.gstin, i.place_of_supply, i.taxable, i.cgst, i.sgst, i.igst, i.total]),
                ...gst.credit_notes.map((n: Row) => ['Credit note', n.note_number, n.date, n.client_name, n.gstin, '', -n.taxable, -n.cgst, -n.sgst, -n.igst, -n.total])])}>Download CSV</button>
          </div>
          <div style={{ overflowX: 'auto', border: `1px solid ${BORDER}`, borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Invoice</th><th style={th}>Date</th><th style={th}>Customer</th><th style={th}>GSTIN</th><th style={th}>Taxable</th><th style={th}>CGST</th><th style={th}>SGST</th><th style={th}>IGST</th><th style={th}>Total</th></tr></thead>
              <tbody>
                {gst.invoices.map((i: Row) => <tr key={i.invoice_number}><td style={td}>{i.invoice_number}</td><td style={td}>{i.date}</td><td style={td}>{i.client_name}</td><td style={td}>{i.gstin || '-'}</td><td style={num}>{money(i.taxable)}</td><td style={num}>{money(i.cgst)}</td><td style={num}>{money(i.sgst)}</td><td style={num}>{money(i.igst)}</td><td style={num}>{money(i.total)}</td></tr>)}
                {gst.credit_notes.map((n: Row) => <tr key={n.note_number} style={{ background: 'rgba(179,38,30,.05)' }}><td style={td}>{n.note_number} (credit note)</td><td style={td}>{n.date}</td><td style={td}>{n.client_name}</td><td style={td}>{n.gstin || '-'}</td><td style={num}>-{money(n.taxable)}</td><td style={num}>-{money(n.cgst)}</td><td style={num}>-{money(n.sgst)}</td><td style={num}>-{money(n.igst)}</td><td style={num}>-{money(n.total)}</td></tr>)}
                {!gst.invoices.length && !gst.credit_notes.length && <tr><td style={td} colSpan={9}>No invoices in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'hsn' && hsn && (
        <>
          <div style={{ display: 'flex', margin: '8px 0 14px' }}>
            <button type="button" className="quiet-button" style={{ marginLeft: 'auto' }} onClick={() => downloadCsv(`hsn-summary-${from}-to-${to}.csv`, ['HSN', 'GST %', 'Quantity (m)', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total tax'], hsn.rows.map((r: Row) => [r.hsn_code, r.gst_percent, r.quantity, r.taxable, r.cgst, r.sgst, r.igst, r.total_tax]))}>Download CSV</button>
          </div>
          <div style={{ overflowX: 'auto', border: `1px solid ${BORDER}`, borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>HSN</th><th style={th}>GST %</th><th style={th}>Qty (m)</th><th style={th}>Taxable</th><th style={th}>CGST</th><th style={th}>SGST</th><th style={th}>IGST</th><th style={th}>Total tax</th></tr></thead>
              <tbody>{hsn.rows.map((r: Row) => <tr key={`${r.hsn_code}-${r.gst_percent}`}><td style={td}>{r.hsn_code}</td><td style={num}>{r.gst_percent}%</td><td style={num}>{r.quantity}</td><td style={num}>{money(r.taxable)}</td><td style={num}>{money(r.cgst)}</td><td style={num}>{money(r.sgst)}</td><td style={num}>{money(r.igst)}</td><td style={num}>{money(r.total_tax)}</td></tr>)}
                {!hsn.rows.length && <tr><td style={td} colSpan={8}>No invoices in this period.</td></tr>}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}