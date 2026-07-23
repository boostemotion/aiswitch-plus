import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAccountCatalog } from "@/components/settings/useAccountCatalog";
import type { AccountImportPreview } from "@/lib/api/accounts";

const apiMocks = vi.hoisted(() => ({
  accountSelectImportFile: vi.fn(),
  accountPreviewImport: vi.fn(),
  accountCancelImport: vi.fn(),
  accountConfirmImport: vi.fn(),
  accountList: vi.fn(),
  accountRemove: vi.fn(),
  accountCheckHealth: vi.fn(),
}));

vi.mock("@/lib/api/accounts", () => ({
  accountsApi: {
    accountSelectImportFile: (...args: unknown[]) =>
      apiMocks.accountSelectImportFile(...args),
    accountPreviewImport: (...args: unknown[]) =>
      apiMocks.accountPreviewImport(...args),
    accountCancelImport: (...args: unknown[]) =>
      apiMocks.accountCancelImport(...args),
    accountConfirmImport: (...args: unknown[]) =>
      apiMocks.accountConfirmImport(...args),
    accountList: (...args: unknown[]) => apiMocks.accountList(...args),
    accountRemove: (...args: unknown[]) => apiMocks.accountRemove(...args),
    accountCheckHealth: (...args: unknown[]) =>
      apiMocks.accountCheckHealth(...args),
  },
}));

const preview: AccountImportPreview = {
  previewId: "synthetic-preview",
  sourceLabel: "synthetic.json",
  sourceFormat: "json",
  expiresAt: 1_800_000_000,
  rows: [],
  validCount: 1,
  invalidCount: 0,
  duplicateCount: 0,
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  return { queryClient, wrapper };
}

function createDeferred<T>() {
  let resolve: (value: T) => void;
  let reject: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });

  return { promise, resolve: resolve!, reject: reject! };
}

beforeEach(() => {
  for (const mock of Object.values(apiMocks)) {
    mock.mockReset();
  }
  apiMocks.accountList.mockResolvedValue([]);
  apiMocks.accountSelectImportFile.mockResolvedValue(null);
  apiMocks.accountPreviewImport.mockResolvedValue(preview);
  apiMocks.accountCancelImport.mockResolvedValue(undefined);
  apiMocks.accountConfirmImport.mockResolvedValue({
    importedCount: 1,
    skippedDuplicateCount: 0,
  });
  apiMocks.accountRemove.mockResolvedValue(true);
  apiMocks.accountCheckHealth.mockResolvedValue({
    category: "authenticated",
    httpStatus: 200,
    durationMs: 1,
    checkedAt: 1_700_000_000,
  });
});

describe("useAccountCatalog", () => {
  it("does not request a preview when file selection is cancelled", async () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useAccountCatalog(), { wrapper });

    await act(async () => {
      result.current.selectImport();
    });

    await waitFor(() => {
      expect(apiMocks.accountSelectImportFile).toHaveBeenCalledTimes(1);
    });
    expect(apiMocks.accountPreviewImport).not.toHaveBeenCalled();
    expect(result.current.preview).toBeNull();
  });

  it("preserves a failed confirmation preview for a successful retry", async () => {
    apiMocks.accountSelectImportFile.mockResolvedValue("selection-token");
    apiMocks.accountConfirmImport.mockRejectedValueOnce(
      new Error("synthetic failure"),
    );
    const { queryClient, wrapper } = createWrapper();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useAccountCatalog(), { wrapper });

    act(() => {
      result.current.selectImport();
    });
    await waitFor(() => expect(result.current.preview).toEqual(preview));

    act(() => {
      result.current.confirmPreview(true);
    });
    await waitFor(() => {
      expect(result.current.operationError).toBe(true);
      expect(apiMocks.accountConfirmImport).toHaveBeenLastCalledWith(
        "synthetic-preview",
        true,
      );
    });
    expect(result.current.preview).toEqual(preview);
    expect(invalidateQueries).not.toHaveBeenCalled();

    act(() => {
      result.current.confirmPreview(true);
    });
    await waitFor(() => {
      expect(apiMocks.accountConfirmImport).toHaveBeenCalledTimes(2);
      expect(apiMocks.accountConfirmImport).toHaveBeenLastCalledWith(
        "synthetic-preview",
        true,
      );
      expect(result.current.preview).toBeNull();
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["account-catalog"],
    });
  });

  it("clears confirmed previews and invalidates the account catalog", async () => {
    apiMocks.accountSelectImportFile.mockResolvedValue("selection-token");
    const { queryClient, wrapper } = createWrapper();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useAccountCatalog(), { wrapper });

    act(() => {
      result.current.selectImport();
    });
    await waitFor(() => expect(result.current.preview).toEqual(preview));

    act(() => {
      result.current.confirmPreview(true);
    });
    await waitFor(() => expect(result.current.preview).toBeNull());
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["account-catalog"],
    });
  });

  it("invalidates the catalog only after a remove or health check succeeds", async () => {
    const remove = createDeferred<boolean>();
    const health = createDeferred<{
      category: "authenticated";
      httpStatus: number;
      durationMs: number;
      checkedAt: number;
    }>();
    apiMocks.accountRemove.mockReturnValue(remove.promise);
    apiMocks.accountCheckHealth.mockReturnValue(health.promise);
    const { queryClient, wrapper } = createWrapper();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useAccountCatalog(), { wrapper });

    act(() => {
      result.current.removeAccount("synthetic-account");
    });
    await waitFor(() => {
      expect(apiMocks.accountRemove.mock.calls[0]?.[0]).toBe(
        "synthetic-account",
      );
    });
    expect(invalidateQueries).not.toHaveBeenCalled();

    await act(async () => {
      remove.resolve(true);
    });
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.checkHealth("synthetic-account");
    });
    await waitFor(() => {
      expect(apiMocks.accountCheckHealth.mock.calls[0]?.[0]).toBe(
        "synthetic-account",
      );
    });
    expect(invalidateQueries).toHaveBeenCalledTimes(1);

    await act(async () => {
      health.resolve({
        category: "authenticated",
        httpStatus: 200,
        durationMs: 1,
        checkedAt: 1_700_000_000,
      });
    });
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledTimes(2));
    expect(invalidateQueries).toHaveBeenLastCalledWith({
      queryKey: ["account-catalog"],
    });
  });

  it("does not invalidate the catalog after a failed remove or health check", async () => {
    const remove = createDeferred<boolean>();
    const health = createDeferred<{
      category: "authenticated";
      httpStatus: number;
      durationMs: number;
      checkedAt: number;
    }>();
    apiMocks.accountRemove.mockReturnValue(remove.promise);
    apiMocks.accountCheckHealth.mockReturnValue(health.promise);
    const { queryClient, wrapper } = createWrapper();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useAccountCatalog(), { wrapper });

    act(() => {
      result.current.removeAccount("synthetic-account");
    });
    await waitFor(() =>
      expect(apiMocks.accountRemove).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      remove.reject(new Error("synthetic remove failure"));
    });
    await waitFor(() => expect(result.current.operationError).toBe(true));
    expect(invalidateQueries).not.toHaveBeenCalled();

    act(() => {
      result.current.checkHealth("synthetic-account");
    });
    await waitFor(() => {
      expect(apiMocks.accountCheckHealth).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      health.reject(new Error("synthetic health failure"));
    });
    await waitFor(() => expect(invalidateQueries).not.toHaveBeenCalled());
  });
});
