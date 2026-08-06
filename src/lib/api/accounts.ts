import { invoke } from "@tauri-apps/api/core";

export interface AccountImportPreviewRow {
  row: number;
  appType: string | null;
  displayName: string | null;
  identifierHint: string | null;
  credentialKind: string | null;
  credentialPresent: boolean;
  duplicate: boolean;
  error: "invalid_record" | null;
}

export interface AccountImportPreview {
  previewId: string;
  sourceLabel: string;
  sourceFormat: string;
  expiresAt: number;
  rows: AccountImportPreviewRow[];
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
}

export interface AccountImportResult {
  importedCount: number;
  skippedDuplicateCount: number;
}

export type AccountHealthCategory =
  | "authenticated"
  | "authentication_rejected"
  | "transport_failure"
  | "policy_blocked"
  | "endpoint_unsupported"
  | "unexpected_response";

export interface AccountHealthCheck {
  category: AccountHealthCategory;
  httpStatus: number | null;
  durationMs: number | null;
  checkedAt: number;
}

export interface AccountSummary {
  id: string;
  appType: string;
  credentialKind: string;
  displayName: string;
  identifierHint: string | null;
  endpointConfigured: boolean;
  ownershipAttested: boolean;
  createdAt: number;
  lastHealthCheck: AccountHealthCheck | null;
}

export async function accountSelectImportFile(): Promise<string | null> {
  return invoke<string | null>("account_select_import_file");
}

export async function accountPreviewImport(
  selectionId: string,
): Promise<AccountImportPreview> {
  return invoke<AccountImportPreview>("account_preview_import", {
    selectionId,
  });
}

export async function accountCancelImport(previewId: string): Promise<void> {
  return invoke("account_cancel_import", { previewId });
}

export async function accountConfirmImport(
  previewId: string,
  ownershipAttested: boolean,
): Promise<AccountImportResult> {
  return invoke<AccountImportResult>("account_confirm_import", {
    previewId,
    ownershipAttested,
  });
}

export async function accountList(): Promise<AccountSummary[]> {
  return invoke<AccountSummary[]>("account_list");
}

export async function accountRemove(accountId: string): Promise<boolean> {
  return invoke<boolean>("account_remove", { accountId });
}

export async function accountCheckHealth(
  accountId: string,
): Promise<AccountHealthCheck> {
  return invoke<AccountHealthCheck>("account_check_health", { accountId });
}

export const accountsApi = {
  accountSelectImportFile,
  accountPreviewImport,
  accountCancelImport,
  accountConfirmImport,
  accountList,
  accountRemove,
  accountCheckHealth,
};
