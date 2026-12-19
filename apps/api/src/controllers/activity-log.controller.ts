import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { isGlobalRole } from '../lib/industry-scope.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { getActivityLogReport, industryIdByCode, logActivity } from '../services/activity-log.service.js';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined));
const querySchema = z.object({
  user: z.string().trim().max(100).default(''),
  module: z.string().trim().max(60).default(''),
  search: z.string().trim().max(100).default(''),
  date_from: ymd, date_to: ymd,
  industry: z.string().trim().max(40).default(''),   // header switcher industry CODE (Admin / Super Admin mattum)
  scope: z.string().default(''),                     // 'all'  -> ella industry (Super Admin mattum)
  view: z.string().default(''),                      // 'auth' -> Login / Logout mattum (Super Admin mattum)
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const activityLogs: Record<string, RequestHandler> = {
  list: async (req, res) => {
    const orgId = req.header('x-organization-id');
    const role = req.organizationRole;
    const scope = req.industryScope;
    if (!orgId || !role || !scope) throw new AppError(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'x-organization-id is required');
    const q = querySchema.parse(req.query);

    const isSuper = role === 'super_admin';
    // Industry isolation inge decide aagum, membership la irundhu. Browser sollurathu nambaadhu.
    let industryTypeId: string | null;
    if (isGlobalRole(role)) industryTypeId = (await industryIdByCode(orgId, q.industry)) ?? scope.activeIndustryTypeId ?? null;
    else industryTypeId = scope.lockedIndustryTypeId; // sales_manager: eppovum own industry

    const result = await getActivityLogReport({
      organizationId: orgId,
      industryTypeId,
      all: isSuper && q.scope === 'all',
      authOnly: isSuper && q.view === 'auth',
      user: q.user, module: q.module, search: q.search,
      dateFrom: q.date_from ?? null, dateTo: q.date_to ?? null,
      page: q.page, limit: q.limit,
    });
    res.json({ data: result.rows, total: result.total, summary: result.summary });
  },

  // Sales rep: only their OWN activity (user_id comes from the login token, never from the browser).
  mine: async (req, res) => {
    const orgId = req.header('x-organization-id');
    const userId = req.auth?.sub;
    if (!orgId || !userId) throw new AppError(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'x-organization-id is required');
    const q = querySchema.parse(req.query);
    const istDay = (offsetMs = 0) => new Date(Date.now() + 5.5 * 3600 * 1000 + offsetMs).toISOString().slice(0, 10);
    const today = istDay();

    let list = supabaseAdmin.from('activity_logs').select('*', { count: 'exact' }).eq('organization_id', orgId).eq('user_id', userId);
    if (q.module) list = list.eq('module', q.module);
    const term = q.search.replace(/[,()%*\\]/g, ' ').trim();
    if (term) list = list.or(`action.ilike.%${term}%,detail.ilike.%${term}%`);
    if (q.date_from) list = list.gte('created_at', `${q.date_from}T00:00:00+05:30`);
    if (q.date_to) list = list.lte('created_at', `${q.date_to}T23:59:59.999+05:30`);
    const from = (q.page - 1) * q.limit;
    const { data: rows, count, error } = await list.order('created_at', { ascending: false }).range(from, from + q.limit - 1);
    if (error) throw error;

    const { data: industries } = await supabaseAdmin.from('industry_types').select('id, name').eq('organization_id', orgId);
    const industryName = new Map((industries ?? []).map((row) => [row.id as string, row.name as string]));

    // Summary cards: this rep's own totals.
    const { data: all, error: allError } = await supabaseAdmin.from('activity_logs').select('module, created_at, user_name').eq('organization_id', orgId).eq('user_id', userId).order('created_at', { ascending: false }).limit(5000);
    if (allError) throw allError;
    const byModule = new Map<string, number>();
    let todayCount = 0;
    for (const row of all ?? []) {
      byModule.set(String(row.module), (byModule.get(String(row.module)) ?? 0) + 1);
      if (new Date(new Date(String(row.created_at)).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10) === today) todayCount += 1;
    }
    const name = String((all ?? [])[0]?.user_name ?? req.auth?.email ?? 'Me');
    res.json({
      data: (rows ?? []).map((row) => ({ ...row, industry_name: industryName.get(String(row.industry_type_id)) ?? null })),
      total: count ?? 0,
      summary: {
        total_events: all?.length ?? 0, today_count: todayCount, users_active: 1, module_count: byModule.size, today,
        users_list: [{ name, count: all?.length ?? 0, type: 'Industry user' as const }],
        modules_list: [...byModule.entries()].map(([moduleName, moduleCount]) => ({ name: moduleName, count: moduleCount })).sort((a, b) => b.count - a.count),
      },
    });
  },

  // Login/Logout Supabase la (browser) nadakkum, so admin app inge report pannum
  authEvent: async (req, res) => {
    const { event } = z.object({ event: z.enum(['login', 'logout']) }).parse(req.body);
    await logActivity(req, { module: 'Auth', action: event === 'login' ? 'Login' : 'Logout' });
    res.status(204).send();
  },
};