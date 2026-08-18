import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authApi, settingsApi } from "@/lib/api";

type LoginState = "idle" | "waiting" | "success" | "error";

export function useAntigravityOauth() {
  const queryClient = useQueryClient();
  const queryKey = ["antigravity-oauth-status"];
  const [loginState, setLoginState] = useState<LoginState>("idle");
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);

  const { data: status, refetch: refetchStatus } = useQuery({
    queryKey,
    queryFn: authApi.antigravityOAuthGetStatus,
    staleTime: 30_000,
  });

  const loginMutation = useMutation({
    mutationFn: async () => {
      const start = await authApi.antigravityOAuthStartLogin();
      setLoginState("waiting");
      setError(null);
      await settingsApi.openExternal(start.authorization_url);
      return authApi.antigravityOAuthWaitForLogin();
    },
    onSuccess: async () => {
      setLoginState("success");
      await refetchStatus();
      await queryClient.invalidateQueries({ queryKey });
      setLoginState("idle");
    },
    onError: (cause) => {
      if (cancelledRef.current) {
        cancelledRef.current = false;
        setLoginState("idle");
        setError(null);
        return;
      }
      setLoginState("error");
      setError(cause instanceof Error ? cause.message : String(cause));
    },
  });

  const cancelLogin = useCallback(async () => {
    cancelledRef.current = true;
    await authApi.antigravityOAuthCancelLogin();
    setLoginState("idle");
    setError(null);
  }, []);

  const removeMutation = useMutation({
    mutationFn: authApi.antigravityOAuthRemoveAccount,
    onSuccess: async () => {
      await refetchStatus();
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
  });

  const defaultMutation = useMutation({
    mutationFn: authApi.antigravityOAuthSetDefaultAccount,
    onSuccess: async () => {
      await refetchStatus();
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
  });

  const logoutMutation = useMutation({
    mutationFn: authApi.antigravityOAuthLogout,
    onSuccess: async () => {
      await refetchStatus();
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
  });

  useEffect(() => {
    return () => {
      if (loginState === "waiting") {
        void authApi.antigravityOAuthCancelLogin();
      }
    };
  }, [loginState]);

  const accounts = status?.accounts ?? [];
  return {
    accounts,
    defaultAccountId: status?.default_account_id ?? null,
    hasAnyAccount: accounts.length > 0,
    isAuthenticated: status?.authenticated ?? false,
    loginState,
    error,
    isWaiting: loginState === "waiting",
    isAddingAccount: loginMutation.isPending,
    isRemovingAccount: removeMutation.isPending,
    isSettingDefaultAccount: defaultMutation.isPending,
    addAccount: () => {
      cancelledRef.current = false;
      setError(null);
      loginMutation.mutate();
    },
    cancelLogin,
    removeAccount: (accountId: string) => removeMutation.mutate(accountId),
    setDefaultAccount: (accountId: string) => defaultMutation.mutate(accountId),
    logout: () => logoutMutation.mutate(),
    refetchStatus,
  };
}
