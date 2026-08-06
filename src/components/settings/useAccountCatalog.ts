import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountsApi } from "@/lib/api/accounts";
import type { AccountImportPreview } from "@/lib/api/accounts";

const accountQueryKey = ["account-catalog"] as const;

export function useAccountCatalog() {
  const queryClient = useQueryClient();
  const [preview, setPreview] = useState<AccountImportPreview | null>(null);

  const accountsQuery = useQuery({
    queryKey: accountQueryKey,
    queryFn: accountsApi.accountList,
    staleTime: 30_000,
  });

  const selectImportMutation = useMutation({
    mutationFn: async () => {
      const selectionId = await accountsApi.accountSelectImportFile();
      return selectionId ? accountsApi.accountPreviewImport(selectionId) : null;
    },
    onSuccess: (nextPreview) => setPreview(nextPreview),
  });

  const cancelImportMutation = useMutation({
    mutationFn: (previewId: string) =>
      accountsApi.accountCancelImport(previewId),
    onSuccess: () => setPreview(null),
  });

  const confirmImportMutation = useMutation({
    mutationFn: ({
      previewId,
      ownershipAttested,
    }: {
      previewId: string;
      ownershipAttested: boolean;
    }) => accountsApi.accountConfirmImport(previewId, ownershipAttested),
    onSuccess: async () => {
      setPreview(null);
      await queryClient.invalidateQueries({ queryKey: accountQueryKey });
    },
  });

  const removeAccountMutation = useMutation({
    mutationFn: accountsApi.accountRemove,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountQueryKey });
    },
  });

  const checkHealthMutation = useMutation({
    mutationFn: accountsApi.accountCheckHealth,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountQueryKey });
    },
  });

  const selectImport = useCallback(() => {
    selectImportMutation.mutate();
  }, [selectImportMutation]);

  const cancelPreview = useCallback(() => {
    if (preview && !cancelImportMutation.isPending) {
      cancelImportMutation.mutate(preview.previewId);
    }
  }, [cancelImportMutation, preview]);

  const confirmPreview = useCallback(
    (ownershipAttested: boolean) => {
      if (preview && !confirmImportMutation.isPending) {
        confirmImportMutation.mutate({
          previewId: preview.previewId,
          ownershipAttested,
        });
      }
    },
    [confirmImportMutation, preview],
  );

  const isManagingAccount =
    removeAccountMutation.isPending || checkHealthMutation.isPending;

  return {
    accounts: accountsQuery.data ?? [],
    isLoadingAccounts: accountsQuery.isLoading,
    isAccountsError: accountsQuery.isError,
    preview,
    selectImport,
    cancelPreview,
    confirmPreview,
    removeAccount: removeAccountMutation.mutate,
    checkHealth: checkHealthMutation.mutate,
    isSelectingImport: selectImportMutation.isPending,
    isCancellingPreview: cancelImportMutation.isPending,
    isConfirmingImport: confirmImportMutation.isPending,
    isManagingAccount,
    removingAccountId: removeAccountMutation.isPending
      ? removeAccountMutation.variables
      : null,
    checkingAccountId: checkHealthMutation.isPending
      ? checkHealthMutation.variables
      : null,
    operationError:
      selectImportMutation.isError ||
      cancelImportMutation.isError ||
      confirmImportMutation.isError ||
      removeAccountMutation.isError ||
      checkHealthMutation.isError,
  };
}
