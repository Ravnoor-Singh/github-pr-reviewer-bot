import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEMO_CHANGE_EVENT, SESSION_EXPIRED_EVENT, api, isBundledDemoMode } from '../lib/api';
import type { User } from '../lib/types';

interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  /** True for bundled demo data or a server-issued demo account. Writes are disabled. */
  isDemo: boolean;
  isBundledDemo: boolean;
  loginDemo: () => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [bundledDemo, setBundledDemo] = useState<boolean>(() => isBundledDemoMode());

  useEffect(() => {
    const sync = () => setBundledDemo(isBundledDemoMode());
    window.addEventListener(DEMO_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(DEMO_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Session expired mid-use (a data request came back 401): drop the cached
  // user and every data query so the previous account's repos/reviews cannot
  // bleed into the next session, then send the user back to landing/login.
  useEffect(() => {
    const onSessionExpired = () => {
      if (isBundledDemoMode()) return;
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
      queryClient.setQueryData(['auth', 'me', false], null);
      if (pathname.startsWith('/app')) navigate('/?session=expired', { replace: true });
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [navigate, pathname, queryClient]);

  const meQuery = useQuery({
    queryKey: ['auth', 'me', bundledDemo],
    queryFn: () => api.getMe(),
    retry: false,
    staleTime: 60_000,
    // Revalidate the session when the tab regains focus so an expired
    // session is caught (and routed to landing) instead of failing later.
    refetchOnWindowFocus: true,
  });

  const loginDemo = useCallback(async (): Promise<User> => {
    const user = await api.loginDemo();
    setBundledDemo(isBundledDemoMode());
    // Never show a previous account's cached data inside the demo.
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
    queryClient.setQueryData(['auth', 'me', isBundledDemoMode()], user);
    await queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    return user;
  }, [queryClient]);

  const logout = useCallback(async (): Promise<void> => {
    await api.logout();
    setBundledDemo(false);
    queryClient.clear();
  }, [queryClient]);

  const refresh = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
  }, [queryClient]);

  const user = meQuery.data ?? null;

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading: meQuery.isLoading,
        isDemo: bundledDemo || (user?.isDemo ?? false),
        isBundledDemo: bundledDemo,
        loginDemo,
        logout,
        refresh,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
