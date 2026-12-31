import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isMac, isWindows, isLinux } from "@/lib/platform";

export type TerminalPlatform = "macos" | "windows" | "linux";
export interface TerminalOption {
  readonly value: string;
  readonly labelKey: string;
}

// Terminal options per platform
const MACOS_TERMINALS = [
  { value: "terminal", labelKey: "settings.terminal.options.macos.terminal" },
  { value: "iterm2", labelKey: "settings.terminal.options.macos.iterm2" },
  { value: "alacritty", labelKey: "settings.terminal.options.macos.alacritty" },
  { value: "kitty", labelKey: "settings.terminal.options.macos.kitty" },
  { value: "ghostty", labelKey: "settings.terminal.options.macos.ghostty" },
  { value: "otty", labelKey: "settings.terminal.options.macos.otty" },
  { value: "oxideterm", labelKey: "settings.terminal.options.macos.oxideterm" },
  { value: "wezterm", labelKey: "settings.terminal.options.macos.wezterm" },
  { value: "kaku", labelKey: "settings.terminal.options.macos.kaku" },
  { value: "warp", labelKey: "settings.terminal.options.macos.warp" },
] as const;

const WINDOWS_TERMINALS = [
  { value: "cmd", labelKey: "settings.terminal.options.windows.cmd" },
  {
    value: "powershell",
    labelKey: "settings.terminal.options.windows.powershell",
  },
  { value: "wt", labelKey: "settings.terminal.options.windows.wt" },
] as const;

const LINUX_TERMINALS = [
  {
    value: "gnome-terminal",
    labelKey: "settings.terminal.options.linux.gnomeTerminal",
  },
  { value: "konsole", labelKey: "settings.terminal.options.linux.konsole" },
  {
    value: "xfce4-terminal",
    labelKey: "settings.terminal.options.linux.xfce4Terminal",
  },
  { value: "alacritty", labelKey: "settings.terminal.options.linux.alacritty" },
  { value: "kitty", labelKey: "settings.terminal.options.linux.kitty" },
  { value: "ghostty", labelKey: "settings.terminal.options.linux.ghostty" },
  { value: "ptyxis", labelKey: "settings.terminal.options.linux.ptyxis" },
  { value: "kgx", labelKey: "settings.terminal.options.linux.gnomeConsole" },
  {
    value: "terminator",
    labelKey: "settings.terminal.options.linux.terminator",
  },
  { value: "wezterm", labelKey: "settings.terminal.options.linux.wezterm" },
  { value: "foot", labelKey: "settings.terminal.options.linux.foot" },
] as const;

const TERMINALS_BY_PLATFORM: Record<
  TerminalPlatform,
  readonly TerminalOption[]
> = {
  macos: MACOS_TERMINALS,
  windows: WINDOWS_TERMINALS,
  linux: LINUX_TERMINALS,
};

const DEFAULT_TERMINALS: Record<TerminalPlatform, string> = {
  macos: "terminal",
  windows: "cmd",
  linux: "gnome-terminal",
};

export function getTerminalOptionsForPlatform(
  platform: TerminalPlatform,
): readonly TerminalOption[] {
  return TERMINALS_BY_PLATFORM[platform];
}

export function getDefaultTerminalForPlatform(
  platform: TerminalPlatform,
): string {
  return DEFAULT_TERMINALS[platform];
}

/** 终端设置值到 i18n 标签 key 的映射；未知值返回 undefined，不拼不存在的 key。 */
export function getTerminalLabelKey(
  platform: TerminalPlatform,
  value: string,
): string | undefined {
  return TERMINALS_BY_PLATFORM[platform].find(
    (terminal) => terminal.value === value,
  )?.labelKey;
}

function currentPlatform(): TerminalPlatform | null {
  if (isMac()) return "macos";
  if (isWindows()) return "windows";
  if (isLinux()) return "linux";
  return null;
}

// Get terminals for the current platform
function getTerminalOptions() {
  const platform = currentPlatform();
  // Fallback to macOS options
  return platform ? getTerminalOptionsForPlatform(platform) : MACOS_TERMINALS;
}

// Get default terminal for the current platform
function getDefaultTerminal() {
  const platform = currentPlatform();
  return platform ? getDefaultTerminalForPlatform(platform) : "terminal";
}

export interface TerminalSettingsProps {
  value?: string;
  onChange: (value: string) => void;
}

/** 首选终端的下拉框（设置 → 通用 → 窗口与终端那一行的控件）。 */
export function TerminalSelect({
  value,
  onChange,
  className,
}: TerminalSettingsProps & { className?: string }) {
  const { t } = useTranslation();
  const terminals = getTerminalOptions();
  const currentValue = value || getDefaultTerminal();

  return (
    <Select value={currentValue} onValueChange={onChange}>
      <SelectTrigger
        className={className ?? "w-[200px]"}
        aria-label={t("settings.terminal.title")}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {terminals.map((terminal) => (
          <SelectItem key={terminal.value} value={terminal.value}>
            {t(terminal.labelKey)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
