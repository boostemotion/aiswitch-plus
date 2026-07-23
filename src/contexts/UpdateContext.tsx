import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { settingsApi } from "@/lib/api";
import {
  checkForUpstreamRelease,
  isUpstreamReleaseAvailable,
  type UpstreamRelease,
} from "../lib/updater";

interface UpdateContextValue {
  hasUpdate: boolean;
  upstreamRelease: UpstreamRelease | null;
  isChecking: boolean;
  error: string | null;
  isDismissed: boolean;
  dismissUpdate: () => void;
  checkUpdate: () => Promise<boolean>;
  resetDismiss: () => void;
}

const UpdateContext = createContext<UpdateContextValue | undefined>(undefined);
const DISMISSED_VERSION_KEY = "aiswitch:upstream-release:dismissedVersion";

export function UpdateProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const [hasUpdate, setHasUpdate] = useState(false);
  const [upstreamRelease, setUpstreamRelease] =
    useState<UpstreamRelease | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDismissed, setIsDismissed] = useState(false);
  const isCheckingRef = useRef(false);
  const notifiedVersion = useRef<string | null>(null);

  const checkUpdate = useCallback(async () => {
    if (isCheckingRef.current) return false;
    isCheckingRef.current = true;
    setIsChecking(true);
    setError(null);

    try {
      const release = await checkForUpstreamRelease({ timeout: 30000 });
      const available = isUpstreamReleaseAvailable(release);
      setHasUpdate(available);
      setUpstreamRelease(release);
      setIsDismissed(
        localStorage.getItem(DISMISSED_VERSION_KEY) === release.latestVersion,
      );
      return available;
    } catch (err) {
      console.error("检查上游发布失败:", err);
      setError(err instanceof Error ? err.message : "检查上游发布失败");
      setHasUpdate(false);
      throw err;
    } finally {
      setIsChecking(false);
      isCheckingRef.current = false;
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    setIsDismissed(true);
    if (upstreamRelease?.latestVersion) {
      localStorage.setItem(
        DISMISSED_VERSION_KEY,
        upstreamRelease.latestVersion,
      );
    }
  }, [upstreamRelease?.latestVersion]);

  const resetDismiss = useCallback(() => {
    setIsDismissed(false);
    localStorage.removeItem(DISMISSED_VERSION_KEY);
  }, []);

  // The check is deliberately read-only. It never downloads or installs a build.
  useEffect(() => {
    const timer = setTimeout(() => {
      checkUpdate().catch(console.error);
    }, 1000);

    return () => clearTimeout(timer);
  }, [checkUpdate]);

  useEffect(() => {
    if (!hasUpdate || !upstreamRelease || isDismissed) return;
    if (notifiedVersion.current === upstreamRelease.latestVersion) return;

    notifiedVersion.current = upstreamRelease.latestVersion;
    toast(
      t("settings.upstreamUpdateAvailable", {
        version: upstreamRelease.latestVersion,
      }),
      {
        action: {
          label: t("settings.viewUpstreamRelease"),
          onClick: () => {
            void settingsApi.openExternal(upstreamRelease.releaseUrl);
          },
        },
      },
    );
  }, [hasUpdate, isDismissed, t, upstreamRelease]);

  const value: UpdateContextValue = {
    hasUpdate,
    upstreamRelease,
    isChecking,
    error,
    isDismissed,
    dismissUpdate,
    checkUpdate,
    resetDismiss,
  };

  return (
    <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>
  );
}

export function useUpdate() {
  const context = useContext(UpdateContext);
  if (!context) {
    throw new Error("useUpdate must be used within UpdateProvider");
  }
  return context;
}
