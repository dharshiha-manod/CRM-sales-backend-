import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useCurrentMembership } from '../auth/useCurrentMembership';
import { useIndustry } from '../industry/IndustryContext';
import { INDUSTRY_CONFIGS } from '../industry/mockData';
import { kpiClick } from '../lib/kpiClick';
import './MasterDataPages.css';
import './ActivityLogPage.css';

type LogRow = {
  id: string; created_at: string; user_name: string | null; user_email: string | null; user_role: string | null;
  module: string; action: string; detail: string | null; ip_address: string | null; industry_name: string | null;
};
type Summary = {
  total_events: number; today_count: number; users_active: number; module_count: number; today: string;
  users_list: { name: string; count: number; type: 'Industry user' | 'Visiting' }[];
  modules_list: { name: string; count: number }[];
};
type Report = { data: LogRow[]; total: number; summary: Summary };

const PER_PAGE = 30;
const when = (v: string) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(new Date(v));
const roleLabel = (r: string | null) => (r ? r.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
const ymd = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export function ActivityLogPage() {
  const { activeIndustry } = useIndustry();
  const { role } = useCurrentMembership();
  const isSuper = role === 'super_admin';
  const config = INDUSTRY_CONFIGS[activeIndustry];

  const [scope, setScope] = useState<'industry' | 'all'>('industry'); // Super Admin mattum
  const [view, setView] = useState<'all' | 'auth'>('all');            // Super Admin mattum
  const showAll = isSuper && scope === 'all';
  const authView = isSuper && view === 'auth';

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [user, setUser] = useState('');
  const [module, setModule] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [breakdown, setBreakdown] = useState<'users' | 'modules' | null>(null);

  const [rows, setRows] = useState<LogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const reqId = useRef(0); // pazhaya request response ignore pannum
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { const t = window.setTimeout(() => setSearch(searchInput.trim()), 300); return () => window.clearTimeout(t); }, [searchInput]);

  const fetchPage = useCallback(async (p: number, reset: boolean) => {
    const id = ++reqId.current;
    if (reset) setLoading(true); else setLoadingMore(true);
    setError('');
    try {
      const qs = new URLSearchParams({ industry: activeIndustry, page: String(p), limit: String(PER_PAGE) });
      if (showAll) qs.set('scope', 'all');
      if (authView) qs.set('view', 'auth');
      if (user) qs.set('user', user);
      if (module) qs.set('module', module);
      if (search) qs.set('search', search);
      if (from) qs.set('date_from', from);
      if (to) qs.set('date_to', to);
      const res = await api<Report>(`/activity-logs?${qs.toString()}`);
      if (id !== reqId.current) return;
      setRows((prev) => (reset ? res.data : [...prev, ...res.data]));
      setTotal(res.total);
      setSummary(res.summary);
      setPage(p);
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : 'Could not load the activity log.');
    } finally {
      if (id === reqId.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [activeIndustry, showAll, authView, user, module, search, from, to]);

  // Filter / industry / scope maarina, newest logs la irundhu thirumba aarambikkum
  useEffect(() => { void fetchPage(1, true); if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [fetchPage]);

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (loading || loadingMore || rows.length >= total) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 80) void fetchPage(page + 1, false);
  };

  const quick = (back: number | null) => { if (back === null) { setFrom(''); setTo(''); } else { setTo(ymd(new Date())); setFrom(ymd(new Date(Date.now() - back * 86400000))); } };
  const clearAll = () => { setSearchInput(''); setSearch(''); setUser(''); setModule(''); setFrom(''); setTo(''); setBreakdown(null); };
  const hasFilter = !!(searchInput || user || module || from || to);

  const exportCsv = () => {
    const head = ['Date & Time', ...(showAll ? ['Industry'] : []), 'User', 'Email', 'Role', 'Module', 'Action', 'Detail', 'IP Address'];
    const cell = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines = rows.map((r) => [when(r.created_at), ...(showAll ? [r.industry_name ?? 'Untagged'] : []), r.user_name ?? 'Not recorded', r.user_email ?? '', roleLabel(r.user_role), r.module, r.action, r.detail ?? '', r.ip_address ?? ''].map(cell).join(','));
    const url = URL.createObjectURL(new Blob([[head.map(cell).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `activity-log-${ymd(new Date())}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  const list: { name: string; count: number; type?: 'Industry user' | 'Visiting' }[] = breakdown === 'users' ? summary?.users_list ?? [] : breakdown === 'modules' ? summary?.modules_list ?? [] : [];

  return (
    <section className="page-panel master-page activity-log">
      <div className="page-panel-heading">
        <div>
          <p className="eyebrow">{showAll ? 'ALL INDUSTRIES' : config.label.toUpperCase()} · AUDIT TRAIL</p>
          <h2>Activity log</h2>
          <p>{isSuper ? 'Every create, update, delete, login and logout.' : `Every change made by your ${config.label} team.`}</p>
        </div>
        <div style={{ display: 'flex', gap: '.5rem' }}>
          <button className="quiet-button" type="button" onClick={exportCsv} disabled={!rows.length}>Export CSV</button>
          <button className="quiet-button" type="button" onClick={() => void fetchPage(1, true)} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>

      {isSuper && (
        <>
          <div className="al-scope">
            <button type="button" aria-pressed={scope === 'industry'} onClick={() => setScope('industry')}>This industry</button>
            <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All industries</button>
            <small>{scope === 'all' ? 'Logs from every industry' : `Logs of ${config.label} only`}</small>
          </div>
          <div className="al-scope">
            <button type="button" aria-pressed={view === 'all'} onClick={() => setView('all')}>All activity</button>
            <button type="button" aria-pressed={view === 'auth'} onClick={() => setView('auth')}>Login / Logout</button>
          </div>
        </>
      )}

      {summary && (
        <div className="kpi-grid lead-kpi-grid">
          <div className="kpi-card" data-tone="ink" {...kpiClick(!hasFilter && !breakdown, clearAll)}><div className="kpi-icon">≡</div><div><span>Total events</span><strong>{summary.total_events}</strong></div></div>
          <div className="kpi-card" data-tone="amber" {...kpiClick(from === summary.today && to === summary.today, () => { setFrom(summary.today); setTo(summary.today); })}><div className="kpi-icon">◷</div><div><span>Today</span><strong>{summary.today_count}</strong></div></div>
          <div className="kpi-card" data-tone="green" {...kpiClick(breakdown === 'users', () => setBreakdown(breakdown === 'users' ? null : 'users'))}><div className="kpi-icon">♙</div><div><span>Users</span><strong>{summary.users_list.length}</strong><small>{summary.users_active} with activity</small></div></div>
          <div className="kpi-card" data-tone="blue" {...kpiClick(breakdown === 'modules', () => setBreakdown(breakdown === 'modules' ? null : 'modules'))}><div className="kpi-icon">▣</div><div><span>Modules</span><strong>{summary.module_count}</strong></div></div>
        </div>
      )}

      {breakdown && summary && (
        <div className="al-breakdown">
          <header><strong>{breakdown === 'users' ? 'Users' : 'Modules'} ({list.length})</strong><button className="link-button" type="button" onClick={() => setBreakdown(null)}>Close</button></header>
          <ul>
            {list.map((x) => (
              <li key={x.name}>
                <span>{x.name}</span>
                {x.type && <span className={`status-badge ${x.type === 'Industry user' ? 'status-completed' : 'status-pending'}`}>{x.type}</span>}
                <span>{x.count === 0 ? 'No activity yet' : `${x.count} events`}</span>
                <button className="link-button" type="button" disabled={x.count === 0} onClick={() => { if (breakdown === 'users') setUser(x.name); else setModule(x.name); setBreakdown(null); }}>View logs</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="master-toolbar">
        <div className="master-search">
          <input type="search" value={searchInput} placeholder="Search action, detail, user or email" onChange={(e) => setSearchInput(e.target.value)} />
          <input type="search" value={user} placeholder="User" onChange={(e) => setUser(e.target.value)} />
          <input type="search" value={module} placeholder="Module" onChange={(e) => setModule(e.target.value)} />
          <span className="al-dates">
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            <span>to</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </span>
          <button type="button" className="link-button" onClick={() => quick(0)}>Today</button>
          <button type="button" className="link-button" onClick={() => quick(6)}>7 days</button>
          <button type="button" className="link-button" onClick={() => quick(29)}>30 days</button>
          <button type="button" className="link-button" onClick={clearAll} disabled={!hasFilter}>Clear filters</button>
        </div>
      </div>

      {error && <p className="error-message">{error}</p>}
      {loading ? <p>Loading activity log…</p> : rows.length === 0 ? (
        <div className="empty-state empty-state-lg">
          <div className="empty-state-icon">≡</div>
          <h3>{hasFilter ? 'No logs match your filters' : 'No activity yet'}</h3>
          <p>{hasFilter ? 'Try clearing the filters.' : 'Actions will appear here as your team works.'}</p>
        </div>
      ) : (
        <>
          <p className="al-foot" style={{ textAlign: 'left', padding: '0 0 .4rem' }}>Showing {rows.length} of {total} logs. Scroll down to load older logs.</p>
          <div className="al-scroll" ref={scrollRef} onScroll={onScroll}>
            <table>
              <thead>
                <tr>
                  <th>Date &amp; time</th>{showAll && <th>Industry</th>}<th>User</th><th>Role</th>
                  {authView ? <th>Event</th> : <><th>Module</th><th>Action</th><th>Detail</th></>}
                  <th>IP address</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.created_at)}</td>
                    {showAll && <td>{r.industry_name ?? <span className="status-badge status-pending">Untagged</span>}</td>}
                    <td><strong>{r.user_name ?? 'Not recorded'}</strong>{r.user_email && <small>{r.user_email}</small>}</td>
                    <td>{roleLabel(r.user_role)}</td>
                    {authView
                      ? <td><span className={`status-badge ${r.action === 'Login' ? 'status-completed' : 'status-cancelled'}`}>{r.action}</span></td>
                      : <><td>{r.module}</td><td>{r.action}</td><td>{r.detail ?? '—'}</td></>}
                    <td>{r.ip_address ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loadingMore && <div className="al-foot">Loading older logs…</div>}
            {!loadingMore && rows.length >= total && <div className="al-foot">— End of activity log —</div>}
          </div>
        </>
      )}
    </section>
  );
}