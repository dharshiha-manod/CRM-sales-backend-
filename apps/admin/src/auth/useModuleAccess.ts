import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useCurrentMembership } from './useCurrentMembership';
import { ADMIN_ONLY, ALWAYS_ALLOWED, CORE_MODULES, defaultAllowed, industryModuleItems } from './moduleCatalog';
import { useIndustry } from '../industry/IndustryContext';

type Mine = { data: { role: string; all: boolean; allowed: string[] | null } };

export function useModuleAccess() {
  const { role, isAdminRole, loading: membershipLoading } = useCurrentMembership();
  const { activeIndustry } = useIndustry();
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!role || isAdminRole) { setLoaded(true); return; }
    try {
      const res = await api<Mine>('/module-access/mine');
      setAllowed(res.data.allowed);
    } catch { setAllowed(null); }
    setLoaded(true);
  }, [role, isAdminRole]);

  useEffect(() => { if (!membershipLoading) void load(); }, [membershipLoading, load]);

  const can = (key: string): boolean => {
    if (ALWAYS_ALLOWED.includes(key)) return true;
    if (!role || membershipLoading || !loaded) return false;
    if (isAdminRole) return true;
    if (ADMIN_ONLY.includes(key)) return false;
    const list = allowed ?? defaultAllowed(role, activeIndustry);
    return list.includes(key);
  };

  const knownKeys = [...CORE_MODULES.map((m) => m.key), ...industryModuleItems(activeIndustry).map((m) => m.key)];
  return { can, loaded: loaded && !membershipLoading, reload: load, knownKeys };
}