import { INDUSTRY_MODULES } from '../industry/moduleDefs';
import type { IndustryKey } from '../industry/types';

export type CatalogItem = { key: string; label: string; group: string };

export const CORE_MODULES: CatalogItem[] = [
  { key: 'reports', label: 'Reports', group: 'Overview' },
  { key: 'leads', label: 'Leads', group: 'Pipeline' },
  { key: 'clients', label: 'Clients', group: 'Pipeline' },
  { key: 'requirements', label: 'Requirements', group: 'Pipeline' },
  { key: 'quotations', label: 'Quotations', group: 'Pipeline' },
  { key: 'orders', label: 'Sales orders', group: 'Sales operations' },
  { key: 'collections', label: 'Collections', group: 'Sales operations' },
  { key: 'followUps', label: 'Follow-ups', group: 'Sales operations' },
  { key: 'fieldActivity', label: 'Field activity', group: 'Sales operations' },
  { key: 'gpsTracking', label: 'GPS Verified Tracking', group: 'Sales operations' },
  { key: 'products', label: 'Products', group: 'Product & inventory' },
  { key: 'brandsCategories', label: 'Brands & Categories', group: 'Product & inventory' },
  { key: 'inventory', label: 'Inventory', group: 'Product & inventory' },
  { key: 'target', label: 'Target', group: 'Team & performance' },
  { key: 'representatives', label: 'Sales representatives', group: 'Team & performance' },
  { key: 'settings', label: 'Settings', group: 'Administration' },
  { key: 'activityLog', label: 'Activity log', group: 'Administration' },
  { key: 'calls', label: 'Calls & IVR', group: 'Administration' },
];

export const industryModuleItems = (industry: IndustryKey): CatalogItem[] =>
  INDUSTRY_MODULES[industry].map((m) => ({
    key: `industry:${industry}:${m.id}`,
    label: m.label,
    group: m.group === 'reports' ? 'Industry reports' : 'Industry modules',
  }));

export const ALWAYS_ALLOWED = ['dashboard', 'notifications'];
export const ADMIN_ONLY = ['users', 'moduleAccess'];

export const REP_DEFAULT = ['leads', 'clients', 'orders', 'collections', 'followUps', 'fieldActivity'];

export function defaultAllowed(role: string, industry: IndustryKey): string[] {
  if (role === 'sales_representative') return [...REP_DEFAULT];
  return [...CORE_MODULES.map((m) => m.key), ...industryModuleItems(industry).map((m) => m.key)];
}