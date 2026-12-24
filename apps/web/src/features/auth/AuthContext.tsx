import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  requestAccessTokenRefresh,
  setAccessToken,
  setOnAuthLost,
} from '../../lib/api';
import {
  fetchCurrentUserApi,
  loginCustomerApi,
  logoutCustomerApi,
  registerCustomerApi,
} from '../../lib/authApi';
import { notifyAuthEvent, subscribeAuthEvents } from '../../lib/authSync';
import type { AuthUser, LoginPayload, RegisterPayload } from '../../types/auth';

export interface AuthContextValue {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (payload: LoginPayload) => Promise<AuthUser>;
  register: (payload: RegisterPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    setOnAuthLost(() => {
      setUser(null);
    });
    return () => {
      setOnAuthLost(null);
    };
  }, []);

  // Synchronize auth state changes across browser tabs without sharing tokens.
  useEffect(() => {
    let cancelled = false;

    const unsubscribe = subscribeAuthEvents((event) => {
      if (event.type === 'LOGOUT') {
        setAccessToken(null);
        setUser(null);
        return;
      }

      if (event.type === 'AUTH_CHANGED') {
        void (async () => {
          const token = await requestAccessTokenRefresh();
          if (!token || cancelled) return;
          try {
            const me = await fetchCurrentUserApi();
            if (!cancelled) {
              setUser(me.user);
            }
          } catch {
            setAccessToken(null);
            if (!cancelled) {
              setUser(null);
            }
          }
        })();
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Restore session on app startup using the HttpOnly refresh cookie,
  // then load the authoritative profile from GET /api/auth/me.
  // Because requestAccessTokenRefresh() is single-flight, React StrictMode's
  // double effect invocation sends only ONE refresh request.
  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      const token = await requestAccessTokenRefresh();
      if (!token) {
        if (!cancelled) {
          setUser(null);
          setIsLoading(false);
        }
        return;
      }

      try {
        const me = await fetchCurrentUserApi();
        if (!cancelled) {
          setUser(me.user);
        }
      } catch {
        setAccessToken(null);
        if (!cancelled) {
          setUser(null);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void restoreSession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (payload: LoginPayload): Promise<AuthUser> => {
    const res = await loginCustomerApi(payload);
    setAccessToken(res.accessToken);
    setUser(res.user);
    notifyAuthEvent('AUTH_CHANGED');
    return res.user;
  }, []);

  const register = useCallback(async (payload: RegisterPayload): Promise<AuthUser> => {
    const res = await registerCustomerApi(payload);
    setAccessToken(res.accessToken);
    setUser(res.user);
    notifyAuthEvent('AUTH_CHANGED');
    return res.user;
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await logoutCustomerApi();
    } finally {
      setAccessToken(null);
      setUser(null);
      notifyAuthEvent('LOGOUT');
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: user !== null,
      isLoading,
      login,
      register,
      logout,
    }),
    [user, isLoading, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return context;
}
