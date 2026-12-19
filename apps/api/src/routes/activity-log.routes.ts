import { Router } from 'express';
import { activityLogs } from '../controllers/activity-log.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRoles } from '../middleware/authorize.js';

// Sales rep log padikka mudiyathu. Manager own industry mattum paarpaanga.
const viewers = requireRoles('super_admin', 'admin', 'sales_manager');
const everyone = requireRoles('super_admin', 'admin', 'sales_manager', 'sales_representative');
const repOnly = requireRoles('sales_representative');

export const activityLogRouter = Router();
activityLogRouter.get('/activity-logs', authenticate, viewers, activityLogs.list);
activityLogRouter.get('/activity-logs/mine', authenticate, repOnly, activityLogs.mine);
activityLogRouter.post('/activity-logs/auth-event', authenticate, everyone, activityLogs.authEvent);