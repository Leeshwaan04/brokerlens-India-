"use client";

// Installing the app from the browser (see app/manifest.ts).
//
// AppRuntime (in the root layout) keeps the browser's install offer when one
// comes (Chrome and Edge fire beforeinstallprompt; Safari never does), counts
// installs, and, only when running installed, registers the offline service
// worker. InstallAppCard (dashboard, touch screens) and InstallAppSection
// (Account page) offer the install: a real Install button where the browser
// allows one, otherwise the steps for that platform.

import { useEffect, useState, useSyncExternalStore } from "react";
import { trackAppEventAction } from "@/app/app-events-actions";
import { INSTALL_CHANGE_EVENT, INSTALL_HIDE_DAYS, INSTALL_STEPS, installPlatform, type InstallPlatform } from "@/lib/install";
import { buttonClass, Card, CardTitle } from "./ui";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __blInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

const CHANGE = INSTALL_CHANGE_EVENT;
const HIDE_KEY = "vt_install_hidden_until";
const OPENED_KEY = "vt_app_opened_on";

function standalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

function platformNow(): InstallPlatform {
  return installPlatform(navigator.userAgent, navigator.maxTouchPoints, navigator.platform);
}

function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: the card just shows again next time */
  }
}

export function AppRuntime() {
  useEffect(() => {
    // Not prevented: Chrome may still show its own install bar, and the saved
    // event lets our buttons open the same dialog later.
    const onOffer = (e: Event) => {
      window.__blInstallPrompt = e as BeforeInstallPromptEvent;
      window.dispatchEvent(new Event(CHANGE));
    };
    const onInstalled = () => {
      window.__blInstallPrompt = null;
      window.dispatchEvent(new Event(CHANGE));
      void trackAppEventAction("app_installed", platformNow()).catch(() => undefined);
    };
    window.addEventListener("beforeinstallprompt", onOffer);
    window.addEventListener("appinstalled", onInstalled);

    if (standalone()) {
      if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
      // At most once a day per device: how many people use the installed app.
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // India date, as the server counts
      if (readStore(OPENED_KEY) !== today) {
        writeStore(OPENED_KEY, today);
        void trackAppEventAction("app_opened", platformNow()).catch(() => undefined);
      }
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", onOffer);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  return null;
}

interface InstallState {
  platform: InstallPlatform;
  installed: boolean;
  canPrompt: boolean;
  hidden: boolean;
  touch: boolean;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  const mq = window.matchMedia("(display-mode: standalone)");
  mq.addEventListener("change", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    mq.removeEventListener("change", onChange);
  };
}

// A string, so React sees an unchanged snapshot as equal.
function snapshot(): string {
  const until = Number(readStore(HIDE_KEY) ?? 0);
  return JSON.stringify({
    platform: platformNow(),
    installed: standalone(),
    canPrompt: Boolean(window.__blInstallPrompt),
    hidden: Number.isFinite(until) && until > Date.now(),
    touch: window.matchMedia("(pointer: coarse)").matches,
  } satisfies InstallState);
}

function useInstallState(): InstallState | null {
  const raw = useSyncExternalStore(subscribe, snapshot, () => "");
  return raw ? (JSON.parse(raw) as InstallState) : null;
}

/** Opens the browser's install dialog; false if the person said no. */
async function promptInstall(): Promise<boolean> {
  const offer = window.__blInstallPrompt;
  if (!offer) return false;
  await offer.prompt();
  const { outcome } = await offer.userChoice;
  // An offer can be used once; the browser sends a new one if it applies again.
  window.__blInstallPrompt = null;
  window.dispatchEvent(new Event(CHANGE));
  return outcome === "accepted";
}

function AppIcon() {
  // A plain image: the icon is a fixed 192px PNG, nothing to optimise.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/icons/icon-192.png" alt="" width={48} height={48} className="h-12 w-12 shrink-0 rounded-xl border border-line" />;
}

export function InstallAppCard() {
  const s = useInstallState();
  const [steps, setSteps] = useState(false);
  const [note, setNote] = useState("");
  // Phones and tablets only, never inside the installed app, and only where
  // installing is possible: a browser offer, or iOS (which never makes one).
  if (!s || s.installed || s.hidden || !s.touch || (!s.canPrompt && s.platform !== "ios")) return null;

  const notNow = () => {
    writeStore(HIDE_KEY, String(Date.now() + INSTALL_HIDE_DAYS * 86_400_000));
    window.dispatchEvent(new Event(CHANGE));
  };

  return (
    <Card className="mb-6">
      <div className="flex gap-4" data-testid="install-card">
        <AppIcon />
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">Install the app</h2>
          <p className="mt-1 text-sm text-muted">
            Put Paper Trade on your home screen. It opens full screen, like an app, with nothing to download from an app store.
          </p>
          {steps && <p className="mt-2 text-sm text-ink">{INSTALL_STEPS[s.platform]}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {s.canPrompt ? (
              <button
                type="button"
                className={buttonClass("primary", "sm")}
                onClick={async () => {
                  if (!(await promptInstall())) setNote("No problem. You can install it any time from your Account page.");
                }}
              >
                Install
              </button>
            ) : (
              !steps && (
                <button type="button" className={buttonClass("primary", "sm")} onClick={() => setSteps(true)}>
                  Show me how
                </button>
              )
            )}
            <button type="button" className={buttonClass("ghost", "sm")} onClick={notNow}>
              Not now
            </button>
          </div>
          <p aria-live="polite" className="mt-2 text-xs text-muted">
            {note}
          </p>
        </div>
      </div>
    </Card>
  );
}

export function InstallAppSection() {
  const s = useInstallState();
  const [note, setNote] = useState("");
  return (
    <Card>
      <CardTitle>App on your phone</CardTitle>
      <div className="flex gap-4 text-sm" data-testid="install-section">
        <AppIcon />
        <div className="min-w-0 text-muted">
          {s?.installed ? (
            <p>You are using the installed app.</p>
          ) : (
            <>
              <p>
                Install Paper Trade to open it full screen from your home screen, like an app. There is nothing to download from an app
                store.
              </p>
              {s?.canPrompt && (
                <button
                  type="button"
                  className={`${buttonClass("primary", "sm")} mt-3`}
                  onClick={async () => setNote((await promptInstall()) ? "Installed." : "")}
                >
                  Install the app
                </button>
              )}
              <ul className="mt-3 flex list-disc flex-col gap-1 pl-5">
                <li>
                  <span className="text-ink">iPhone and iPad:</span> {INSTALL_STEPS.ios}
                </li>
                <li>
                  <span className="text-ink">Android:</span> {INSTALL_STEPS.android}
                </li>
                <li>
                  <span className="text-ink">Computer:</span> {INSTALL_STEPS.desktop}
                </li>
              </ul>
              <p className="mt-3 text-xs">
                On iPhone and iPad the installed app keeps its own sign-in, separate from Safari, so you sign in once more inside it.
              </p>
            </>
          )}
          <p aria-live="polite" className="mt-2 text-xs">
            {note}
          </p>
        </div>
      </div>
    </Card>
  );
}

/** Public landing install block highlighting direct Android and iPhone home-screen install (no store needed). */
export function InstallAppLandingStrip() {
  const s = useInstallState();
  const [note, setNote] = useState("");
  const [iosGuide, setIosGuide] = useState(false);

  if (s?.installed) return null;

  return (
    <div className="mt-8 rounded-2xl border border-line bg-sub p-5 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3.5">
          <AppIcon />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink">Install Paper Trade on Android &amp; iOS</h2>
            <p className="mt-1 text-sm text-muted">
              Open it full screen from your home screen. No app store download needed.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {s?.canPrompt ? (
            <>
              <button
                type="button"
                className={buttonClass("primary", "sm")}
                onClick={async () => {
                  setNote((await promptInstall()) ? "Installed to your home screen." : "You can install any time from Account or Chrome menu.");
                }}
              >
                Install on {s.platform === "android" ? "Android" : "this device"}
              </button>
              <button
                type="button"
                className={buttonClass("ghost", "sm")}
                onClick={() => setIosGuide((v) => !v)}
              >
                {iosGuide ? "Hide steps" : "Manual steps"}
              </button>
            </>
          ) : (
            <span className="rounded-full border border-line bg-raised px-3 py-1 text-xs font-medium text-muted">
              No app store needed
            </span>
          )}
        </div>
      </div>
      {(iosGuide || !s?.canPrompt) && (
        <div className="mt-4 grid gap-3 border-t border-line pt-4 text-xs text-muted sm:grid-cols-2">
          <div>
            <span className="font-semibold text-ink">Android (Chrome):</span> {INSTALL_STEPS.android}
          </div>
          <div>
            <span className="font-semibold text-ink">iPhone &amp; iPad (Safari):</span> {INSTALL_STEPS.ios}
          </div>
        </div>
      )}
      {/* Always mounted, so screen readers announce the note when it appears. */}
      <p aria-live="polite" className="mt-2 text-xs text-accent-ink">
        {note}
      </p>
    </div>
  );
}
