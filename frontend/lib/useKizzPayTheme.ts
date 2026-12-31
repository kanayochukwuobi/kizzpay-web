"use client";

import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "kizzpay-dashboard-theme";
const THEME_EVENT = "kizzpay-theme-change";

function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // Keep a safe light-mode fallback when storage is unavailable.
  }
  return "light";
}

function resolvePreference(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === "system") return systemDark ? "dark" : "light";
  return preference;
}

function applyDocumentTheme(theme: ResolvedTheme) {
  document.documentElement.dataset.theme = theme;
  document.body.dataset.theme = theme;
}

export function useKizzPayTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>("light");
  const [theme, setTheme] = useState<ResolvedTheme>("light");

  const setPreference = useCallback((next: ThemePreference) => {
    const safePreference: ThemePreference = next === "dark" || next === "system" ? next : "light";
    let systemDark = false;
    try {
      systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      window.localStorage.setItem(STORAGE_KEY, safePreference);
    } catch {
      // The current page still applies the selected preference in memory.
    }
    const resolved = resolvePreference(safePreference, systemDark);
    setPreferenceState(safePreference);
    setTheme(resolved);
    if (typeof document !== "undefined") applyDocumentTheme(resolved);
    if (typeof window !== "undefined") window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const nextPreference = readPreference();
      const resolved = resolvePreference(nextPreference, media.matches);
      setPreferenceState(nextPreference);
      setTheme(resolved);
      applyDocumentTheme(resolved);
    };
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener(THEME_EVENT, sync);
    media.addEventListener?.("change", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(THEME_EVENT, sync);
      media.removeEventListener?.("change", sync);
    };
  }, []);

  return { theme, preference, setPreference };
}
