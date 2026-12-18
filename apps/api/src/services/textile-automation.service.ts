/* eslint-disable @typescript-eslint/no-explicit-any */
// FILE: api/src/services/textile-automation.service.ts
// Textile background automation + the shared logic behind the new Textile endpoints.
import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { AppError } from '../errors/app-error.js';
import { logger } from '../lib/logger.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { addDays, all, bad, diffDays, insertNumbered, num, r2, str, today, type Row } from '../lib/pharma-db.js';
import { supplierBills } from '../lib/textile-finance.js';
import { cutMetresForOrder, cutReserve } from '../lib/textile-roll-ledger.js';
import { rollColourFitsLines, syncProductStockFromRolls } from '../lib/textile-rolls.js';
import { reorderList, qcQueue } from '../routes/textile-automation.routes.js';
import { sendWhatsApp } from './pharma-automation.service.js';

const one = (v: any): any => (Array.isArray(v) ? v[0] : v);
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inr = (v: unknown) => `Rs ${num(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const flag = (name: string, dflt: boolean) => {
  const v = String(process.env[name] ?? '').trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(v)) return true;
  if (['off', 'false', '0', 'no'].includes(v)) return false;
  return dflt;
};
const smtpReady = () => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.MAIL_FROM);
const waReady = () => Boolean(process.env.WHATSAPP_WEBHOOK_URL);
const phoneOf = (c: Row | undefined) => str(c?.phone) || str(c?.mobile) || str(c?.contact_phone) || str(c?.contact_number);
const emailOf = (c: Row | undefined) => str(c?.email) || str(c?.contact_email);
const validEmail = (s: string) => /^\S+@\S+\.\S+$/.test(s);

/** Feature switches (environment). Customer / mill facing mail is OFF until you switch it on. */
export const textileFlags = () => ({
  reorder: flag('TEXTILE_AUTO_REORDER', true),
  digest: flag('TEXTILE_DIGEST', true),
  sendPo: flag('TEXTILE_AUTO_SEND_PO', false),
  emailInvoice: flag('TEXTILE_AUTO_EMAIL_INVOICE', false),
  reminders: flag('TEXTILE_AUTO_REMINDERS', false),
  allocate: flag('TEXTILE_AUTO_ALLOCATE', false),
});

// ------------------------------------------------------------------ mail
async function deliver(to: string, subject: string, html: string, strict: boolean): Promise<boolean> {
  if (!smtpReady()) {
    if (strict) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email is not configured. Add SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM to the API environment.');
    return false;
  }
  try {
    const t = nodemailer.createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_PORT === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } });
    const res = await t.sendMail({ from: env.MAIL_FROM, to, subject, html });
    if (!res.accepted.length) throw new Error('mail server accepted nobody');
    return true;
  } catch (err) {
    logger.error({ err, to }, 'textile: email failed');
    if (strict) throw new AppError(502, 'EMAIL_DELIVERY_FAILED', 'The email could not be delivered. Check the API log for the mail-server reply.');
    return false;
  }
}

// ------------------------------------------------------------------ idempotency log
async function claim(orgId: string, it: string, key: string, kind: string, detail: Row = {}): Promise<boolean> {
  const { error } = await supabaseAdmin.from('textile_automation_log').insert({ organization_id: orgId, industry_type_id: it, log_key: key, kind, detail });
  if (!error) return true;
  if (error.code === '23505') return false;
  if (error.code === '42P01') throw new Error('textile_automation_log table is missing. Run textile_automation_plus.sql in Supabase.');
  throw error;
}
async function unclaim(orgId: string, key: string) {
  try { await supabaseAdmin.from('textile_automation_log').delete().eq('organization_id', orgId).eq('log_key', key); } catch { /* best effort */ }
}

async function companyOf(orgId: string, it: string): Promise<Row> {
  const { data } = await supabaseAdmin.from('textile_company_profile').select('*').eq('organization_id', orgId).eq('industry_type_id', it).maybeSingle();
  return (data as Row | null) ?? {};
}
const companyName = (c: Row) => str(c.company_name) || 'Our team';

// ------------------------------------------------------------------ scopes
export async function listScopes(): Promise<{ org: string; it: string }[]> {
  const seen = new Map<string, { org: string; it: string }>();
  for (const table of ['textile_company_profile', 'textile_suppliers']) {
    for (let from = 0; from < 50_000; from += 1000) {
      const { data, error } = await supabaseAdmin.from(table).select('organization_id, industry_type_id').order('organization_id').range(from, from + 999);
      if (error) { if ((error as { code?: string }).code !== '42P01') logger.error({ err: error, table }, 'textile scheduler could not list scopes'); break; }
      for (const r of (data ?? []) as Row[]) if (r.industry_type_id) seen.set(`${r.organization_id}:${r.industry_type_id}`, { org: r.organization_id as string, it: r.industry_type_id as string });
      if (!data || data.length < 1000) break;
    }
  }
  return [...seen.values()];
}

// ------------------------------------------------------------------ customer outstanding
export async function customerDues(orgId: string, it: string, includePaid = false): Promise<Row[]> {
  const invs = await all(() => supabaseAdmin.from('textile_invoices').select('id, invoice_number, order_id, client_id, invoice_date, due_date, total_amount, clients(*)')
    .eq('organization_id', orgId).eq('industry_type_id', it).neq('status', 'Cancelled'));
  if (!invs.length) return [];
  const orderIds = [...new Set(invs.map((i) => i.order_id as string))];
  const paid = new Map<string, number>(); const credit = new Map<string, number>(); const back = new Map<string, number>();
  const add = (m: Map<string, number>, k: unknown, v: unknown) => m.set(String(k), r2((m.get(String(k)) ?? 0) + num(v)));
  for (let i = 0; i < orderIds.length; i += 100) {
    const chunk = orderIds.slice(i, i + 100);
    const [c, r, f] = await Promise.all([
      supabaseAdmin.from('sales_collections').select('sale_order_id, amount').eq('organization_id', orgId).in('sale_order_id', chunk),
      supabaseAdmin.from('sales_returns').select('order_id, credit_amount').eq('organization_id', orgId).eq('status', 'approved').in('order_id', chunk),
      supabaseAdmin.from('sales_refunds').select('order_id, amount').eq('organization_id', orgId).in('order_id', chunk),
    ]);
    if (c.error) throw c.error;
    for (const x of (c.data ?? []) as Row[]) add(paid, x.sale_order_id, x.amount);
    if (!r.error) for (const x of (r.data ?? []) as Row[]) add(credit, x.order_id, x.credit_amount);
    if (!f.error) for (const x of (f.data ?? []) as Row[]) add(back, x.order_id, x.amount);
  }
  const t = today();
  const out = invs.map((i) => {
    const cl = one(i.clients) as Row | undefined;
    const total = num(i.total_amount);
    const open = r2(total - (paid.get(i.order_id) ?? 0) - (credit.get(i.order_id) ?? 0) + (back.get(i.order_id) ?? 0));
    const due = String(i.due_date ?? i.invoice_date).slice(0, 10);
    const daysOverdue = diffDays(t, due);
    const status = open <= 0.5 ? 'Paid' : daysOverdue > 0 ? 'Overdue' : daysOverdue === 0 ? 'Due today' : (paid.get(i.order_id) ?? 0) > 0 ? 'Partly paid' : 'Open';
    return {
      invoice_id: i.id, invoice_number: i.invoice_number, order_id: i.order_id, client_id: i.client_id, client_name: cl?.client_name ?? '', phone: phoneOf(cl), email: emailOf(cl),
      invoice_date: String(i.invoice_date).slice(0, 10), due_date: due, total: r2(total), paid: paid.get(i.order_id) ?? 0, credit: credit.get(i.order_id) ?? 0, open: Math.max(0, open),
      days_overdue: daysOverdue, status,
    } as Row;
  });
  return out.filter((x) => includePaid || x.status !== 'Paid').sort((a, b) => b.days_overdue - a.days_overdue);
}

export function dueTotals(rows: Row[]) {
  const sum = (xs: Row[]) => r2(xs.reduce((s, x) => s + num(x.open), 0));
  const by = new Map<string, Row>();
  for (const d of rows) {
    const cur = by.get(String(d.client_id)) ?? { client_id: d.client_id, client_name: d.client_name, phone: d.phone, email: d.email, invoices: 0, open: 0, not_due: 0, overdue_1_30: 0, overdue_31_60: 0, overdue_60_plus: 0 };
    cur.invoices += 1; cur.open = r2(cur.open + num(d.open));
    const k = d.days_overdue <= 0 ? 'not_due' : d.days_overdue <= 30 ? 'overdue_1_30' : d.days_overdue <= 60 ? 'overdue_31_60' : 'overdue_60_plus';
    cur[k] = r2(cur[k] + num(d.open)); by.set(String(d.client_id), cur);
  }
  return {
    totals: { invoices: rows.length, open: sum(rows), overdue: sum(rows.filter((x) => x.days_overdue > 0)), not_due: sum(rows.filter((x) => x.days_overdue <= 0)) },
    by_client: [...by.values()].sort((a, b) => b.open - a.open),
  };
}

const reminderText = (d: Row, company: string) => d.days_overdue > 0
  ? `Dear ${d.client_name}, invoice ${d.invoice_number} for ${inr(d.open)} was due on ${d.due_date} (${d.days_overdue} day(s) ago). Kindly arrange payment. Thank you - ${company}`
  : d.days_overdue === 0 ? `Dear ${d.client_name}, invoice ${d.invoice_number} for ${inr(d.open)} is due today. Thank you - ${company}`
  : `Dear ${d.client_name}, a friendly reminder: invoice ${d.invoice_number} for ${inr(d.open)} is due on ${d.due_date}. Thank you - ${company}`;

async function sendReminderNow(d: Row, company: string, strict: boolean): Promise<boolean> {
  const text = reminderText(d, company);
  let ok = false;
  if (d.email && validEmail(String(d.email))) ok = (await deliver(String(d.email), `Payment reminder: invoice ${d.invoice_number}`, `<div style="font-family:Arial,sans-serif;max-width:620px"><p>${esc(text)}</p></div>`, strict)) || ok;
  if (d.phone && waReady()) ok = (await sendWhatsApp(String(d.phone), text)) || ok;
  return ok;
}

/** Manual "Send reminder" button. */
export async function remindInvoice(orgId: string, it: string, invoiceId: string): Promise<{ sent_to: string[] }> {
  const d = (await customerDues(orgId, it)).find((x) => x.invoice_id === invoiceId);
  if (!d) throw bad('That invoice has nothing outstanding.', 'NOTHING_DUE');
  if (!d.email && !d.phone) throw bad(`${d.client_name} has no email or phone saved. Add one in Clients first.`, 'NO_CONTACT');
  const company = companyName(await companyOf(orgId, it));
  const ok = await sendReminderNow(d, company, true);
  if (!ok) throw new AppError(502, 'REMINDER_NOT_SENT', 'The reminder could not be delivered.');
  return { sent_to: [d.email, d.phone].filter(Boolean).map(String) };
}

async function runReminders(orgId: string, it: string, company: string): Promise<number> {
  if (!smtpReady() && !waReady()) return 0;
  const before = Math.max(0, Number(process.env.TEXTILE_REMIND_BEFORE_DAYS ?? 3));
  const every = Math.max(1, Number(process.env.TEXTILE_REMIND_EVERY_DAYS ?? 7));
  let sent = 0;
  for (const d of await customerDues(orgId, it)) {
    if (d.open <= 0.5 || (!d.email && !d.phone)) continue;
    let bucket: string | null = null;
    if (d.days_overdue === 0) bucket = 'due';
    else if (d.days_overdue < 0 && d.days_overdue >= -before) bucket = 'pre';
    else if (d.days_overdue > 0) bucket = `od${Math.floor((d.days_overdue - 1) / every)}`;
    if (!bucket) continue;
    const key = `rem:${d.invoice_id}:${bucket}`;
    if (!(await claim(orgId, it, key, 'payment-reminder', { invoice: d.invoice_number }))) continue;
    if (await sendReminderNow(d, company, false)) sent += 1; else await unclaim(orgId, key); // not delivered: try again next run
  }
  return sent;
}

// ------------------------------------------------------------------ reorder -> draft POs
async function autoReorder(orgId: string, it: string): Promise<number> {
  const rows = (await reorderList(orgId, it)).filter((r) => r.supplier_id);
  if (!rows.length) return 0;
  const supIds = [...new Set(rows.map((r) => String(r.supplier_id)))];
  const { data: sups, error } = await supabaseAdmin.from('textile_suppliers').select('id, status').eq('organization_id', orgId).eq('industry_type_id', it).in('id', supIds);
  if (error) throw error;
  const active = new Set(((sups ?? []) as Row[]).filter((s) => s.status === 'active').map((s) => String(s.id)));
  const bySupplier = new Map<string, Row[]>();
  for (const r of rows) {
    if (!active.has(String(r.supplier_id))) continue;
    const line = { product_code: r.product_code, product_name: r.product_name, colour: null, quantity: r2(num(r.suggested_quantity)), received_quantity: 0, rate: r2(num(r.rate)), gst_percent: num(r.gst_percent) };
    bySupplier.set(String(r.supplier_id), [...(bySupplier.get(String(r.supplier_id)) ?? []), line]);
  }
  let created = 0;
  for (const [supplierId, lines] of bySupplier) {
    const subtotal = r2(lines.reduce((s, l) => s + num(l.quantity) * num(l.rate), 0));
    const tax = r2(lines.reduce((s, l) => s + (num(l.quantity) * num(l.rate) * num(l.gst_percent)) / 100, 0));
    await insertNumbered('textile_purchase_orders', 'po_number', orgId, `TPO-${new Date().getFullYear()}-`, {
      industry_type_id: it, supplier_id: supplierId, order_date: today(), expected_date: null, tolerance_percent: 0,
      notes: 'Auto-created by daily automation (stock below minimum). Review and place the order.', status: 'Draft', lines, subtotal, tax_amount: tax, total_amount: r2(subtotal + tax), created_by: null,
    });
    created += 1;
  }
  return created;
}

// ------------------------------------------------------------------ PO email to the mill
export async function sendPurchaseOrder(orgId: string, it: string, poId: string, strict: boolean): Promise<{ to: string } | null> {
  const { data, error } = await supabaseAdmin.from('textile_purchase_orders').select('*, textile_suppliers(supplier_name, contact_person, email, phone)')
    .eq('organization_id', orgId).eq('industry_type_id', it).eq('id', poId).maybeSingle();
  if (error) throw error;
  if (!data) throw new AppError(404, 'RECORD_NOT_FOUND', 'Purchase order was not found.');
  const po = data as Row; const sup = one(po.textile_suppliers) as Row | undefined;
  if (po.status === 'Cancelled') throw bad('This purchase order is cancelled.');
  const to = str(sup?.email);
  if (!validEmail(to)) { if (strict) throw bad(`${str(sup?.supplier_name) || 'The supplier'} has no valid email. Add it in Suppliers / Mills first.`, 'NO_CONTACT'); return null; }
  const co = await companyOf(orgId, it);
  const lines = (po.lines ?? []) as Row[];
  const rows = lines.map((l) => `<tr><td>${esc(l.product_name)}${l.product_code ? ` (${esc(l.product_code)})` : ''}</td><td>${esc(l.colour ?? '')}</td><td align="right">${num(l.quantity)} m</td><td align="right">${inr(l.rate)}</td><td align="right">${num(l.gst_percent)}%</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:680px">
    <h2>Purchase Order ${esc(po.po_number)}</h2>
    <p>Dear ${esc(sup?.contact_person || sup?.supplier_name || 'Sir / Madam')},</p>
    <p>${esc(companyName(co))} would like to place the following order.${po.expected_date ? ` Expected delivery: <strong>${esc(String(po.expected_date).slice(0, 10))}</strong>.` : ''}</p>
    <table border="1" cellpadding="6" style="border-collapse:collapse;width:100%"><tr style="background:#f3f4f6"><th align="left">Fabric</th><th align="left">Colour</th><th align="right">Metres</th><th align="right">Rate / m</th><th align="right">GST</th></tr>${rows}</table>
    <p>Subtotal ${inr(po.subtotal)} + GST ${inr(po.tax_amount)} = <strong>${inr(po.total_amount)}</strong></p>
    ${po.notes ? `<p>${esc(po.notes)}</p>` : ''}
    <p>Please confirm by reply. Thank you,<br>${esc(companyName(co))}${co.phone ? `<br>${esc(co.phone)}` : ''}</p></div>`;
  const ok = await deliver(to, `Purchase Order ${po.po_number} from ${companyName(co)}`, html, strict);
  return ok ? { to } : null;
}

async function autoSendPos(orgId: string, it: string): Promise<number> {
  if (!smtpReady()) return 0;
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const pos = await all(() => supabaseAdmin.from('textile_purchase_orders').select('id, po_number').eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'Ordered').gte('created_at', since));
  let sent = 0;
  for (const po of pos) {
    const key = `po:${po.id}`;
    if (!(await claim(orgId, it, key, 'po-email', { po: po.po_number }))) continue;
    try { if (await sendPurchaseOrder(orgId, it, String(po.id), false)) sent += 1; else await unclaim(orgId, key); } catch { await unclaim(orgId, key); }
  }
  return sent;
}

// ------------------------------------------------------------------ invoice email to the customer
export async function sendInvoice(orgId: string, it: string, invoiceId: string, strict: boolean): Promise<{ to: string } | null> {
  const { data, error } = await supabaseAdmin.from('textile_invoices').select('*, clients(*)').eq('organization_id', orgId).eq('industry_type_id', it).eq('id', invoiceId).maybeSingle();
  if (error) throw error;
  if (!data) throw new AppError(404, 'RECORD_NOT_FOUND', 'Invoice was not found.');
  const inv = data as Row; const cl = one(inv.clients) as Row | undefined;
  if (inv.status === 'Cancelled') throw bad('This invoice is cancelled.');
  const to = emailOf(cl);
  if (!validEmail(to)) { if (strict) throw bad(`${str(cl?.client_name) || 'The client'} has no valid email. Add it in Clients first.`, 'NO_CONTACT'); return null; }
  const co = ((inv.company as Row | null) ?? await companyOf(orgId, it)) as Row;
  const lines = (inv.lines ?? []) as Row[];
  const rows = lines.map((l) => `<tr><td>${esc(l.product_name)}${l.colour ? ` - ${esc(l.colour)}` : ''}</td><td>${esc(l.hsn_code ?? '')}</td><td align="right">${num(l.quantity)}</td><td align="right">${inr(l.rate)}</td><td align="right">${inr(l.taxable_value)}</td><td align="right">${num(l.gst_percent)}%</td><td align="right">${inr(l.amount)}</td></tr>`).join('');
  const tax = String(inv.supply_type ?? '').startsWith('Intra') ? `CGST ${inr(inv.cgst_amount)} + SGST ${inr(inv.sgst_amount)}` : `IGST ${inr(inv.igst_amount)}`;
  const bank = co.bank_name ? `<p><strong>Bank:</strong> ${esc(co.bank_name)} · A/c ${esc(co.bank_account ?? '')} · IFSC ${esc(co.bank_ifsc ?? '')}</p>` : '';
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:720px">
    <h2>Tax Invoice ${esc(inv.invoice_number)}</h2>
    <p>Dear ${esc(cl?.client_name || 'Sir / Madam')},</p>
    <p>${esc(companyName(co))}${co.gstin ? ` (GSTIN ${esc(co.gstin)})` : ''} has raised this invoice on ${esc(String(inv.invoice_date).slice(0, 10))}. Due date: <strong>${esc(String(inv.due_date ?? '').slice(0, 10) || '-')}</strong>.</p>
    <table border="1" cellpadding="6" style="border-collapse:collapse;width:100%"><tr style="background:#f3f4f6"><th align="left">Item</th><th>HSN</th><th align="right">Qty (m)</th><th align="right">Rate</th><th align="right">Taxable</th><th align="right">GST</th><th align="right">Amount</th></tr>${rows}</table>
    <p>Taxable ${inr(inv.taxable_amount)} · ${tax} · Round off ${inr(inv.round_off)}<br><strong style="font-size:16px">Invoice total ${inr(inv.total_amount)}</strong></p>
    ${bank}<p>Thank you,<br>${esc(companyName(co))}</p></div>`;
  const ok = await deliver(to, `Invoice ${inv.invoice_number} from ${companyName(co)}`, html, strict);
  return ok ? { to } : null;
}

