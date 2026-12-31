import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  GitBranch,
  Github,
  Globe,
  GraduationCap,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { getVersion } from "@tauri-apps/api/app";
import { formatAppVersion } from "@/lib/appVersion";
import { providersApi, settingsApi } from "@/lib/api";
import { useUpdate } from "@/contexts/UpdateContext";
import { Badge } from "@/components/ui/badge";
import { WhatsNewDialog } from "@/components/WhatsNewDialog";
import { startOnboardingTour } from "@/lib/onboardingTour";
import { WHATS_NEW_ENTRIES, entriesUpTo } from "@/lib/whatsNew";
import ccswitchLogo from "@/assets/icons/app-icon.png";
import { extractErrorMessage } from "@/utils/errorUtils";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "./SettingsLayout";
import { isLinux } from "@/lib/platform";
import { SessionMarkdown } from "@/components/sessions/reader/SessionMarkdown";
import {
  UPSTREAM_BASELINE_VERSION,
  UPSTREAM_RELEASES_URL,
} from "@/lib/upstreamUpdate";

const SELF_UPDATE_HINT_DEFAULTS: Record<string, string> = {
  "settings.selfUpdate.linuxAppImageHint":
    "This AppImage can't be installed from inside the app. Download the new AppImage from Releases.",
  "settings.selfUpdate.linuxDebHint":
    "This deb package should be updated with your system package manager (apt/dpkg), or download the new package from Releases.",
  "settings.selfUpdate.linuxRpmHint":
    "This rpm package should be updated with your system package manager (dnf/rpm), or download the new package from Releases.",
  "settings.selfUpdate.linuxNoAssetHint":
    "No matching Linux package was found in this release. You can still open Releases to download the new version.",
  "settings.selfUpdate.manualHint":
    "Automatic installation isn't available on this platform. Open Releases to download the new version manually.",
};

interface AboutSectionProps {
  isPortable: boolean;
  autoUpdateEnabled?: boolean;
  onAutoSave?: (updates: { autoUpdateEnabled: boolean }) => Promise<boolean>;
}

// 应用自身版本（getVersion，本地毫秒级、无网络）也缓存一份，纯为重挂时免去 loading 闪烁。
let appVersionCache: string | null = null;

// 邀 Star 条关掉后记在本机（纯界面偏好，不进库、不随云同步）
const STAR_PROMPT_DISMISSED_KEY = "ccswitch:about:starPromptDismissed";

