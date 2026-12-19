import { Router } from 'express';
import { clients, representatives } from '../controllers/master-data.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRoles } from '../middleware/authorize.js';
import { clientService, representativeService } from '../services/master-data.service.js';
import { fieldActivityService } from '../services/field-activity.service.js';
const manager = requireRoles('super_admin', 'admin', 'sales_manager');
export const masterDataRouter = Router();
// Scope manager authorization to master-data URLs. This router is mounted at
// the API root, so unscoped middleware would also run for unrelated modules.
// ---- Sales representative: own data only ----------------------------------------
// These MUST stay above the manager-only .use() calls below, otherwise that middleware blocks them first.
const repOnly = requireRoles('sales_representative');
const orgOf = (req: { header: (name: string) => string | undefined }) => req.header('x-organization-id') as string;

// The rep's own profile, returned as a one-item list so list pages can use it unchanged.
masterDataRouter.get('/sales-representatives/me', authenticate, repOnly, async (req, res, next) => {
  try {
    const organizationId = orgOf(req);
    const rep = await fieldActivityService.currentRepresentative(organizationId, req.auth!.sub!);
    res.json({ data: [await representativeService.get(organizationId, rep.id as string)] });
  } catch (error) { next(error); }
});

// Only the clients assigned to this rep (same row shape as the manager's /clients list).
masterDataRouter.get('/clients/mine', authenticate, repOnly, async (req, res, next) => {
  try {
    const organizationId = orgOf(req);
    const rep = await fieldActivityService.currentRepresentative(organizationId, req.auth!.sub!);
    const assigned = (await fieldActivityService.assignedClients(organizationId, rep.id as string)) as unknown as Array<{ id: string }>;
    const ids = new Set(assigned.map((client) => client.id));
    const all = (await clientService.list(organizationId, req.query.search as string | undefined, req.query.type as string | undefined, req.query.status as string | undefined, undefined, req.industryScope!)) as unknown as Array<{ id: string }>;
    res.json({ data: all.filter((client) => ids.has(client.id)) });
  } catch (error) { next(error); }
});

masterDataRouter.use('/sales-representatives', authenticate, manager);
masterDataRouter.use('/clients', authenticate, manager);
masterDataRouter.get('/sales-representatives', representatives.list);
masterDataRouter.post('/sales-representatives', representatives.create);
masterDataRouter.get('/sales-representatives/:id', representatives.get);
masterDataRouter.patch('/sales-representatives/:id', representatives.update);
masterDataRouter.patch('/sales-representatives/:id/status', representatives.status);
masterDataRouter.get('/sales-representatives/:id/clients', representatives.assignedClients);
masterDataRouter.post('/sales-representatives/:id/clients/:clientId', representatives.assignClient);
masterDataRouter.delete('/sales-representatives/:id/clients/:clientId', representatives.unassignClient);
masterDataRouter.get('/clients', clients.list);
masterDataRouter.post('/clients', clients.create);
masterDataRouter.get('/clients/:id', clients.get);
masterDataRouter.get('/clients/:id/trading-snapshot', clients.tradingSnapshot);
// NEW — feeds Trading > Deal Management's customer auto-fill (see clientService.tradingSnapshot)
masterDataRouter.get('/clients/:id/trading-snapshot', clients.tradingSnapshot);
masterDataRouter.patch('/clients/:id', clients.update);
masterDataRouter.patch('/clients/:id/sync-address-from-lead', clients.syncAddressFromLead);
masterDataRouter.get('/clients/:id/address-sync-status', clients.addressSyncStatus);
masterDataRouter.patch('/clients/:id/status', clients.status);
masterDataRouter.get('/clients/:clientId/contacts', clients.contacts);
masterDataRouter.post('/clients/:clientId/contacts', clients.createContact);
masterDataRouter.patch('/clients/:clientId/contacts/:contactId', clients.updateContact);
masterDataRouter.delete('/clients/:clientId/contacts/:contactId', clients.deleteContact);