async function autoEmailInvoices(orgId: string, it: string): Promise<number> {
  if (!smtpReady()) return 0;
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const invs = await all(() => supabaseAdmin.from('textile_invoices').select('id, invoice_number').eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'Issued').gte('created_at', since));
  let sent = 0;
  for (const inv of invs) {
    const key = `inv:${inv.id}`;
    if (!(await claim(orgId, it, key, 'invoice-email', { invoice: inv.invoice_number }))) continue;
    try { if (await sendInvoice(orgId, it, String(inv.id), false)) sent += 1; else await unclaim(orgId, key); } catch { await unclaim(orgId, key); }
  }
  return sent;
}

// ------------------------------------------------------------------ morning digest
const istHour = () => new Date(Date.now() + 330 * 60_000).getUTCHours();
async function sendDigest(orgId: string, it: string, co: Row): Promise<boolean> {
  const to = str(process.env.TEXTILE_DIGEST_EMAIL) || str(co.email);
  if (!validEmail(to) || !smtpReady()) return false;
  if (istHour() < Math.min(23, Math.max(0, Number(process.env.TEXTILE_DIGEST_HOUR ?? 8)))) return false;
  const key = `digest:${today()}`;
  if (!(await claim(orgId, it, key, 'digest'))) return false;
  try {
    const t = today(); const soon = addDays(t, 3);
    const [qc, reorder, pos, samples, bills, dues] = await Promise.all([
      qcQueue(orgId, it), reorderList(orgId, it),
      all(() => supabaseAdmin.from('textile_purchase_orders').select('po_number, expected_date, status').eq('organization_id', orgId).eq('industry_type_id', it).in('status', ['Ordered', 'Partially Received'])),
      all(() => supabaseAdmin.from('textile_samples').select('status, expected_response_date').eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'Pending')).catch(() => [] as Row[]),
      supplierBills(orgId, it).then((x) => x.bills).catch(() => [] as Row[]),
      customerDues(orgId, it),
    ]);
    const sum = (xs: Row[], k: string) => r2(xs.reduce((s, x) => s + num(x[k]), 0));
    const qcOld = qc.filter((r) => num(r.days_waiting) >= 2);
    const poLate = pos.filter((p) => p.expected_date && String(p.expected_date).slice(0, 10) < t);
    const sampleLate = samples.filter((s) => s.expected_response_date && String(s.expected_response_date).slice(0, 10) < t);
    const billsOver = bills.filter((b) => num(b.balance) > 0.004 && num(b.days_overdue) > 0);
    const billsSoon = bills.filter((b) => num(b.balance) > 0.004 && num(b.days_overdue) === 0 && String(b.due_date).slice(0, 10) <= soon);
    const duesOver = dues.filter((d) => d.days_overdue > 0);
    const items: string[] = [];
    if (qc.length) items.push(`<li><strong>${qc.length}</strong> roll(s) waiting for quality inspection${qcOld.length ? ` (${qcOld.length} waiting 2+ days)` : ''}</li>`);
    if (reorder.length) items.push(`<li><strong>${reorder.length}</strong> product(s) below minimum stock: ${esc(reorder.slice(0, 5).map((r) => `${r.product_name} (short ${r.short_by} m)`).join(', '))}</li>`);
    if (poLate.length) items.push(`<li><strong>${poLate.length}</strong> purchase order(s) past the expected date: ${esc(poLate.slice(0, 5).map((p) => p.po_number).join(', '))}</li>`);
    if (billsOver.length) items.push(`<li>Mill bills overdue: <strong>${inr(sum(billsOver, 'balance'))}</strong> (${billsOver.length} bill(s))</li>`);
    if (billsSoon.length) items.push(`<li>Mill bills due within 3 days: <strong>${inr(sum(billsSoon, 'balance'))}</strong> (${billsSoon.length} bill(s))</li>`);
    if (duesOver.length) items.push(`<li>Customer payments overdue: <strong>${inr(sum(duesOver, 'open'))}</strong> (${duesOver.length} invoice(s))</li>`);
    if (sampleLate.length) items.push(`<li><strong>${sampleLate.length}</strong> sample(s) waiting for client reply past the expected date</li>`);
    if (!items.length) return false;
    const ok = await deliver(to, `Textile daily summary - ${t}`, `<div style="font-family:Arial,sans-serif;max-width:640px"><h2>${esc(companyName(co))}: today's attention list</h2><ul style="line-height:1.7">${items.join('')}</ul><p style="color:#6b7280">Open the Automation Center for one-click actions.</p></div>`, false);
    if (!ok) await unclaim(orgId, key);
    return ok;
  } catch (e) { await unclaim(orgId, key); throw e; }
}

