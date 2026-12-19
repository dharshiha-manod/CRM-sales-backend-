import { supabase } from './supabase';
const baseUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
const organizationId = import.meta.env.VITE_ORGANIZATION_ID;

// Sales reps are not allowed to call the manager-wide list endpoints (they would see every rep's data).
// When a module is switched ON for a rep in "Module access", its plain GET list is served from the rep's
// own-data endpoint instead, so the page works and shows only that rep's records. Managers/admins are untouched.
const REP_OWN_DATA: Record<string, { path: string; keepQuery?: boolean }> = {
  '/orders': { path: '/orders/mine' },
  '/collections': { path: '/collections/mine' },
  '/follow-ups': { path: '/follow-ups/mine' },
  '/field-visits': { path: '/field-visits/mine' },
  '/quotations': { path: '/quotations/mine' },
  '/requirements': { path: '/requirements/mine' },
  '/targets': { path: '/targets/mine' },
  '/clients': { path: '/clients/mine', keepQuery: true },
  '/sales-representatives': { path: '/sales-representatives/me' },
  '/activity-logs': { path: '/activity-logs/mine', keepQuery: true },
  '/inventory/overview': { path: '/inventory/overview/mine' },
};

// A rep updates / reschedules only their own follow-ups, through the "mine" routes.
const REP_OWN_WRITES: { method: string; pattern: RegExp; to: string }[] = [
  { method: 'PATCH', pattern: /^\/follow-ups\/([0-9a-f-]{36})$/i, to: '/follow-ups/mine/$1' },
  { method: 'PATCH', pattern: /^\/follow-ups\/([0-9a-f-]{36})\/reschedule$/i, to: '/follow-ups/mine/$1/reschedule' },
];

type MeResponse = { data?: { organization_memberships?: { organization_id: string; status: string; roles?: { code?: string } | null }[] } };
let roleCache: { userId: string; role: Promise<string | null> } | null = null;

// The signed-in user's role, fetched once per user and shared by every request.
function roleOf(userId: string, token: string): Promise<string | null> {
  if (roleCache?.userId === userId) return roleCache.role;
  const role = fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${token}`, 'x-organization-id': organizationId } })
    .then((res) => (res.ok ? (res.json() as Promise<MeResponse>) : null))
    .then((body) => body?.data?.organization_memberships?.find((m) => m.organization_id === organizationId && m.status === 'active')?.roles?.code ?? null)
    .catch(() => null)
    .then((code) => { if (!code && roleCache?.userId === userId) roleCache = null; return code; });
  roleCache = { userId, role };
  return role;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!supabase || !organizationId) throw new Error('Configure Supabase and VITE_ORGANIZATION_ID first.');
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in with Supabase before using master data.');

  let requestPath = path;
  const method = (options.method ?? 'GET').toUpperCase();
  const [pathname, query] = path.split('?');
  const ownRead = method === 'GET' ? REP_OWN_DATA[pathname] : undefined;
  const ownWrite = REP_OWN_WRITES.find((rule) => rule.method === method && rule.pattern.test(pathname));
  if ((ownRead || ownWrite) && (await roleOf(data.session.user.id, data.session.access_token)) === 'sales_representative') {
    if (ownRead) requestPath = ownRead.path + (ownRead.keepQuery && query ? `?${query}` : '');
    else if (ownWrite) requestPath = pathname.replace(ownWrite.pattern, ownWrite.to);
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${requestPath}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${data.session.access_token}`,
        'x-organization-id': organizationId,
        // The industry picked in the header switcher; the API limits every list to it (admins only).
        ...(window.localStorage.getItem('fs-active-industry') ? { 'x-industry-code': window.localStorage.getItem('fs-active-industry') as string } : {}),
        ...options.headers,
      },
    });
  } catch {
    // The browser's raw "Failed to fetch" means the request never reached a
    // server — API is down, wrong VITE_API_URL, or blocked by CORS/network.
    throw new Error(`Can't reach the API at ${baseUrl}. Check that the backend is running and VITE_API_URL is correct.`);
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string; details?: unknown } } | null;
    const error = Object.assign(new Error(body?.error?.message ?? `Request failed (${response.status})`), { details: body?.error?.details });
    throw error;
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}