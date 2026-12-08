export const TARGET_URLS = [
  "https://www.bilibili.com/video/BV1GJ411x7h7/",
  "https://www.yuna.team/",
  "https://www.ysu.edu.cn/",
  "https://ys.mihoyo.com/",
] as const

export type TargetUrl = (typeof TARGET_URLS)[number]

/** Picks one of the configured destination URLs uniformly at random. */
export function pickRandomTargetUrl(random: () => number = Math.random): TargetUrl {
  const raw = random()
  const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999) : 0
  const index = Math.floor(clamped * TARGET_URLS.length)
  return TARGET_URLS[index] ?? TARGET_URLS[0]
}

export interface ExternalWindowLike {
  open(url?: string | URL, target?: string, features?: string): unknown
  location: {
    assign(url: string): void
  }
}

/**
 * Opens an external URL in the user's browser.
 *
 * Uses `window.open(..., "_blank", "noopener,noreferrer")` first so user-gesture
 * taps on Web open in a new tab without replacing the app tab. When `window.open`
 * returns `null` (for instance from a non-gesture motion sensor callback in
 * Android WebView or under a browser popup blocker), falls back to
 * `location.assign(url)` — on Capacitor Android, `BridgeWebViewClient`
 * intercepts external HTTPS navigations and launches `Intent.ACTION_VIEW` in
 * the system browser while keeping the app WebView alive.
 */
export function openExternalUrl(
  url: string,
  targetWindow: ExternalWindowLike | undefined = typeof window !== "undefined" ? window : undefined
): boolean {
  if (!targetWindow) return false
  try {
    const popup = targetWindow.open(url, "_blank", "noopener,noreferrer")
    if (popup) return true
  } catch {
    // Fall through to location.assign fallback.
  }
  try {
    targetWindow.location.assign(url)
    return true
  } catch {
    return false
  }
}