// ------------------------------------------------------------------ GST registers
const asDate = (v: unknown, fallback: string) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
export function rangeOf(q: Row): { from: string; to: string } {
  const t = today();
  return { from: asDate(q.from, `${t.slice(0, 7)}-01`), to: asDate(q.to, t) };
}

export async function gstSalesRegister(orgId: string, it: string, from: string, to: string) {
  const [invs, notes] = await Promise.all([
    all(() => supabaseAdmin.from('textile_invoices').select('invoice_number, invoice_date, supply_type, place_of_supply, taxable_amount, cgst_amount, sgst_amount, igst_amount, round_off, total_amount, clients(client_name, gstin)')
      .eq('organization_id', orgId).eq('industry_type_id', it).neq('status', 'Cancelled').gte('invoice_date', from).lte('invoice_date', to).order('invoice_date').order('invoice_number')),
    all(() => supabaseAdmin.from('textile_credit_notes').select('note_number, note_date, invoice_number, supply_type, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount, clients(client_name, gstin)')
      .eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'Issued').gte('note_date', from).lte('note_date', to).order('note_date')).catch(() => [] as Row[]),
  ]);
  const inv = invs.map((i) => ({ invoice_number: i.invoice_number, date: String(i.invoice_date).slice(0, 10), client_name: one(i.clients)?.client_name ?? '', gstin: one(i.clients)?.gstin ?? '', place_of_supply: i.place_of_supply ?? '', supply_type: i.supply_type ?? '', taxable: num(i.taxable_amount), cgst: num(i.cgst_amount), sgst: num(i.sgst_amount), igst: num(i.igst_amount), round_off: num(i.round_off), total: num(i.total_amount) }));
  const cn = notes.map((n) => ({ note_number: n.note_number, date: String(n.note_date).slice(0, 10), invoice_number: n.invoice_number ?? '', client_name: one(n.clients)?.client_name ?? '', gstin: one(n.clients)?.gstin ?? '', taxable: num(n.taxable_amount), cgst: num(n.cgst_amount), sgst: num(n.sgst_amount), igst: num(n.igst_amount), total: num(n.total_amount) }));
  const s = (xs: Row[], k: string) => r2(xs.reduce((t, x) => t + num(x[k]), 0));
  return {
    from, to, invoices: inv, credit_notes: cn,
    totals: { taxable: r2(s(inv, 'taxable') - s(cn, 'taxable')), cgst: r2(s(inv, 'cgst') - s(cn, 'cgst')), sgst: r2(s(inv, 'sgst') - s(cn, 'sgst')), igst: r2(s(inv, 'igst') - s(cn, 'igst')), total: r2(s(inv, 'total') - s(cn, 'total')), invoice_count: inv.length, credit_note_count: cn.length },
  };
}

