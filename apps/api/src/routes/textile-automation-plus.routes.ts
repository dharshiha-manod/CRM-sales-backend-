/* eslint-disable @typescript-eslint/no-explicit-any */
// FILE: api/src/routes/textile-automation-plus.routes.ts
// Textile: customer outstanding, GST registers, email PO / invoice, auto-allocate rolls, run automation now.
import { Router, type RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import { resolveIndustryTypeId } from '../lib/industry-scope.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRoles } from '../middleware/authorize.js';
import {
  autoAllocateOrder, customerDues, dueTotals, gstSalesRegister, hsnSummary, rangeOf, remindInvoice, runTextileForScope, sendInvoice, sendPurchaseOrder, textileFlags,
} from '../services/textile-automation.service.js';

export const textileAutomationPlusRouter = Router();
const manager = requireRoles('super_admin', 'admin', 'sales_manager');
type Req = Parameters<RequestHandler>[0];

const org = (req: Req) => {
  const v = req.header('x-organization-id');
  if (!v) throw new AppError(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'x-organization-id is required');
  return v;
};
const idOf = (req: Req) => {
  const v = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!v) throw new AppError(400, 'INVALID_ID', 'A record id is required.');
  return v;
};
const scopeIt = (req: Req, v: unknown) => {
  const it = resolveIndustryTypeId(req.industryScope!, typeof v === 'string' && v ? v : null);
  if (!it) throw new AppError(400, 'VALIDATION_ERROR', 'industryTypeId is required.');
  return it;
};
const qIt = (req: Req) => scopeIt(req, req.query.industryTypeId);
const bIt = (req: Req) => scopeIt(req, (req.body ?? {}).industryTypeId);
const actorOf = (req: Req) => ((req as unknown as { auth?: { sub?: string } }).auth?.sub as string | undefined) ?? null;

textileAutomationPlusRouter.get('/textile/customer-outstanding', authenticate, manager, async (req, res) => {
  const rows = await customerDues(org(req), qIt(req));
  res.json({ data: { rows, ...dueTotals(rows) } });
});

textileAutomationPlusRouter.post('/textile/customer-outstanding/:id/remind', authenticate, manager, async (req, res) => {
  res.json({ data: await remindInvoice(org(req), bIt(req), idOf(req)) });
});

textileAutomationPlusRouter.get('/textile/reports/gst-sales-register', authenticate, manager, async (req, res) => {
  const { from, to } = rangeOf(req.query as any);
  res.json({ data: await gstSalesRegister(org(req), qIt(req), from, to) });
});

textileAutomationPlusRouter.get('/textile/reports/hsn-summary', authenticate, manager, async (req, res) => {
  const { from, to } = rangeOf(req.query as any);
  res.json({ data: await hsnSummary(org(req), qIt(req), from, to) });
});

textileAutomationPlusRouter.post('/textile/purchase-orders/:id/send', authenticate, manager, async (req, res) => {
  const sent = await sendPurchaseOrder(org(req), bIt(req), idOf(req), true);
  res.json({ data: sent });
});

textileAutomationPlusRouter.post('/textile/invoices/:id/send', authenticate, manager, async (req, res) => {
  const sent = await sendInvoice(org(req), bIt(req), idOf(req), true);
  res.json({ data: sent });
});

textileAutomationPlusRouter.post('/textile/orders/:id/auto-allocate', authenticate, manager, async (req, res) => {
  const dryRun = (req.body ?? {}).dryRun === true;
  res.status(dryRun ? 200 : 201).json({ data: await autoAllocateOrder(org(req), bIt(req), idOf(req), actorOf(req), dryRun) });
});

textileAutomationPlusRouter.post('/textile/automation/run', authenticate, manager, async (req, res) => {
  res.json({ data: { switches: textileFlags(), result: await runTextileForScope(org(req), bIt(req)) } });
});