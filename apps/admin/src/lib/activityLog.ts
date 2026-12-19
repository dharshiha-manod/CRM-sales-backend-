import { api } from './api';

/** Login/Logout Supabase browser la nadakkum, API ku theriyaadhu. Inge report pannrom. Eppovum throw pannaadhu. */
export async function logAuthEvent(event: 'login' | 'logout'): Promise<void> {
  try {
    await api('/activity-logs/auth-event', { method: 'POST', body: JSON.stringify({ event }) });
  } catch { /* ignore */ }
}