export async function hsnSummary(orgId: string, it: string, from: string, to: string): Promise<{ from: string; to: string; rows: Row[] }> {
  const [invs, notes] = await Promise.all([
    all(() => supabaseAdmin.from('textile_invoices').select('lines').eq('organization_id', orgId).eq('industry_type_id', it).neq('status', 'Cancelled').gte('invoice_date', from).lte('invoice_date', to)),
    all(() => supabaseAdmin.from('textile_credit_notes').select('lines').eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'Issued').gte('note_date', from).lte('note_date', to)).catch(() => [] as Row[]),
  ]);
  const map = new Map<string, Row>();
  const put = (l: Row, sign: 1 | -1) => {
    const key = `${str(l.hsn_code) || 'NA'}|${num(l.gst_percent)}`;
    const cur = map.get(key) ?? { hsn_code: str(l.hsn_code) || 'NA', gst_percent: num(l.gst_percent), quantity: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    cur.quantity = r2(cur.quantity + sign * num(l.quantity)); cur.taxable = r2(cur.taxable + sign * num(l.taxable_value));
    cur.cgst = r2(cur.cgst + sign * num(l.cgst)); cur.sgst = r2(cur.sgst + sign * num(l.sgst)); cur.igst = r2(cur.igst + sign * num(l.igst)); map.set(key, cur);
  };
  for (const i of invs) for (const l of (i.lines ?? []) as Row[]) put(l, 1);
  for (const n of notes) for (const l of (n.lines ?? []) as Row[]) put(l, -1);
  return { from, to, rows: [...map.values()].map((r): Row => ({ ...r, total_tax: r2(r.cgst + r.sgst + r.igst) })).sort((a, b) => String(a.hsn_code).localeCompare(String(b.hsn_code))) };
}

