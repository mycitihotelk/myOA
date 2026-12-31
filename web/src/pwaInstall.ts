export const INSTALL_DISMISS_KEY = "myoa_install_dismissed";
export const INSTALL_AFTER_PASSWORD_KEY = "myoa_after_password_setup";

export interface BeforeInstallPromptEventLike extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function isStandaloneDisplay(win?: { matchMedia?: (q: string) => { matches: boolean }; navigator?: { standalone?: boolean } }): boolean {
  const target = win ?? (typeof window === "undefined" ? undefined : {
    matchMedia: typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined,
    navigator: { standalone: Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone) },
  });
  if (!target) return false;
  const media = typeof target.matchMedia === "function" ? target.matchMedia("(display-mode: standalone)") : null;
  if (media && media.matches) return true;
  return Boolean(target.navigator && target.navigator.standalone);
}

export function isIosInstallTarget(nav?: { userAgent?: string; platform?: string; maxTouchPoints?: number }): boolean {
  const target = nav ?? (typeof navigator === "undefined" ? undefined : navigator);
  if (!target) return false;
  const ua = String(target.userAgent || "");
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return target.platform === "MacIntel" && Number(target.maxTouchPoints || 0) > 1;
}

export function shouldShowInstallBanner(opts: {
  standalone: boolean;
  dismissed: boolean;
  fromInviteOrReset: boolean;
  afterPasswordSetup: boolean;
}): boolean {
  if (opts.standalone || opts.dismissed) return false;
  return opts.fromInviteOrReset || opts.afterPasswordSetup;
}

export function readInstallDismissed(storage: { getItem: (k: string) => string | null } | undefined = typeof localStorage === "undefined" ? undefined : localStorage): boolean {
  if (!storage) return false;
  return storage.getItem(INSTALL_DISMISS_KEY) === "1";
}

export function writeInstallDismissed(storage: { setItem: (k: string, v: string) => void } | undefined = typeof localStorage === "undefined" ? undefined : localStorage): void {
  if (!storage) {
    console.error("pwa.install_dismiss_skipped", "storage unavailable");
    return;
  }
  storage.setItem(INSTALL_DISMISS_KEY, "1");
}

export function markAfterPasswordSetup(storage: { setItem: (k: string, v: string) => void } | undefined = typeof sessionStorage === "undefined" ? undefined : sessionStorage): void {
  if (!storage) {
    console.error("pwa.after_password_flag_skipped", "session storage unavailable");
    return;
  }
  storage.setItem(INSTALL_AFTER_PASSWORD_KEY, "1");
}

export function readAfterPasswordSetup(storage: { getItem: (k: string) => string | null } | undefined = typeof sessionStorage === "undefined" ? undefined : sessionStorage): boolean {
  if (!storage) return false;
  return storage.getItem(INSTALL_AFTER_PASSWORD_KEY) === "1";
}