function readStarPromptDismissed(): boolean {
  try {
    return localStorage.getItem(STAR_PROMPT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 设置 → 关于：AIswitch+ 自身更新与上游 CC Switch 跟进分成两个独立卡片。
 * AIswitch+ 更新来自本仓库 GitHub Release/latest；上游仅提醒人工跟进。
 */
export function AboutSection({
  isPortable,
  autoUpdateEnabled = false,
  onAutoSave,
}: AboutSectionProps) {
  const { t } = useTranslation();
  // 惰性初始化自模块缓存：重挂时首帧即渲染上次的值，避免 loading 闪烁；首次挂载缓存
  // 为空则回退到原始初值（null / loading）。
  const [version, setVersion] = useState<string | null>(() => appVersionCache);
  const [isLoadingVersion, setIsLoadingVersion] = useState(
    () => appVersionCache === null,
  );
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [starPromptDismissed, setStarPromptDismissed] = useState(
    readStarPromptDismissed,
  );
  const recentEntries = useMemo(
    () => (version ? entriesUpTo(WHATS_NEW_ENTRIES, version) : []),
    [version],
  );

  const {
    hasUpdate,
    updateInfo,
    checkUpdate,
    resetDismiss,
    isChecking,
    autoUpdateSupported,
    autoUpdateDownloading,
    readyUpdate,
    refreshAutoUpdate,
    startAutoDownload,
    upstreamUpdate,
    upstreamChecking,
    upstreamError,
    refreshUpstream,
  } = useUpdate();

  const isDownloading = installingUpdate || autoUpdateDownloading;
  const linuxPlatform =
    isLinux() ||
    updateInfo?.platform?.toLowerCase().startsWith("linux") === true;
  const installMode = updateInfo?.installMode;
  const manualOnly = installMode === "manual" || linuxPlatform;
  const canInstallHere = autoUpdateSupported && !isPortable && !manualOnly;
  // 更新提示按更新清单实际为当前平台选中的资产形态判断：assetKind 为空说明
  // 本次发布没有匹配 Linux 的安装包，不能被运行时的 packageKind 掩盖。
  const assetKind = updateInfo?.assetKind?.trim().toLowerCase() ?? "";
  let updateHintKey: string | null = null;
  if (linuxPlatform) {
    if (!assetKind) {
      updateHintKey = "settings.selfUpdate.linuxNoAssetHint";
    } else if (assetKind === "appimage") {
      updateHintKey = "settings.selfUpdate.linuxAppImageHint";
    } else if (assetKind === "deb") {
      updateHintKey = "settings.selfUpdate.linuxDebHint";
    } else if (assetKind === "rpm") {
      updateHintKey = "settings.selfUpdate.linuxRpmHint";
    } else {
      updateHintKey = "settings.selfUpdate.manualHint";
    }
  } else if (installMode === "manual") {
    updateHintKey = "settings.selfUpdate.manualHint";
  }

  const handleAutoUpdateChange = useCallback(
    async (enabled: boolean) => {
      if (!onAutoSave) return;
      const saved = await onAutoSave({ autoUpdateEnabled: enabled });
      if (!saved) return;
      // 关掉即视为不要已下好的包（后端不再报），打开就马上在后台下一次
      await refreshAutoUpdate();
      // 托盘里的「重启并更新」跟着开关出现 / 消失
      Promise.resolve(providersApi.updateTrayMenu()).catch(console.error);
      if (enabled) void startAutoDownload();
    },
    [onAutoSave, refreshAutoUpdate, startAutoDownload],
  );

  useEffect(() => {
    let active = true;
    const loadAppVersion = async () => {
      try {
        const appVersion = formatAppVersion(await getVersion());
        appVersionCache = appVersion;
        if (active) {
          setVersion(appVersion);
        }
      } catch (error) {
        console.error("[AboutSection] Failed to load app version", error);
        if (active) {
          setVersion(null);
        }
      } finally {
        if (active) {
          setIsLoadingVersion(false);
        }
      }
    };

    void loadAppVersion();
    return () => {
      active = false;
    };
  }, []);

  const handleOpenReleaseNotes = useCallback(async () => {
    try {
      const targetVersion = updateInfo?.availableVersion ?? version ?? "";
      await settingsApi.openPortableUpdateDownload(targetVersion);
    } catch (error) {
      console.error("[AboutSection] Failed to open release notes", error);
      toast.error(t("settings.openReleaseNotesFailed"));
    }
  }, [t, updateInfo?.availableVersion, version]);

  const handleOpenGithub = useCallback(() => {
    void settingsApi.openExternal(
      "https://github.com/boostemotion/aiswitch-plus",
    );
  }, []);

  const handleDismissStarPrompt = useCallback(() => {
    setStarPromptDismissed(true);
    try {
      localStorage.setItem(STAR_PROMPT_DISMISSED_KEY, "1");
    } catch {
      // 存不下就只在本次会话里隐藏
    }
  }, []);

  const handleSelfUpdate = useCallback(async () => {
    if (hasUpdate) {
      resetDismiss();
      if (!canInstallHere) {
        try {
          if (linuxPlatform && updateInfo?.releaseUrl) {
            await settingsApi.openExternal(updateInfo.releaseUrl);
          } else {
            await settingsApi.openPortableUpdateDownload(
              updateInfo?.availableVersion ?? version ?? "",
            );
          }
        } catch (error) {
          console.error("[AboutSection] Open update page failed", error);
          toast.error(t("settings.checkUpdateFailed"), {
            description: extractErrorMessage(error) || undefined,
            closeButton: true,
          });
        }
        return;
      }

      setInstallingUpdate(true);
      try {
        const installed = await settingsApi.installUpdateAndRestart();
        if (!installed) {
          setInstallingUpdate(false);
          await refreshAutoUpdate();
          toast.success(t("settings.upToDate"), { closeButton: true });
        }
      } catch (error) {
        console.error("[AboutSection] Install update failed", error);
        setInstallingUpdate(false);
        toast.error(t("settings.checkUpdateFailed"), {
          description: extractErrorMessage(error) || undefined,
          closeButton: true,
        });
      }
      return;
    }

    try {
      const outcome = await checkUpdate();
      if (outcome === "unavailable") {
        toast.warning(t("settings.checkUpdateUnavailable"), {
          description: t("settings.checkUpdateUnavailableDescription"),
          closeButton: true,
        });
      } else if (outcome === "up-to-date") {
        toast.success(t("settings.upToDate"), { closeButton: true });
      }
    } catch (error) {
      console.error("[AboutSection] Check update failed", error);
      toast.error(t("settings.checkUpdateFailed"), {
        description: extractErrorMessage(error) || undefined,
        closeButton: true,
      });
    }
  }, [
    canInstallHere,
    checkUpdate,
    hasUpdate,
    linuxPlatform,
    refreshAutoUpdate,
    resetDismiss,
    t,
    updateInfo?.availableVersion,
    updateInfo?.releaseUrl,
    version,
  ]);

  const displayVersion = version ?? t("common.unknown");
  const readyMatchesAvailable =
    Boolean(updateInfo?.availableVersion) &&
    readyUpdate?.version === updateInfo?.availableVersion;
  const showDownloadState =
    !isPortable &&
    autoUpdateSupported &&
    !manualOnly &&
    (readyMatchesAvailable || autoUpdateDownloading);

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-panel border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-4 px-5 py-4">
          <img
            src={ccswitchLogo}
            alt=""
            draggable={false}
            className="h-10 w-10 shrink-0 p-1"
          />
          <div className="min-w-0 flex-1">
            <div className="text-title text-fg-1">AIswitch+</div>
            {isPortable && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-fg-2">
                <Badge
                  variant="secondary"
                  className="gap-1 px-1.5 py-0 text-badge"
                >
                  <Info className="h-3 w-3" />
                  {t("settings.portableMode")}
                </Badge>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-4">
          {starPromptDismissed && (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={handleOpenGithub}
            >
              <Github className="h-3.5 w-3.5" />
              {t("settings.github")}
            </Button>
          )}
          <Button
            type="button"
            variant="neutral"
            size="compact"
            onClick={() => settingsApi.openExternal("https://ccswitch.io")}
          >
            <Globe className="h-3.5 w-3.5" />
            {t("settings.officialWebsite")}
          </Button>
          <Button
            type="button"
            variant="neutral"
            size="compact"
            onClick={handleOpenReleaseNotes}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {t("settings.releaseNotes")}
          </Button>
          {recentEntries.length > 0 && (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() => setWhatsNewOpen(true)}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t("whatsNew.recentTitle")}
            </Button>
          )}
          <Button
            type="button"
            variant="neutral"
            size="compact"
            onClick={startOnboardingTour}
          >
            <GraduationCap className="h-3.5 w-3.5" />
            {t("tutorial.open")}
          </Button>
        </div>

        {/* 下载与更新都走本产品 GitHub 发布页，用户不再经过仓库页，邀 Star 单独占一行；按钮即 GitHub 入口。 */}
        {!starPromptDismissed && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border bg-action-soft py-3.5 ps-5 pe-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Star
                aria-hidden="true"
                className="h-5 w-5 shrink-0 animate-[spin_6s_linear_infinite] fill-amber-500 text-amber-500 motion-reduce:animate-none"
              />
              <p className="min-w-0 text-body text-fg-1">
                {t("settings.starPrompt")}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="neutral"
                size="compact"
                onClick={handleOpenGithub}
              >
                <Github className="h-3.5 w-3.5" />
                {t("settings.starOnGithub")}
              </Button>
              <Button
                type="button"
                variant="quiet"
                size="icon-compact"
                onClick={handleDismissStarPrompt}
                aria-label={t("common.close")}
                title={t("common.close")}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </section>

      <section
        aria-labelledby="about-self-update-title"
        className="overflow-hidden rounded-panel border border-border bg-surface"
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-control bg-subtle text-fg-2">
            <Download className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="about-self-update-title"
              className="m-0 text-body font-semibold text-fg-1"
            >
              {t("settings.selfUpdate.title", {
                defaultValue: "AIswitch+ self update",
              })}
            </h2>
            <p className="mt-1 text-caption text-fg-2">
              {t("settings.selfUpdate.source", {
                defaultValue:
                  "GitHub Release · boostemotion/aiswitch-plus · latest",
              })}
            </p>
          </div>
        </div>

        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="text-fg-3">
              {t("settings.selfUpdate.current", {
                defaultValue: "Current version",
              })}
            </span>
            {isLoadingVersion ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <span className="font-mono tabular-nums text-fg-1">
                v{displayVersion}
              </span>
            )}
          </div>

          {hasUpdate && updateInfo && (
            <div className="space-y-1 rounded-control bg-subtle px-3 py-2 text-body">
              <p className="m-0 font-medium text-fg-1">
                {t("settings.updateAvailable", {
                  version: updateInfo.availableVersion,
                  defaultValue: "New version available: {{version}}",
                })}
              </p>
              {updateInfo.notes && (
                <p className="m-0 line-clamp-3 text-fg-2">{updateInfo.notes}</p>
              )}
              {isPortable && (
                <p className="m-0 text-fg-2">
                  {t("settings.portableUpdateHint")}
                </p>
              )}
              {updateHintKey && (
                <p className="m-0 text-fg-2">
                  {t(updateHintKey, {
                    defaultValue: SELF_UPDATE_HINT_DEFAULTS[updateHintKey],
                  })}
                </p>
              )}
            </div>
          )}

          {showDownloadState && (
            <p className="m-0 flex items-center gap-1.5 text-caption text-fg-2">
              {readyMatchesAvailable ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-text" />
                  {t("autoUpdate.downloadedInline", {
                    defaultValue: "Downloaded",
                  })}
                </>
              ) : (
                <>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  {t("autoUpdate.downloadingInline", {
                    defaultValue:
                      "Downloading the new version in the background…",
                  })}
                </>
              )}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={hasUpdate ? "solid" : "neutral"}
              size="regular"
              onClick={handleSelfUpdate}
              disabled={isChecking || isDownloading}
            >
              {isDownloading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("settings.updating")}
                </>
              ) : hasUpdate ? (
                <>
                  <Download className="h-3.5 w-3.5" />
                  {canInstallHere
                    ? t("settings.updateTo", {
                        version: updateInfo?.availableVersion ?? "",
                        defaultValue: "Download and install v{{version}}",
                      })
                    : t("settings.downloadUpdate", {
                        version: updateInfo?.availableVersion ?? "",
                        defaultValue: "Download v{{version}}",
                      })}
                </>
              ) : isChecking ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  {t("settings.selfUpdate.checking", {
                    defaultValue: "Checking AIswitch+...",
                  })}
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("settings.selfUpdate.check", {
                    defaultValue: "Check AIswitch+ updates",
                  })}
                </>
              )}
            </Button>
          </div>
        </div>

        {onAutoSave && (
          <div className="border-t border-border">
            <SettingsRow
              className="px-5 py-4"
              label={t("autoUpdate.toggle", {
                defaultValue: "Download updates automatically",
              })}
              help={{
                title: t("autoUpdate.toggle", {
                  defaultValue: "Download updates automatically",
                }),
                body: t("autoUpdate.toggleHelp", {
                  defaultValue:
                    "Downloads new versions in the background and asks before installing. Nothing is installed without your confirmation.",
                }),
              }}
              // 灰掉的开关要写明为什么用不了
              description={
                autoUpdateSupported
                  ? undefined
                  : linuxPlatform && !isPortable
                    ? t("autoUpdate.unsupportedLinux", {
                        defaultValue:
                          "Not available on Linux. Press “Download” to open the Releases page, or update with your package manager.",
                      })
                    : t("autoUpdate.unsupported", {
                        defaultValue:
                          "Not available for the portable build or Linux deb / rpm packages",
                      })
              }
              control={
                <Switch
                  checked={autoUpdateEnabled && autoUpdateSupported}
                  disabled={!autoUpdateSupported}
                  onCheckedChange={(value) =>
                    void handleAutoUpdateChange(value)
                  }
                  aria-label={t("autoUpdate.toggle", {
                    defaultValue: "Download updates automatically",
                  })}
                />
              }
            />
          </div>
        )}
      </section>

      <section
        aria-labelledby="about-upstream-update-title"
        className="overflow-hidden rounded-panel border border-border bg-surface"
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-control bg-subtle text-fg-2">
            <GitBranch className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="about-upstream-update-title"
              className="m-0 text-body font-semibold text-fg-1"
            >
              {t("settings.upstream.title", {
                defaultValue: "Upstream CC Switch",
              })}
            </h2>
            <p className="mt-1 text-caption text-fg-2">
              {t("settings.upstream.source", {
                defaultValue: "farion1231/cc-switch · manual follow-up only",
              })}
            </p>
          </div>
        </div>

        <div className="space-y-3 px-5 py-4">
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"
            role="status"
          >
            <span className="text-fg-2">
              {t("settings.upstream.baseline", {
                version: UPSTREAM_BASELINE_VERSION,
                defaultValue: "Baseline v{{version}}",
              })}
            </span>
            <span className="text-fg-2">
              {upstreamUpdate
                ? t("settings.upstream.latest", {
                    version: upstreamUpdate.version,
                    defaultValue: "Latest v{{version}}",
                  })
                : t("settings.upstream.notChecked", {
                    defaultValue: "Not checked yet",
                  })}
            </span>
            {upstreamUpdate?.available && (
              <span className="font-medium text-warning-text">
                {t("settings.upstream.available", {
                  defaultValue: "New upstream release",
                })}
              </span>
            )}
            {upstreamError && (
              <span className="text-warning-text">
                {t("settings.upstream.error", {
                  defaultValue: "Check failed",
                })}
              </span>
            )}
          </div>

          <p className="m-0 text-caption text-fg-2">
            {t("settings.upstream.note", {
              defaultValue:
                "Reminder only: never installs upstream CC Switch and does not affect AIswitch+ updates.",
            })}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() => void refreshUpstream()}
              disabled={upstreamChecking}
            >
              <RefreshCw
                className={
                  upstreamChecking ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"
                }
              />
              {t("settings.upstream.check", {
                defaultValue: "Check upstream release",
              })}
            </Button>
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() =>
                void settingsApi.openExternal(UPSTREAM_RELEASES_URL)
              }
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t("settings.upstream.releases", {
                defaultValue: "Open upstream releases",
              })}
            </Button>
          </div>
        </div>

        {upstreamUpdate && (
          <section
            aria-label={t("settings.upstream.notes", {
              defaultValue: "Upstream release notes",
            })}
            className="border-t border-border px-5 pb-4 pt-4"
          >
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h3 className="m-0 text-body font-semibold text-fg-1">
                {t("settings.upstream.notes", {
                  defaultValue: "Upstream release notes",
                })}
              </h3>
              <span className="text-caption tabular-nums text-fg-2">
                v{upstreamUpdate.version}
              </span>
            </div>
            {upstreamUpdate.notes ? (
              <div className="max-h-[520px] overflow-y-auto">
                <SessionMarkdown content={upstreamUpdate.notes} />
              </div>
            ) : (
              <p className="text-body text-fg-2">
                {t("settings.upstream.noNotes", {
                  defaultValue: "No release notes available",
                })}
              </p>
            )}
          </section>
        )}
      </section>

      <WhatsNewDialog
        open={whatsNewOpen}
        onClose={() => setWhatsNewOpen(false)}
        entries={recentEntries}
      />
    </div>
  );
}