// ------------------------------------------------------------------ auto-allocate rolls to an order
type Pick = { roll: Row; metres: number };
/** Same lot first (shade match), oldest lot first, whole rolls before the last cut. */
export function planRolls(rolls: Row[], need: number): { picks: Pick[]; short: number } {
  const lots = new Map<string, Row[]>();
  for (const r of rolls) lots.set(str(r.lot_number) || '-', [...(lots.get(str(r.lot_number) || '-') ?? []), { ...r, _len: num(r.length_meters) }]);
  const info = [...lots.entries()].map(([lot, rs]) => ({ lot, rs, total: rs.reduce((s, r) => s + r._len, 0), oldest: rs.map((r) => String(r.received_date ?? '9999')).sort()[0] }));
  const enough = info.filter((l) => l.total + 1e-9 >= need).sort((a, b) => a.oldest.localeCompare(b.oldest) || a.lot.localeCompare(b.lot));
  const rest = info.filter((l) => l.total + 1e-9 < need).sort((a, b) => b.total - a.total);
  const picks: Pick[] = []; let left = r2(need);
  for (const lot of [...enough, ...rest]) {
    if (left <= 1e-9) break;
    const rs = [...lot.rs].sort((a, b) => b._len - a._len);
    for (const r of rs) if (left > 1e-9 && r._len <= left + 1e-9) { picks.push({ roll: r, metres: r2(r._len) }); left = r2(left - r._len); r._used = true; }
    if (left > 1e-9) {
      const free = rs.filter((r) => !r._used).sort((a, b) => a._len - b._len);
      const r = free.find((x) => x._len >= left - 1e-9) ?? free[free.length - 1];
      if (r) { const m = r2(Math.min(r._len, left)); picks.push({ roll: r, metres: m }); left = r2(left - m); r._used = true; }
    }
  }
  return { picks, short: Math.max(0, left) };
}

