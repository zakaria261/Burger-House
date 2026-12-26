'use client';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useState } from 'react';
import SignIn from './sign-in';

// Each space is loaded on its own: the staff terminal never downloads the manager's screens.
const Cockpit = dynamic(() => import('./cockpit'), { ssr: false });
const Pointage = dynamic(() => import('./pointage'), { ssr: false });
type Role = 'admin' | 'staff';
const ROLE_KEY = 'bh-role';

/**
 * Chooses the space from the role returned by the server. This is only navigation:
 * every API checks the role again, so changing it in the browser grants nothing.
 */
export default function Root() {
  const [role, setRole] = useState<Role | 'signin' | null>(null);
  const [visit, setVisit] = useState(0);
  const check = useCallback(async () => {
    try {
      const response = await fetch('/api/me', { cache: 'no-store' });
      if (response.status === 401) {
        try {
          localStorage.removeItem(ROLE_KEY);
        } catch {}
        return setRole('signin');
      }
      const data = await response.json();
      if (!response.ok || (data.role !== 'admin' && data.role !== 'staff')) throw new Error();
      try {
        localStorage.setItem(ROLE_KEY, data.role);
        // The shared terminal must never keep a copy of the manager's data.
        if (data.role === 'staff') localStorage.removeItem('bh-cache-live');
      } catch {}
      setRole(data.role);
    } catch {
      // Offline: reopen the last space; each one handles the lack of network itself.
      let last: string | null = null;
      try {
        last = localStorage.getItem(ROLE_KEY);
      } catch {}
      setRole(last === 'staff' ? 'staff' : 'admin');
    }
  }, []);
  useEffect(() => {
    // The last space opens at once; the server's answer corrects it if anything changed.
    try {
      const last = localStorage.getItem(ROLE_KEY);
      if (last === 'staff' || last === 'admin') setRole(last);
    } catch {}
    void check();
  }, [check]);
  // The tablet restarts once the server has recognised it again, instead of staying on an error.
  const recheck = useCallback(() => void check().then(() => setVisit((v) => v + 1)), [check]);
  if (role === null) return <div className="boot-screen" aria-label="Chargement" />;
  if (role === 'signin') return <SignIn onAuthenticated={recheck} />;
  if (role === 'staff') return <Pointage key={visit} onSignedOut={recheck} />;
  return <Cockpit onRoleChange={recheck} />;
}
