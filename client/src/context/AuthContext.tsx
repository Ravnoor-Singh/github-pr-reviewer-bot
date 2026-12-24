import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEMO_CHANGE_EVENT, api, isBundledDemoMode } from '../lib/api';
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

  const meQuery = useQuery({
    queryKey: ['auth', 'me', bundledDemo],
    queryFn: () => api.getMe(),
    retry: false,
    staleTime: 60_000,
  });

  const loginDemo = useCallback(async (): Promise<User> => {
    const user = await api.loginDemo();
    setBundledDemo(isBundledDemoMode());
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
