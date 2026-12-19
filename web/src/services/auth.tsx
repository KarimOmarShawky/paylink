import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { User } from '../lib/types';
import { api, setToken } from './api';

interface AuthState { user: User | null; login: (email: string, password: string) => Promise<User>; register: (body: Record<string, unknown>) => Promise<void>; logout: () => void }
const AuthContext = createContext<AuthState | null>(null);
const storedUser = () => { try { return JSON.parse(sessionStorage.getItem('paylink.user') || 'null') as User | null; } catch { return null; } };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(storedUser);
  const value = useMemo<AuthState>(() => ({
    user,
    login: async (email, password) => {
      const result = await api.login(email, password);
      setToken(result.accessToken); setUser(result.user); sessionStorage.setItem('paylink.user', JSON.stringify(result.user));
      return result.user;
    },
    register: async (body) => { await api.register(body); },
    logout: () => { setToken(null); setUser(null); sessionStorage.removeItem('paylink.user'); },
  }), [user]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export const useAuth = () => { const value = useContext(AuthContext); if (!value) throw new Error('AuthProvider missing'); return value; };
