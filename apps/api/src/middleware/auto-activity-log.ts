import type { Request, RequestHandler } from 'express';
import { isGlobalRole } from '../lib/industry-scope.js';
import { logger } from '../lib/logger.js';
import { runWithActivityContext, type ActivityContext } from '../lib/request-context.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { industryIdByCode, logActivity } from '../services/activity-log.service.js';

/**
 * Safety net: every successful POST / PUT / PATCH / DELETE gets an Activity Log row, even if the module
 * never calls logActivity() itself. Request body store pannamaatom (password irukkalam).
 */
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SKIP_FIRST = new Set(['auth', 'public', 'push', 'telephony-webhook', 'activity-logs']);
const READ_LIKE = new Set(['search', 'filter', 'calculate', 'calc', 'preview', 'validate', 'check', 'verify', 'export', 'list', 'query', 'lookup', 'print', 'pdf', 'download', 'track', 'ping', 'pings', 'heartbeat']);

const INDUSTRY_PREFIX: Record<string, string> = { fmcg: 'FMCG', school: 'School', textile: 'Textile', pharma: 'Pharma', trading: 'Trading', vehicle: 'Vehicle' };

const ACTION_VERBS: Record<string, string> = {
  approve: 'Approved', reject: 'Rejected', decision: 'Decision on', import: 'Imported', upload: 'Uploaded', activate: 'Activated',
  deactivate: 'Deactivated', assign: 'Assigned', 'reset-password': 'Reset password of', password: 'Reset password of',
  status: 'Changed status of', cancel: 'Cancelled', send: 'Sent', complete: 'Completed', convert: 'Converted', close: 'Closed',
  start: 'Started', stop: 'Stopped', 'check-in': 'Checked in', 'check-out': 'Checked out', pay: 'Paid', refund: 'Refunded',
  receive: 'Received', deliver: 'Delivered', run: 'Ran', expire: 'Expired', 'write-off': 'Wrote off', 'auto-generate': 'Auto-generated',
  'plan-today': 'Planned today for', 'bulk-delete': 'Bulk deleted', 'bulk-update': 'Bulk updated',
};

const LABEL_KEYS = ['client_name', 'product_name', 'order_number', 'quotation_number', 'invoice_number', 'po_number', 'grn_number', 'display_name', 'company_name', 'full_name', 'employee_code', 'client_code', 'product_code', 'name', 'title', 'code', 'email'];
const TABLE_BY_WORD: Record<string, string> = { orders: 'sale_orders', users: 'user_profiles' };

const isId = (s: string) => /^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const titleCase = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const noun = (s: string) => { const t = titleCase(s); return /ies$/i.test(t) ? `${t.slice(0, -3)}y` : /sses$/i.test(t) ? t.slice(0, -2) : /s$/i.test(t) && !/ss$/i.test(t) ? t.slice(0, -1) : t; };

function pickLabel(row: Record<string, unknown>): string | null {
  for (const k of LABEL_KEYS) { const v = row[k]; if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 80); }
  return null;
}
function findLabel(obj: unknown, depth = 0): string | null {
  if (!obj || typeof obj !== 'object' || depth > 2) return null;
  if (Array.isArray(obj)) return obj.length === 1 ? findLabel(obj[0], depth + 1) : null;
  const direct = pickLabel(obj as Record<string, unknown>);
  if (direct) return direct;
  for (const v of Object.values(obj as Record<string, unknown>)) { const f = findLabel(v, depth + 1); if (f) return f; }
  return null;
}

