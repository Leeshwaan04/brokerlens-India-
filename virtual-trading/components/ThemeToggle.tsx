"use client";

import { useEffect } from "react";
import { THEME_CHROME, THEME_STORAGE_KEY, type Theme } from "@/lib/theme";

function activeTheme(): Theme {
  const t = document.documentElement.dataset.theme;
  if (t === "dark" || t === "light") return t;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// The viewport metadata picks the address-bar colour from the device setting;
// once the visitor has chosen, both <meta name="theme-color"> tags follow the choice.
function syncChromeColour() {
  if (!document.documentElement.dataset.theme) return;
  const colour = THEME_CHROME[activeTheme()];
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", colour));
}

// Header button that flips light/dark and remembers the choice (see lib/theme.ts).
// Charts follow on their own: SVG charts use the CSS colour variables, and the
// chart studio watches data-theme on <html>.
export function ThemeToggle() {
  useEffect(syncChromeColour, []);

  const toggle = () => {
    const next: Theme = activeTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage blocked (private mode): the switch still applies to this page.
    }
    syncChromeColour();
  };

  return (
    <button
      type="button"
      onClick={toggle}
      title="Switch theme"
      aria-label="Switch theme"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-ink"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor" />
      </svg>
    </button>
  );
}
