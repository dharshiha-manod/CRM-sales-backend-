import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRoles } from '../middleware/authorize.js';
import { supabaseAdmin } from '../lib/supabase.js';

const CONFIGURABLE_ROLES = ['sales_manager', 'sales_representative'] as const;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const orgId = (req: Parameters<RequestHandler>[0]) => {
  const v = req.header('x-organization-id');
  if (!v) throw new AppError(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'x-organization-id is required');
  return v;
};

async function industryCodeOf(organizationId: string, industryTypeId: string | null | undefined): Promise<string | null> {
  if (!industryTypeId) return null;
  const { data, error } = await supabaseAdmin.from('industry_types').select('code').eq('organization_id', organizationId).eq('id', industryTypeId).maybeSingle();
  if (error) throw error;
  return data?.code ? String(data.code).toLowerCase() : null;
}

function scopeIndustryId(req: Parameters<RequestHandler>[0]): string | null {
  const scope = req.industryScope;
  if (!scope) return null;
  return scope.role === 'super_admin' ? (scope.activeIndustryTypeId ?? null) : scope.lockedIndustryTypeId;
}

async function loadSettings(organizationId: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabaseAdmin.from('organization_settings').select('settings').eq('organization_id', organizationId).maybeSingle();
  if (error) throw error;
  return isRecord(data?.settings) ? (data!.settings as Record<string, unknown>) : {};
}

const saveSchema = z.object({
  roleCode: z.enum(CONFIGURABLE_ROLES),
  allowed: z.array(z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9:_-]+$/)).max(500).nullable(),
});

export const moduleAccessRouter = Router();

moduleAccessRouter.get('/module-access/mine', authenticate, requireRoles('super_admin', 'admin', 'sales_manager', 'sales_representative'), async (req, res, next) => {
  try {
    const role = req.organizationRole!;
    if (role === 'super_admin' || role === 'admin') { res.json({ data: { role, all: true, allowed: null } }); return; }
    const organizationId = orgId(req);
    const code = await industryCodeOf(organizationId, scopeIndustryId(req));
    const stored = await loadSettings(organizationId);
    const forIndustry = code && isRecord(stored.moduleAccess) && isRecord((stored.moduleAccess as Record<string, unknown>)[code]) ? ((stored.moduleAccess as Record<string, Record<string, unknown>>)[code]) : {};
    const list = forIndustry[role];
    res.json({ data: { role, all: false, allowed: Array.isArray(list) ? list : null } });
  } catch (error) { next(error); }
});

moduleAccessRouter.get('/module-access', authenticate, requireRoles('super_admin', 'admin'), async (req, res, next) => {
  try {
    const organizationId = orgId(req);
    const code = await industryCodeOf(organizationId, scopeIndustryId(req));
    if (!code) throw new AppError(422, 'INDUSTRY_REQUIRED', 'Select an industry first.');
    const stored = await loadSettings(organizationId);
    const forIndustry = isRecord(stored.moduleAccess) && isRecord((stored.moduleAccess as Record<string, unknown>)[code]) ? ((stored.moduleAccess as Record<string, Record<string, unknown>>)[code]) : {};
    const roles: Record<string, string[] | null> = {};
    for (const r of CONFIGURABLE_ROLES) roles[r] = Array.isArray(forIndustry[r]) ? (forIndustry[r] as string[]) : null;
    res.json({ data: { industryCode: code, roles } });
  } catch (error) { next(error); }
});

moduleAccessRouter.put('/module-access', authenticate, requireRoles('super_admin', 'admin'), async (req, res, next) => {
  try {
    const input = saveSchema.parse(req.body);
    const organizationId = orgId(req);
    const code = await industryCodeOf(organizationId, scopeIndustryId(req));
    if (!code) throw new AppError(422, 'INDUSTRY_REQUIRED', 'Select an industry first.');
    const stored = await loadSettings(organizationId);
    const all = isRecord(stored.moduleAccess) ? { ...(stored.moduleAccess as Record<string, Record<string, unknown>>) } : {};
    const forIndustry = isRecord(all[code]) ? { ...all[code] } : {};
    if (input.allowed === null) delete forIndustry[input.roleCode];
    else forIndustry[input.roleCode] = Array.from(new Set(input.allowed));
    all[code] = forIndustry;
    const { error } = await supabaseAdmin
      .from('organization_settings')
      .upsert({ organization_id: organizationId, settings: { ...stored, moduleAccess: all }, updated_by: req.auth!.sub }, { onConflict: 'organization_id' });
    if (error) throw new AppError(500, 'MODULE_ACCESS_SAVE_FAILED', error.message, error);
    res.json({ data: { industryCode: code, roleCode: input.roleCode, allowed: input.allowed } });
  } catch (error) { next(error); }
});