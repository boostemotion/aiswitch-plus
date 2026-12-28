import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

type Theme = "light" | "dark" | "system";

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
}

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

const ThemeProviderContext = createContext<ThemeContextValue | undefined>(
  undefined,
);

/**
 * 原生窗口背景色与 --bg-app 对齐（light #ffffff / dark #1c1c1e），
 * 避免拖拽拉伸窗口边缘时露出 WebView 之外的系统默认白边。
 * 非 Tauri 环境静默跳过；同一颜色不重复调用。
 */
const WINDOW_BACKGROUND_LIGHT = "#ffffff";
const WINDOW_BACKGROUND_DARK = "#1c1c1e";
let lastAppliedWindowBackground: string | null = null;

function syncWindowBackgroundColor(isDark: boolean) {
  const color = isDark ? WINDOW_BACKGROUND_DARK : WINDOW_BACKGROUND_LIGHT;
  if (lastAppliedWindowBackground === color) {
    return;
  }
  lastAppliedWindowBackground = color;
  try {
    getCurrentWindow()
      .setBackgroundColor(color)
      .catch(() => {
        // 非 Tauri 环境或窗口 API 不可用时静默。
      });
  } catch {
    // 非 Tauri 环境（测试/浏览器）静默。
  }
}

/**
 * 切换 html 上的 light / dark。切换期间暂停所有过渡（`.theme-switching`），
 * 否则各处的 transition-colors 会让颜色一块块慢慢变过去。
 */
function applyColorScheme(isDark: boolean) {
  // 早退防重复切类，但原生窗口背景必须在首次应用时也同步一次。
  syncWindowBackgroundColor(isDark);
  const root = window.document.documentElement;
  if (
    root.classList.contains("dark") === isDark &&
    root.classList.contains("light") === !isDark
  ) {
    return;
  }
  root.classList.add("theme-switching");
  root.classList.toggle("dark", isDark);
  root.classList.toggle("light", !isDark);
  // 强制重排一次，让不带过渡的新颜色先落定，再在第二帧恢复过渡。
  void window.document.body?.offsetHeight;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  });
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "cc-switch-theme",
}: ThemeProviderProps) {
  const getInitialTheme = () => {
    if (typeof window === "undefined") {
      return defaultTheme;
    }

    const stored = window.localStorage.getItem(storageKey) as Theme | null;
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }

    return defaultTheme;
  };

  const [theme, setThemeState] = useState<Theme>(getInitialTheme);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(storageKey, theme);
  }, [theme, storageKey]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const isDark =
      theme === "system"
        ? window.matchMedia &&
          window.matchMedia("(prefers-color-scheme: dark)").matches
        : theme === "dark";
    applyColorScheme(isDark);
  }, [theme]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => {
      if (theme !== "system") {
        return;
      }

      applyColorScheme(mediaQuery.matches);
    };

    if (theme === "system") {
      handleChange();
    }

    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [theme]);

  // Sync native window theme (Windows/macOS title bar)
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    let isCancelled = false;

    const updateNativeTheme = async (nativeTheme: string) => {
      if (isCancelled) return;
      try {
        await invoke("set_window_theme", { theme: nativeTheme });
      } catch (e) {
        // Ignore errors (e.g., when not running in Tauri)
        console.debug("Failed to set native window theme:", e);
      }
    };

    // When "system", pass "system" so Tauri uses None (follows OS theme natively).
    // This keeps the WebView's prefers-color-scheme in sync with the real OS theme,
    // allowing effect #3's media query listener to fire on system theme changes.
    if (theme === "system") {
      updateNativeTheme("system");
    } else {
      updateNativeTheme(theme);
    }

    return () => {
      isCancelled = true;
    };
  }, [theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      setTheme: (nextTheme: Theme) => {
        if (nextTheme === theme) return;
        setThemeState(nextTheme);
      },
    }),
    [theme],
  );

  return (
    <ThemeProviderContext.Provider value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeProviderContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
