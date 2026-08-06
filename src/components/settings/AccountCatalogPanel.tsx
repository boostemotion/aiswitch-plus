import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Loader2,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AccountHealthCategory } from "@/lib/api/accounts";
import { useAccountCatalog } from "./useAccountCatalog";

const healthVariant: Record<
  AccountHealthCategory,
  "default" | "secondary" | "outline"
> = {
  authenticated: "default",
  authentication_rejected: "outline",
  transport_failure: "secondary",
  policy_blocked: "secondary",
  endpoint_unsupported: "secondary",
  unexpected_response: "secondary",
};

function isAccountHealthCategory(
  value: string,
): value is AccountHealthCategory {
  return value in healthVariant;
}

function supportsManualHealthCheck(
  appType: string,
  credentialKind: string,
): boolean {
  return (
    ["claude", "claude-desktop", "codex", "gemini", "antigravity"].includes(
      appType,
    ) && ["api_key", "access_token", "id_token"].includes(credentialKind)
  );
}

export function AccountCatalogPanel() {
  const { t } = useTranslation();
  const [ownershipAttested, setOwnershipAttested] = useState(false);
  const expiredPreviewId = useRef<string | null>(null);
  const {
    accounts,
    isLoadingAccounts,
    isAccountsError,
    preview,
    selectImport,
    cancelPreview,
    confirmPreview,
    removeAccount,
    checkHealth,
    isSelectingImport,
    isCancellingPreview,
    isConfirmingImport,
    isManagingAccount,
    removingAccountId,
    checkingAccountId,
    operationError,
  } = useAccountCatalog();

  useEffect(() => {
    if (operationError) {
      toast.error(t("settings.authCenter.accountCatalog.operationFailed"));
    }
  }, [operationError, t]);

  useEffect(() => {
    setOwnershipAttested(false);
  }, [preview?.previewId]);

  useEffect(() => {
    if (!preview) {
      expiredPreviewId.current = null;
      return undefined;
    }
    if (expiredPreviewId.current === preview.previewId) {
      return undefined;
    }

    const timeout = window.setTimeout(
      () => {
        expiredPreviewId.current = preview.previewId;
        toast.error(t("settings.authCenter.accountCatalog.previewExpired"));
        cancelPreview();
      },
      Math.max(0, preview.expiresAt * 1000 - Date.now()),
    );

    return () => window.clearTimeout(timeout);
  }, [cancelPreview, preview, t]);

  const handleRemove = (accountId: string, displayName: string) => {
    if (
      window.confirm(
        t("settings.authCenter.accountCatalog.removeConfirm", {
          name: displayName,
        }),
      )
    ) {
      removeAccount(accountId);
    }
  };

  const healthLabel = (category: string) => {
    if (!isAccountHealthCategory(category)) {
      return t("settings.authCenter.accountCatalog.health.unexpected_response");
    }
    return t(`settings.authCenter.accountCatalog.health.${category}`);
  };

  return (
    <section className="rounded-xl border border-border/60 bg-card/60 p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
            <h4 className="font-medium">
              {t("settings.authCenter.accountCatalog.title")}
            </h4>
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {t("settings.authCenter.accountCatalog.description")}
          </p>
        </div>
        <Button
          type="button"
          onClick={selectImport}
          disabled={isSelectingImport || Boolean(preview)}
        >
          {isSelectingImport ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Upload className="h-4 w-4" aria-hidden="true" />
          )}
          {t("settings.authCenter.accountCatalog.import")}
        </Button>
      </div>

      <p className="mt-4 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
        {t("settings.authCenter.accountCatalog.safetyNotice")}
      </p>

      <div className="mt-6 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h5 className="text-sm font-medium">
            {t("settings.authCenter.accountCatalog.importedAccounts")}
          </h5>
          <Badge variant="secondary">{accounts.length}</Badge>
        </div>

        {isLoadingAccounts ? (
          <div className="flex items-center gap-2 py-5 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common.loading")}
          </div>
        ) : isAccountsError ? (
          <p className="py-5 text-sm text-destructive" role="alert">
            {t("settings.authCenter.accountCatalog.operationFailed")}
          </p>
        ) : accounts.length === 0 ? (
          <p className="py-5 text-sm text-muted-foreground">
            {t("settings.authCenter.accountCatalog.empty")}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  {t("settings.authCenter.accountCatalog.account")}
                </TableHead>
                <TableHead>
                  {t("settings.authCenter.accountCatalog.credential")}
                </TableHead>
                <TableHead>
                  {t("settings.authCenter.accountCatalog.lastCheck")}
                </TableHead>
                <TableHead className="text-right">
                  {t("common.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((account) => (
                <TableRow key={account.id}>
                  <TableCell>
                    <div className="font-medium">{account.displayName}</div>
                    <div className="text-xs text-muted-foreground">
                      {account.appType}
                      {account.identifierHint
                        ? ` · ${account.identifierHint}`
                        : ""}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {account.credentialKind}
                    {account.endpointConfigured
                      ? ` · ${t("settings.authCenter.accountCatalog.customEndpoint")}`
                      : ""}
                  </TableCell>
                  <TableCell>
                    {account.lastHealthCheck ? (
                      <Badge
                        variant={
                          isAccountHealthCategory(
                            account.lastHealthCheck.category,
                          )
                            ? healthVariant[account.lastHealthCheck.category]
                            : "secondary"
                        }
                      >
                        {healthLabel(account.lastHealthCheck.category)}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {t("settings.authCenter.accountCatalog.notChecked")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {supportsManualHealthCheck(
                        account.appType,
                        account.credentialKind,
                      ) ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => checkHealth(account.id)}
                          disabled={isManagingAccount}
                          aria-label={t(
                            "settings.authCenter.accountCatalog.checkOne",
                            { name: account.displayName },
                          )}
                        >
                          {checkingAccountId === account.id ? (
                            <Loader2
                              className="h-4 w-4 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Stethoscope
                              className="h-4 w-4"
                              aria-hidden="true"
                            />
                          )}
                          {t("settings.authCenter.accountCatalog.check")}
                        </Button>
                      ) : (
                        <span className="self-center text-xs text-muted-foreground">
                          {t(
                            "settings.authCenter.accountCatalog.healthUnavailable",
                          )}
                        </span>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() =>
                          handleRemove(account.id, account.displayName)
                        }
                        disabled={isManagingAccount}
                        aria-label={t(
                          "settings.authCenter.accountCatalog.remove",
                          { name: account.displayName },
                        )}
                      >
                        {removingAccountId === account.id ? (
                          <Loader2
                            className="h-4 w-4 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        )}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Dialog
        open={Boolean(preview)}
        onOpenChange={(open) => {
          if (!open && !isCancellingPreview && !isConfirmingImport) {
            cancelPreview();
          }
        }}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {t("settings.authCenter.accountCatalog.previewTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.authCenter.accountCatalog.previewDescription")}
            </DialogDescription>
          </DialogHeader>

          {preview && (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge variant="outline">
                  {t("settings.authCenter.accountCatalog.validCount", {
                    count: preview.validCount,
                  })}
                </Badge>
                {preview.invalidCount > 0 && (
                  <Badge variant="outline">
                    {t("settings.authCenter.accountCatalog.invalidCount", {
                      count: preview.invalidCount,
                    })}
                  </Badge>
                )}
                {preview.duplicateCount > 0 && (
                  <Badge variant="outline">
                    {t("settings.authCenter.accountCatalog.duplicateCount", {
                      count: preview.duplicateCount,
                    })}
                  </Badge>
                )}
              </div>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      {t("settings.authCenter.accountCatalog.row")}
                    </TableHead>
                    <TableHead>
                      {t("settings.authCenter.accountCatalog.account")}
                    </TableHead>
                    <TableHead>
                      {t("settings.authCenter.accountCatalog.credential")}
                    </TableHead>
                    <TableHead>
                      {t("settings.authCenter.accountCatalog.status")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((row) => (
                    <TableRow key={row.row}>
                      <TableCell>{row.row}</TableCell>
                      <TableCell>
                        {row.displayName ?? row.appType ?? t("common.unknown")}
                        {row.identifierHint && (
                          <span className="block text-xs text-muted-foreground">
                            {row.identifierHint}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{row.credentialKind ?? "—"}</TableCell>
                      <TableCell>
                        {row.error ? (
                          <span
                            className="text-xs text-destructive"
                            role="status"
                          >
                            {t(
                              "settings.authCenter.accountCatalog.invalidRecord",
                            )}
                          </span>
                        ) : row.duplicate ? (
                          <span className="text-xs text-muted-foreground">
                            {t("settings.authCenter.accountCatalog.duplicate")}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t("settings.authCenter.accountCatalog.ready")}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <div className="flex items-start gap-3 rounded-lg border border-border/60 p-4 text-sm">
                <Checkbox
                  id="account-import-attestation"
                  checked={ownershipAttested}
                  onCheckedChange={(value) =>
                    setOwnershipAttested(value === true)
                  }
                />
                <label
                  htmlFor="account-import-attestation"
                  className="cursor-pointer"
                >
                  {t("settings.authCenter.accountCatalog.attestation")}
                </label>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={cancelPreview}
              disabled={isCancellingPreview || isConfirmingImport}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => confirmPreview(ownershipAttested)}
              disabled={
                !ownershipAttested ||
                !preview ||
                isConfirmingImport ||
                isCancellingPreview
              }
            >
              {isConfirmingImport && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              {t("settings.authCenter.accountCatalog.confirmImport")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
