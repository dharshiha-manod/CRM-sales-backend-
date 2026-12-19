import type { Request } from 'express';
import { isGlobalRole } from '../lib/industry-scope.js';
import { logger } from '../lib/logger.js';
import { getActivityContext } from '../lib/request-context.js';
import { supabaseAdmin } from '../lib/supabase.js';

const TTL = 5 * 60 * 1000;

function clientIp(req: Request): string | null {
  const raw = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() || req.ip || req.socket?.remoteAddress;
  if (!raw) return null;
  const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return ip === '::1' ? '127.0.0.1' : ip;
}

const nameCache = new Map<string, { at: number; name: string | null }>();
async function displayName(userId: string): Promise<string | null> {
  const hit = nameCache.get(userId);
  if (hit && Date.now() - hit.at < TTL) return hit.name;
  const { data } = await supabaseAdmin.from('user_profiles').select('display_name').eq('id', userId).maybeSingle();
  const name = (data?.display_name as string | null | undefined) ?? null;
  nameCache.set(userId, { at: Date.now(), name });
  return name;
}

// industry code ("fmcg") -> id, per organization
const industryCache = new Map<string, { at: number; byCode: Map<string, string> }>();
export async function industryIdByCode(orgId: string, code: string | undefined | null): Promise<string | null> {
  if (!code) return null;
  let hit = industryCache.get(orgId);
  if (!hit || Date.now() - hit.at > TTL) {
    const { data } = await supabaseAdmin.from('industry_types').select('id, code').eq('organization_id', orgId);
    hit = { at: Date.now(), byCode: new Map((data ?? []).map((r) => [String(r.code).toLowerCase(), r.id as string])) };
    industryCache.set(orgId, hit);
  }
  return hit.byCode.get(code.toLowerCase()) ?? null;
}

export interface LogInput {
  module: string;
  action: string;
  detail?: string | null;
  /** Only used for Admin / Super Admin. Everyone else is always tagged with their own locked industry. */
  industryTypeId?: string | null;
}

/**
 * Single write-path for activity_logs. Fire-and-forget: never throws, never fails the request.
 * Must run after authenticate + requireRoles (needs req.auth, req.organizationRole, req.industryScope).
 */
export async function logActivity(req: Request, input: LogInput): Promise<void> {
  const ctx = getActivityContext();
  if (ctx) ctx.logged = true; // auto-logger: indha request ku already entry iruku
  try {
    const userId = req.auth?.sub;
    const orgId = req.header('x-organization-id');
    const scope = req.industryScope;
    if (!userId || !orgId || !scope) return;

    // Locked user -> row ALWAYS avanga own industry. Client enna anuppinalum maaradhu.
    const industryTypeId = isGlobalRole(scope.role)
      ? (input.industryTypeId ?? scope.activeIndustryTypeId ?? null)
      : scope.lockedIndustryTypeId;

    const { error } = await supabaseAdmin.from('activity_logs').insert({
      organization_id: orgId,
      industry_type_id: industryTypeId,
      user_id: userId,
      user_name: await displayName(userId),
      user_email: (req.auth?.email as string | undefined) ?? null,
      user_role: req.organizationRole ?? scope.role,
      module: input.module.slice(0, 60),
      action: input.action.slice(0, 200),
      detail: input.detail ? input.detail.slice(0, 500) : null,
      ip_address: clientIp(req),
    });
    if (error) throw error;
  } catch (err) {
    logger.error({ err }, 'activity log write failed');
  }
}

export interface ReportQuery {
  organizationId: string;
  industryTypeId: string | null;
  all: boolean;
  authOnly: boolean;
  user: string; module: string; search: string;
  dateFrom: string | null; dateTo: string | null;
  page: number; limit: number;
}

export async function getActivityLogReport(q: ReportQuery) {
  const { data, error } = await supabaseAdmin.rpc('activity_log_report', {
    p_org: q.organizationId, p_industry: q.industryTypeId, p_all: q.all, p_auth_only: q.authOnly,
    p_user: q.user, p_module: q.module, p_search: q.search, p_from: q.dateFrom, p_to: q.dateTo,
    p_page: q.page, p_limit: q.limit,
  });
  if (error) throw error;
  return data as { total: number; rows: unknown[]; summary: Record<string, unknown> };
}   