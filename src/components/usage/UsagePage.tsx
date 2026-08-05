import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useSettings } from "@/hooks/useSettings";
import { UsageDashboard } from "./UsageDashboard";

export function UsagePage() {
  const { t } = useTranslation();
  const { settings, updateSettings, autoSaveSettings } = useSettings();

  const handleRefreshIntervalChange = useCallback(
    async (usageDashboardRefreshIntervalMs: number): Promise<boolean> => {
      if (!settings) return false;

      const previousValue = settings.usageDashboardRefreshIntervalMs;
      updateSettings({ usageDashboardRefreshIntervalMs });

      try {
        const result = await autoSaveSettings({
          usageDashboardRefreshIntervalMs,
        });
        if (result) return true;
      } catch (error) {
        console.error("[UsagePage] Failed to save refresh interval", error);
      }

      updateSettings({ usageDashboardRefreshIntervalMs: previousValue });
      toast.error(
        t("settings.saveFailedGeneric", {
          defaultValue: "保存失败，请重试",
        }),
      );
      return false;
    },
    [autoSaveSettings, settings, t, updateSettings],
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-6">
      <UsageDashboard
        refreshIntervalMs={settings?.usageDashboardRefreshIntervalMs}
        onRefreshIntervalChange={handleRefreshIntervalChange}
        showHeader={false}
      />
    </div>
  );
}