export async function autoAllocateOrder(orgId: string, it: string, orderId: string, actor: string | null, dryRun = false): Promise<Row> {
  const { data: o, error } = await supabaseAdmin.from('sale_orders').select('id, order_number, status, client_id, dispatch_status, textile_delivery_status, clients!inner(industry_type_id)')
    .eq('organization_id', orgId).eq('id', orderId).maybeSingle();
  if (error) throw error;
  const order = o as Row | null;
  if (!order || one(order.clients)?.industry_type_id !== it) throw new AppError(404, 'RECORD_NOT_FOUND', 'Order was not found.');
  const closed = ['cancelled', 'completed', 'rejected', 'draft', 'pending_approval'].includes(String(order.status))
    || ['dispatched', 'delivered'].includes(String(order.dispatch_status ?? '')) || ['dispatched', 'out_for_delivery', 'delivered'].includes(String(order.textile_delivery_status ?? ''));
  if (closed) return { open: false, dryRun, lines: [], allocated_metres: 0, short_metres: 0, message: 'This order is not open for fabric allocation (draft, cancelled, completed or already dispatched).' };

  const { data: items, error: ie } = await supabaseAdmin.from('sale_order_items').select('quantity, free_quantity, colour, products(product_code, product_name)').eq('order_id', orderId);
  if (ie) throw ie;
  const need = new Map<string, { code: string; name: string; ordered: number; colours: string[]; any: boolean }>();
  for (const l of (items ?? []) as Row[]) {
    const p = one(l.products) as Row | undefined; const code = str(p?.product_code);
    if (!code) continue;
    const cur = need.get(code) ?? { code, name: str(p?.product_name) || code, ordered: 0, colours: [], any: false };
    cur.ordered += num(l.quantity) + num(l.free_quantity);
    if (l.colour) { if (!cur.colours.includes(String(l.colour))) cur.colours.push(String(l.colour)); } else cur.any = true;
    need.set(code, cur);
  }

  const lines: Row[] = []; let allocated = 0; let short = 0;
  for (const n of need.values()) {
    const { data: whole } = await supabaseAdmin.from('textile_fabric_rolls').select('length_meters').eq('organization_id', orgId).eq('order_id', orderId).eq('product_code', n.code).in('status', ['Issued', 'Sold']);
    const covered = r2(((whole ?? []) as Row[]).reduce((s, r) => s + num(r.length_meters), 0) + (await cutMetresForOrder(orgId, orderId, n.code)));
    const remaining = r2(Math.max(0, n.ordered - covered));
    const line: Row = { product_code: n.code, product_name: n.name, ordered: r2(n.ordered), covered, remaining, allocated: 0, short: 0, picks: [], errors: [] as string[] };
    if (remaining > 0) {
      const cand = await all(() => supabaseAdmin.from('textile_fabric_rolls').select('id, roll_number, colour, lot_number, length_meters, received_date')
        .eq('organization_id', orgId).eq('industry_type_id', it).eq('status', 'In stock').gt('length_meters', 0).eq('product_code', n.code).order('received_date', { ascending: true }));
      const latest = new Map<string, string>();
      for (let i = 0; i < cand.length; i += 200) {
        const { data: insp, error: pe } = await supabaseAdmin.from('textile_quality_inspections').select('roll_number, status')
          .eq('organization_id', orgId).in('roll_number', cand.slice(i, i + 200).map((r) => String(r.roll_number))).order('inspection_date', { ascending: false }).order('created_at', { ascending: false });
        if (pe) throw pe;
        for (const x of (insp ?? []) as Row[]) if (!latest.has(String(x.roll_number))) latest.set(String(x.roll_number), String(x.status));
      }
      const usable = cand.filter((r) => latest.get(String(r.roll_number)) === 'Pass' && rollColourFitsLines(r.colour, n.any ? [''] : n.colours));
      const plan = planRolls(usable, remaining);
      line.short = plan.short;
      for (const pk of plan.picks) {
        const row = { roll_number: pk.roll.roll_number, lot_number: pk.roll.lot_number ?? null, colour: pk.roll.colour ?? null, metres: pk.metres };
        if (dryRun) { line.picks.push(row); line.allocated = r2(line.allocated + pk.metres); continue; }
        try {
          await cutReserve(orgId, actor, { rollId: String(pk.roll.id), orderId, orderNumber: String(order.order_number ?? ''), clientId: (order.client_id as string | null) ?? null, productCode: n.code, metres: pk.metres });
          line.picks.push(row); line.allocated = r2(line.allocated + pk.metres);
        } catch (e) { line.errors.push(`${String(pk.roll.roll_number)}: ${e instanceof Error ? e.message : 'could not reserve'}`); line.short = r2(line.short + pk.metres); }
      }
      if (!dryRun && line.allocated > 0) await syncProductStockFromRolls(orgId, n.code);
    }
    allocated = r2(allocated + num(line.allocated)); short = r2(short + num(line.short));
    lines.push(line);
  }
  return { open: true, dryRun, lines, allocated_metres: allocated, short_metres: short };
}

