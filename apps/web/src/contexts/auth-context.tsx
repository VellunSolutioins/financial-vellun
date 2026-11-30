'use client';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { SESSION_EXPIRED_EVENT } from '@/lib/api-client';
import { type User, getMe, logout as logoutApi } from '@/lib/auth';
import { type SubscriptionAccess, getSubscription } from '@/lib/billing';
import { type FeatureFlags, allFeaturesOff, getFeatures } from '@/lib/features';
import { clearTransactionsCache } from '@/hooks/useTransactions';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  subscriptionAccess: SubscriptionAccess | null;
  /** Funcionalidades ligadas no /ops. `null` enquanto carrega (ou sem usuário). */
  features: FeatureFlags | null;
  /**
   * A sessão de quem estava logado acabou com o app aberto (a API recusou
   * mesmo depois de tentar renovar). Volta a `false` no próximo login.
   */
  sessionExpired: boolean;
  setUser: (user: User | null) => void;
  refreshSubscriptionAccess: () => Promise<void>;
  refreshFeatures: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  subscriptionAccess: null,
  features: null,
  sessionExpired: false,
  setUser: () => {},
  refreshSubscriptionAccess: async () => {},
  refreshFeatures: async () => {},
  logout: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [subscriptionAccess, setSubscriptionAccess] = useState<SubscriptionAccess | null>(null);
  const [features, setFeatures] = useState<FeatureFlags | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  // Login e cadastro entram por aqui: uma sessão nova apaga o aviso da anterior.
  const setUser = useCallback((next: User | null) => {
    if (next) setSessionExpired(false);
    setUserState(next);
  }, []);

  // O listener abaixo é registrado uma vez; a ref dá a ele o usuário atual.
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  // Sessão encerrada com o app aberto: esquece o usuário e o que estava em
  // memória. O layout do app leva ao login com o aviso. Quem não estava
  // logado (página pública chamando a API) não é afetado.
  useEffect(() => {
    const onExpired = () => {
      if (!userRef.current) return;
      clearTransactionsCache();
      setSubscriptionAccess(null);
      setSessionExpired(true);
      setUserState(null);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const refreshSubscriptionAccess = useCallback(async () => {
    try {
      const state = await getSubscription();
      setSubscriptionAccess(state.access);
    } catch {
      setSubscriptionAccess(null);
    }
  }, []);

  // Em caso de erro, trata tudo como desligado: as rotas com flag mostram o
  // dashboard em vez de uma página que a API recusaria de qualquer forma.
  const refreshFeatures = useCallback(async () => {
    try {
      setFeatures(await getFeatures());
    } catch {
      setFeatures(allFeaturesOff());
    }
  }, []);

  useEffect(() => {
    getMe()
      .then((u) => {
        setUser(u);
        void refreshSubscriptionAccess();
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, [refreshSubscriptionAccess]);

  // Lançamentos guardados em memória são de um usuário só: troca ou saída esquece tudo.
  const userId = user?.id ?? null;
  useEffect(() => {
    clearTransactionsCache();
  }, [userId]);

  // Pelo id, e não dentro do `getMe`: login e cadastro chamam `setUser` direto.
  useEffect(() => {
    setFeatures(null);
    if (userId) void refreshFeatures();
  }, [userId, refreshFeatures]);

  const logout = async () => {
    await logoutApi();
    clearTransactionsCache();
    setUser(null);
    setSubscriptionAccess(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        subscriptionAccess,
        features,
        sessionExpired,
        setUser,
        refreshSubscriptionAccess,
        refreshFeatures,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
