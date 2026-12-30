import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Package,
  RefreshCw,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";
import type { PiPackageStatus } from "@/lib/api/pi";
import { SettingsBlock } from "./SettingsLayout";

const PI_PACKAGES_QUERY_KEY = ["pi-packages"] as const;

function packageLabel(pkg: PiPackageStatus): string {
  return pkg.name ?? pkg.source;
}

export function PiPackagesSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: PI_PACKAGES_QUERY_KEY,
    queryFn: () => invoke<PiPackageStatus[]>("get_pi_packages"),
  });
  const update = useMutation({
    mutationFn: (pkg: PiPackageStatus) =>
      invoke<PiPackageStatus>("update_pi_package", { source: pkg.source }),
    onSuccess: (updated, pkg) => {
      queryClient.setQueryData<PiPackageStatus[]>(
        PI_PACKAGES_QUERY_KEY,
        (current) =>
          current?.map((item) =>
            item.source === updated.source ? updated : item,
          ),
      );
      const version = updated.installedVersion ?? updated.latestVersion ?? "";
      toast.success(
        t("piPackages.updateSuccess", {
          name: packageLabel(updated),
          version,
        }),
        updated.backupPath
          ? {
              description: t("piPackages.backupSaved", {
                path: updated.backupPath,
              }),
              duration: 6000,
            }
          : undefined,
      );
      if (updated.source !== pkg.source) {
        void queryClient.invalidateQueries({
          queryKey: PI_PACKAGES_QUERY_KEY,
        });
      }
    },
    onError: (error, pkg) => {
      toast.error(t("piPackages.updateFailed", { name: packageLabel(pkg) }), {
        description: extractErrorMessage(error) || String(error),
        duration: 8000,
      });
    },
  });

  const packages = query.data ?? [];
  const updatableCount = packages.filter((pkg) => pkg.updateAvailable).length;
  const updatingSource = update.isPending
    ? update.variables?.source
    : undefined;
  const refreshing = query.isFetching;

  const refresh = () => {
    void query.refetch();
  };

  const statusContent = (pkg: PiPackageStatus) => {
    switch (pkg.status) {
      case "update_available":
        return (
          <span className="inline-flex items-center gap-1.5 font-medium text-warning-text">
            <span className="size-1.5 rounded-full bg-warning-text" />
            {t("piPackages.available", {
              version: pkg.latestVersion ?? "",
            })}
          </span>
        );
      case "up_to_date":
        return (
          <span className="inline-flex items-center gap-1.5 text-fg-2">
            <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-300" />
            {t("piPackages.upToDate")}
          </span>
        );
      case "pinned":
        return (
          <span className="inline-flex items-center gap-1 text-fg-2">
            {t("piPackages.pinned", {
              range: pkg.declaredRange ?? "",
            })}
          </span>
        );
      case "not_installed":
        return (
          <span className="text-fg-3">{t("piPackages.notInstalled")}</span>
        );
      case "unsupported":
        return (
          <span
            className="text-fg-2"
            title={pkg.error ?? t("piPackages.unsupported")}
          >
            {t("piPackages.unsupported")}
          </span>
        );
      default:
        return (
          <span
            className="text-fg-2"
            title={pkg.error ?? t("piPackages.unknown")}
          >
            {t("piPackages.unknown")}
          </span>
        );
    }
  };

  return (
    <div className="space-y-7">
      <SettingsBlock
        title={
          <span className="inline-flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-control bg-subtle text-fg-2">
              <Package className="size-4" />
            </span>
            {t("piPackages.title")}
          </span>
        }
        help={{
          title: t("piPackages.title"),
          body: t("piPackages.description"),
        }}
        actions={
          <div className="flex items-center gap-2">
            {updatableCount > 0 && (
              <span className="rounded-full bg-warning-soft px-2 py-0.5 text-caption font-medium text-warning-text">
                {t("piPackages.updatableCount", { count: updatableCount })}
              </span>
            )}
            <Button
              variant="neutral"
              size="compact"
              onClick={refresh}
              disabled={refreshing || update.isPending}
              title={t("piPackages.refresh")}
              aria-label={t("piPackages.refresh")}
            >
              <RefreshCw
                className={cn("size-3.5", refreshing && "animate-spin")}
              />
              {refreshing
                ? t("piPackages.refreshing")
                : t("piPackages.refresh")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-panel border border-warning/30 bg-warning-soft px-4 py-3 text-caption text-warning-text">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>{t("piPackages.warning")}</span>
          </div>

          <div className="overflow-hidden rounded-panel border border-border bg-surface">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-caption text-fg-3">
                    <th className="w-[42%] px-4 py-2.5 font-medium">
                      {t("piPackages.nameColumn")}
                    </th>
                    <th className="w-[16%] px-3 py-2.5 font-medium">
                      {t("piPackages.versionColumn")}
                    </th>
                    <th className="w-[26%] px-3 py-2.5 font-medium">
                      {t("piPackages.statusColumn")}
                    </th>
                    <th className="w-[16%] px-3 py-2.5 text-right font-medium">
                      {t("piPackages.actionsColumn")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {query.isLoading ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-8 text-center text-fg-3"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="size-4 animate-spin" />
                          {t("piPackages.loading")}
                        </span>
                      </td>
                    </tr>
                  ) : query.isError ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center">
                        <div className="space-y-3">
                          <p className="text-fg-2">
                            {t("piPackages.loadFailed")}
                          </p>
                          {extractErrorMessage(query.error) && (
                            <p className="text-caption text-fg-3">
                              {extractErrorMessage(query.error)}
                            </p>
                          )}
                          <Button
                            variant="neutral"
                            size="compact"
                            onClick={refresh}
                          >
                            {t("piPackages.retry")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ) : packages.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-8 text-center text-fg-3"
                      >
                        {t("piPackages.empty")}
                      </td>
                    </tr>
                  ) : (
                    packages.map((pkg) => {
                      const isUpdating = updatingSource === pkg.source;
                      const busy = update.isPending;
                      const label = packageLabel(pkg);
                      return (
                        <tr
                          key={pkg.source}
                          data-package-source={pkg.source}
                          className="align-middle"
                        >
                          <td className="px-4 py-3">
                            <div className="min-w-0">
                              <div className="truncate font-medium text-fg-1">
                                {label}
                              </div>
                              <div
                                className="mt-0.5 truncate text-caption text-fg-3"
                                title={pkg.source}
                              >
                                {pkg.source}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3 tabular-nums text-fg-2">
                            {pkg.installedVersion ?? "—"}
                          </td>
                          <td className="px-3 py-3 text-caption">
                            {statusContent(pkg)}
                          </td>
                          <td className="px-3 py-3 text-right">
                            {pkg.updateAvailable ? (
                              <Button
                                variant="default"
                                size="compact"
                                disabled={busy}
                                onClick={() => update.mutate(pkg)}
                                title={`${t("piPackages.update")} ${label}`}
                              >
                                {isUpdating && (
                                  <Loader2 className="mr-1 size-3.5 animate-spin" />
                                )}
                                {isUpdating
                                  ? t("piPackages.updating")
                                  : t("piPackages.update")}
                              </Button>
                            ) : (
                              <span className="inline-block h-8 w-[4.5rem] text-caption text-fg-3">
                                —
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-caption text-fg-3">
            {t("piPackages.readOnlyHint")}
          </p>
        </div>
      </SettingsBlock>
    </div>
  );
}
