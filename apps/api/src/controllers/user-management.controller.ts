import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import { userManagementService } from '../services/user-management.service.js';
import { userCreateSchema, userMembershipSchema, userPasswordResetSchema, userStatusSchema, userUpdateSchema } from '../validation/user-management.schemas.js';

const organizationId = (req: Parameters<RequestHandler>[0]) => {
  const value = req.header('x-organization-id');
  if (!value) throw new AppError(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'x-organization-id is required');
  return value;
};

// Who is making this request -- needed for self-protection and industry rules.
const actorOf = (req: Parameters<RequestHandler>[0]) => {
  const userId = req.auth?.sub;
  if (!userId || !req.organizationRole) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in again.');
  return { userId, role: req.organizationRole, lockedIndustryTypeId: req.industryScope?.lockedIndustryTypeId ?? null };
};
const idParam = (req: Parameters<RequestHandler>[0]) => {
  const id = String(req.params.id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(400, 'INVALID_ID', 'Invalid user id.');
  return id;
};

export const users: Record<string, RequestHandler> = {
  // Super Admin may pass ?industryTypeId= to view one industry (or none = all).
  // Admin is ALWAYS limited to their own industry, whatever the client sends.
  list: async (req, res) => {
    const isSuper = req.organizationRole === 'super_admin';
    const industryTypeId = isSuper
      ? (typeof req.query.industryTypeId === 'string' ? req.query.industryTypeId : undefined)
      : (req.industryScope?.lockedIndustryTypeId ?? '00000000-0000-0000-0000-000000000000');
    res.json({ data: await userManagementService.listUsers(organizationId(req), industryTypeId, isSuper) });
  },
  roles: async (_req, res) => res.json({ data: await userManagementService.listRoles() }),
  saveMembership: async (req, res) => {
    const input = userMembershipSchema.parse(req.body);
    if (req.organizationRole !== 'super_admin') {
      if (input.roleCode === 'super_admin') throw new AppError(403, 'SUPER_ADMIN_REQUIRED', 'Only a Super Admin can make someone a Super Admin.');
      input.industryTypeId = req.industryScope?.lockedIndustryTypeId ?? null;
    }
    res.status(201).json({ data: await userManagementService.saveMembership(organizationId(req), input) });
  },
  create: async (req, res) => {
    const input = userCreateSchema.parse(req.body);
    if (input.roleCode === 'super_admin' && req.organizationRole !== 'super_admin') throw new AppError(403, 'SUPER_ADMIN_REQUIRED', 'Only a Super Admin can create another Super Admin.');
    // An Admin can only create users inside their own industry.
    if (req.organizationRole !== 'super_admin') input.industryTypeId = req.industryScope?.lockedIndustryTypeId ?? null;
    res.status(201).json({ data: await userManagementService.createUser(organizationId(req), input) });
  },
  update: async (req, res) => {
    const input = userUpdateSchema.parse(req.body);
    if (req.organizationRole !== 'super_admin') input.industryTypeId = req.industryScope?.lockedIndustryTypeId ?? null;
    res.json({ data: await userManagementService.updateUser(organizationId(req), idParam(req), actorOf(req), input) });
  },
  setStatus: async (req, res) => res.json({ data: await userManagementService.setUserStatus(organizationId(req), idParam(req), actorOf(req), userStatusSchema.parse(req.body).status) }),
  resetPassword: async (req, res) => res.json({ data: await userManagementService.resetUserPassword(organizationId(req), idParam(req), actorOf(req), userPasswordResetSchema.parse(req.body).password) }),
  remove: async (req, res) => res.json({ data: await userManagementService.deleteUser(organizationId(req), idParam(req), actorOf(req)) })
};