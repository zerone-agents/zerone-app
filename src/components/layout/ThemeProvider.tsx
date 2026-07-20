"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

type ThemeMode = "light" | "dark" | "system";

interface ThemeContextValue {
  theme: ThemeMode | undefined;
  setTheme: (mode: ThemeMode) => void;
  resolvedTheme: "light" | "dark" | undefined;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: undefined,
  setTheme: () => {},
  resolvedTheme: undefined,
});

export function useTheme() {
  return useContext(ThemeContext);
}

function getSystemTheme(): "light" | "dark" {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function resolveMode(mode: ThemeMode): "light" | "dark" {
  return mode === "system" ? getSystemTheme() : mode;
}

function applyClass(mode: ThemeMode) {
  if (typeof document === "undefined") return;
  const resolved = resolveMode(mode);
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.classList.toggle("light", resolved === "light");
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode | undefined>(undefined);
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light";
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  });
  const mountedRef = useRef(false);

  const resolvedTheme: "light" | "dark" | undefined =
    theme !== undefined ? resolveMode(theme) : undefined;

  useEffect(() => {
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => {
      const next = e.matches ? "dark" : "light";
      setSystemTheme(next);
    };
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    if (mountedRef.current && theme !== undefined) {
      applyClass(theme);
    }
  }, [theme, systemTheme]);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    applyClass(mode);

    fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { theme: mode } }),
    }).catch(() => {});

    try {
      if (typeof window !== "undefined" && window.electronAPI?.theme) {
        window.electronAPI.theme.set({ mode });
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetch("/api/settings/app")
      .then((res) => res.json())
      .then((data) => {
        const stored: string | undefined = data.settings?.theme;
        if (stored === "light" || stored === "dark" || stored === "system") {
          setThemeState(stored);
          applyClass(stored);
        } else {
          setThemeState("system");
        }
      })
      .catch(() => {
        setThemeState("system");
      });
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}
