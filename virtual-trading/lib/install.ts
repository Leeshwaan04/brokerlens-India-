// Which way of installing the app applies to this browser. Pure, so it can be
// tested without one; components/AppInstall.tsx passes the browser's values.

export type InstallPlatform = "ios" | "android" | "desktop";

export function installPlatform(userAgent: string, maxTouchPoints = 0, platform = ""): InstallPlatform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  // iPadOS asks for desktop sites, so it says "Macintosh"; only touch gives it away.
  if (/Macintosh|MacIntel/i.test(userAgent + platform) && maxTouchPoints > 1) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return "desktop";
}

/** Step-by-step words for when the browser offers no install button of its own to press for the person. */
export const INSTALL_STEPS: Record<InstallPlatform, string> = {
  ios: "Tap Share (the square with an arrow), then Add to Home Screen. In Chrome on iPhone, Share is in the address bar.",
  android: "Open the browser menu (the three dots) and choose Install app or Add to Home screen.",
  desktop: "In Chrome or Edge, use the install icon at the right of the address bar.",
};

/** Event the page fires when an install offer arrives or is used up. */
export const INSTALL_CHANGE_EVENT = "bl-install-change";

/**
 * Runs in <head> (app/layout.tsx), before React: Chrome can offer the install
 * before the page is interactive, and an offer missed then never comes back.
 */
export const INSTALL_CAPTURE_SCRIPT = `window.addEventListener("beforeinstallprompt",function(e){window.__blInstallPrompt=e;try{window.dispatchEvent(new Event(${JSON.stringify("bl-install-change")}))}catch(_){}});`;

/** How long "Not now" hides the dashboard card. */
export const INSTALL_HIDE_DAYS = 30;
