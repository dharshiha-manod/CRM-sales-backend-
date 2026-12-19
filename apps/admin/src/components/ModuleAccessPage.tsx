import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useIndustry } from '../industry/IndustryContext';
import { CORE_MODULES, defaultAllowed, industryModuleItems } from '../auth/moduleCatalog';
import type { CatalogItem } from '../auth/moduleCatalog';
import './ModuleAccessPage.css';

const ROLES = [
  { code: 'sales_manager', label: 'Sales Manager', blurb: 'Team lead: orders, targets and reports.' },
  { code: 'sales_representative', label: 'Sales Representative', blurb: 'Field user: leads, visits and orders.' },
];
type Loaded = { data: { industryCode: string; roles: Record<string, string[] | null> } };

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

export function ModuleAccessPage() {
  const { activeIndustry, config } = useIndustry();
  const [roleCode, setRoleCode] = useState(ROLES[1].code);
  const [saved, setSaved] = useState<Record<string, string[] | null>>({});
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const items: CatalogItem[] = useMemo(() => [...CORE_MODULES, ...industryModuleItems(activeIndustry)], [activeIndustry]);
  const baseline = useMemo(() => new Set(saved[roleCode] ?? defaultAllowed(roleCode, activeIndustry)), [saved, roleCode, activeIndustry]);
  const isCustom = !!saved[roleCode];
  const dirty = !sameSet(draft, baseline);
  const enabledCount = items.filter((i) => draft.has(i.key)).length;
  const percent = items.length ? Math.round((enabledCount / items.length) * 100) : 0;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, CatalogItem[]>();
    items.filter((i) => !q || i.label.toLowerCase().includes(q)).forEach((i) => map.set(i.group, [...(map.get(i.group) ?? []), i]));
    return [...map.entries()];
  }, [items, query]);

  const load = useCallback(async () => {
    setLoading(true); setMsg(null);
    try {
      const res = await api<Loaded>('/module-access');
      setSaved(res.data.roles);
    } catch (e) { setMsg({ kind: 'err', text: (e as Error).message }); }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load, activeIndustry]);

  useEffect(() => { setDraft(new Set(baseline)); }, [baseline]);

  const toggle = (key: string) => setDraft((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const setGroup = (list: CatalogItem[], on: boolean) => setDraft((prev) => { const n = new Set(prev); list.forEach((i) => (on ? n.add(i.key) : n.delete(i.key))); return n; });
  const toggleCollapse = (group: string) => setCollapsed((prev) => { const n = new Set(prev); if (n.has(group)) n.delete(group); else n.add(group); return n; });

  async function save(allowed: string[] | null) {
    setBusy(true); setMsg(null);
    try {
      await api('/module-access', { method: 'PUT', body: JSON.stringify({ roleCode, allowed }) });
      setSaved((s) => ({ ...s, [roleCode]: allowed }));
      setMsg({ kind: 'ok', text: allowed === null ? 'Reset to the default access.' : 'Access saved. Users see the change the next time they open or refresh the app.' });
    } catch (e) { setMsg({ kind: 'err', text: (e as Error).message }); }
    setBusy(false);
  }

  const role = ROLES.find((r) => r.code === roleCode)!;

  return (
    <div className="ma-page">
      <header className="ma-hero">
        <div>
          <p className="ma-eyebrow">ADMINISTRATION</p>
          <h2>Module access</h2>
          <p className="ma-sub">Control which modules each role can open. Admin and Super Admin always see every module.</p>
        </div>
        <span className="ma-industry" title="Industry these settings apply to">{config.label}</span>
      </header>

      <section className="ma-roles" role="tablist" aria-label="Role">
        {ROLES.map((r) => (
          <button key={r.code} type="button" role="tab" aria-selected={roleCode === r.code} className={`ma-role${roleCode === r.code ? ' is-on' : ''}`} onClick={() => { setRoleCode(r.code); setMsg(null); }}>
            <span className="ma-role-top">
              <strong>{r.label}</strong>
              <em className={saved[r.code] ? 'is-custom' : ''}>{saved[r.code] ? 'Customised' : 'Default'}</em>
            </span>
            <small>{r.blurb}</small>
          </button>
        ))}
      </section>

      <section className="ma-summary">
        <div className="ma-summary-text">
          <strong>{enabledCount}</strong> of {items.length} modules enabled for <strong>{role.label}</strong>{isCustom ? '' : ' (default access)'}
          <div className="ma-bar" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
        </div>
        <input className="ma-search" type="search" placeholder="Search modules…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search modules" />
      </section>

      {loading ? (
        <div className="ma-skeleton"><span /><span /><span /></div>
      ) : groups.length === 0 ? (
        <p className="ma-empty">No modules match “{query}”.</p>
      ) : (
        groups.map(([group, list]) => {
          const on = list.filter((i) => draft.has(i.key)).length;
          const isCollapsed = collapsed.has(group) && !query.trim();
          return (
            <section key={group} className="ma-card">
              <header className="ma-card-head">
                <button type="button" className="ma-collapse" onClick={() => toggleCollapse(group)} aria-expanded={!isCollapsed}>
                  <span className={`ma-chevron${isCollapsed ? '' : ' is-open'}`} aria-hidden="true">▸</span>
                  <h3>{group}</h3>
                  <span className={`ma-count${on === list.length ? ' is-full' : on === 0 ? ' is-none' : ''}`}>{on}/{list.length}</span>
                </button>
                <span className="ma-bulk">
                  <button type="button" onClick={() => setGroup(list, true)}>Enable all</button>
                  <button type="button" onClick={() => setGroup(list, false)}>Disable all</button>
                </span>
              </header>
              {!isCollapsed && (
                <div className="ma-grid">
                  {list.map((i) => (
                    <label key={i.key} className={`ma-row${draft.has(i.key) ? ' is-on' : ''}`}>
                      <span className="ma-row-label">{i.label}</span>
                      <input type="checkbox" className="ma-switch" checked={draft.has(i.key)} onChange={() => toggle(i.key)} />
                    </label>
                  ))}
                </div>
              )}
            </section>
          );
        })
      )}

      <p className="ma-note">Dashboard and Notifications are always available. User management and this page are for Admin and Super Admin only.</p>

      <footer className="ma-savebar">
        <div className="ma-savebar-msg">
          {msg ? <span role="status" className={`ma-msg ${msg.kind}`}>{msg.text}</span>
            : dirty ? <span className="ma-dirty"><i /> You have unsaved changes</span>
            : <span className="ma-clean">All changes saved</span>}
        </div>
        <div className="ma-savebar-actions">
          <button type="button" className="ma-btn ghost" disabled={busy || loading || !isCustom} onClick={() => void save(null)}>Reset to defaults</button>
          <button type="button" className="ma-btn" disabled={busy || loading || !dirty} onClick={() => setDraft(new Set(baseline))}>Discard</button>
          <button type="button" className="ma-btn primary" disabled={busy || loading || !dirty} onClick={() => void save([...draft])}>{busy ? 'Saving…' : 'Save access'}</button>
        </div>
      </footer>
    </div>
  );
}