// DELETE aana apram row irukkaathu, so munnaadiye name padikkirom. Illaadha table 10 min ku remember pannum.
const badTables = new Map<string, number>();
async function nameBeforeDelete(orgId: string, words: string[], id: string): Promise<string | null> {
  const last = words[words.length - 1];
  const candidates = [TABLE_BY_WORD[last], words.join('_'), last, `${words[0]}_${last}`]
    .filter((t): t is string => !!t).map((t) => t.replace(/-/g, '_')).filter((t) => /^[a-z0-9_]+$/.test(t));
  for (const table of new Set(candidates)) {
    if ((badTables.get(table) ?? 0) > Date.now()) continue;
    const { data, error } = await supabaseAdmin.from(table).select('*').eq('id', id).eq('organization_id', orgId).maybeSingle();
    if (error) { badTables.set(table, Date.now() + 10 * 60 * 1000); continue; }
    return data ? pickLabel(data as Record<string, unknown>) : null;
  }
  return null;
}

function describeRequest(method: string, words: string[], idSeg: string | undefined, label: string | null) {
  const prefixed = !!INDUSTRY_PREFIX[words[0]];
  const w = prefixed ? words.slice(1) : words;
  const last = w[w.length - 1] ?? words[0];
  const custom = w.length >= 2 ? ACTION_VERBS[last] : undefined;
  const verb = custom ?? (method === 'DELETE' ? 'Deleted' : method === 'POST' ? 'Added' : 'Updated');
  const resource = custom ? w[w.length - 2] : last;
  const module = prefixed ? INDUSTRY_PREFIX[words[0]] : titleCase(words[0]);
  return { module, action: [verb, resource ? noun(resource) : '', label ?? (idSeg ? `#${idSeg.slice(0, 8)}` : '')].filter(Boolean).join(' ') };
}

export const autoActivityLog: RequestHandler = (req, res, next) => {
  if (!WRITE.has(req.method)) return next();
  void start(req, res, next);
};

async function start(req: Request, res: Parameters<RequestHandler>[1], next: Parameters<RequestHandler>[2]) {
  const store: ActivityContext = { logged: false };
  let deletedName: string | null = null;
  try {
    const m = req.originalUrl.split('?')[0].match(/^\/api\/(.+)$/);
    const segs = m ? m[1].split('/').filter(Boolean) : [];
    const orgId = req.header('x-organization-id');
    if (req.method === 'DELETE' && req.headers.authorization && orgId && /^[0-9a-f-]{36}$/i.test(orgId) && segs.length && !SKIP_FIRST.has(segs[0])) {
      const id = [...segs].reverse().find(isId);
      const words = segs.filter((s) => !isId(s));
      if (id) deletedName = await nameBeforeDelete(orgId, words.length > 1 && INDUSTRY_PREFIX[words[0]] ? words.slice(1) : words, id);
    }
  } catch { /* real request-a eppovum block pannaadhu */ }

  let captured: unknown;
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => { captured = body; return origJson(body); }) as typeof res.json;

  res.once('finish', () => {
    void (async () => {
      try {
        if (res.statusCode < 200 || res.statusCode >= 300 || store.logged) return;
        if (!req.auth?.sub || !req.organizationRole || !req.industryScope) return;
        const m = req.originalUrl.split('?')[0].match(/^\/api\/(.+)$/);
        if (!m) return;
        const segs = m[1].split('/').filter(Boolean);
        if (!segs.length || SKIP_FIRST.has(segs[0])) return;
        const words = segs.filter((s) => !isId(s));
        if (req.method === 'POST' && READ_LIKE.has(words[words.length - 1])) return;
        const idSeg = [...segs].reverse().find(isId);
        const { module, action } = describeRequest(req.method, words, idSeg, deletedName ?? findLabel(captured));

        // Admin/Super Admin industry select pannala na, URL (/fmcg/...) la irundhu industry eduthukkum
        let industryTypeId: string | null = null;
        if (isGlobalRole(req.industryScope.role) && !req.industryScope.activeIndustryTypeId && INDUSTRY_PREFIX[words[0]]) {
          industryTypeId = await industryIdByCode(req.header('x-organization-id') ?? '', words[0]);
        }
        await logActivity(req, { module, action, industryTypeId });
      } catch (err) { logger.error({ err }, 'auto activity log failed'); }
    })();
  });

  runWithActivityContext(store, () => next());
}