async function autoAllocateOpenOrders(orgId: string, it: string): Promise<number> {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { data, error } = await supabaseAdmin.from('sale_orders').select('id, clients!inner(industry_type_id)').eq('organization_id', orgId).eq('clients.industry_type_id', it)
    .gte('created_at', since).not('status', 'in', '("cancelled","rejected","draft","pending_approval","completed")').order('created_at', { ascending: true }).limit(50);
  if (error) throw error;
  let n = 0;
  for (const o of (data ?? []) as Row[]) {
    try { const r = await autoAllocateOrder(orgId, it, String(o.id), null, false); if (num(r.allocated_metres) > 0) n += 1; } catch (err) { logger.warn({ err, order: o.id }, 'textile: auto allocation failed for order'); }
  }
  return n;
}

// ------------------------------------------------------------------ one scope, every step on its own
export async function runTextileForScope(orgId: string, it: string): Promise<Row> {
  const f = textileFlags(); const out: Row = {}; const co = await companyOf(orgId, it);
  const step = async (name: string, on: boolean, fn: () => Promise<unknown>) => {
    if (!on) { out[name] = 'off'; return; }
    try { out[name] = await fn(); } catch (err) { out[name] = 'failed'; logger.error({ err, orgId, it, step: name }, 'textile automation step failed'); }
  };
  await step('reorder_drafts', f.reorder, () => autoReorder(orgId, it));
  await step('orders_allocated', f.allocate, () => autoAllocateOpenOrders(orgId, it));
  await step('pos_emailed', f.sendPo, () => autoSendPos(orgId, it));
  await step('invoices_emailed', f.emailInvoice, () => autoEmailInvoices(orgId, it));
  await step('reminders_sent', f.reminders, () => runReminders(orgId, it, companyName(co)));
  await step('digest_sent', f.digest, () => sendDigest(orgId, it, co));
  return out;
}