import {
  defineDictionary,
  type AppearanceSnapshot,
  type HapticEffect,
  type PluginAppearanceService,
  type PluginHapticsService,
  type PluginMotionService,
  type PluginRouterService,
  type PluginSlotService,
} from "@orahako/sdk"
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import {
  FLIGHT_SPRITE_COLS,
  FLIGHT_SPRITE_FRAME_HEIGHT,
  FLIGHT_SPRITE_FRAME_WIDTH,
  FLIGHT_SPRITE_ROWS,
  flightSpriteDataUrl,
} from "./boot-silhouettes"
import { SHAKE_THRESHOLD_DEGREES, startShakeDetection } from "./shake-detector"
import { openExternalUrl, pickRandomTargetUrl } from "./targets"
import "./splash.css"

declare module "@orahako/sdk" {
  interface SlotMap {
    "shell.gate": { kind: "chain"; owner: Record<string, never> }
  }
}

/** Total startup splash duration in milliseconds. */
export const SPLASH_DURATION_MS = 5000

const EXIT_TRANSITION_MS = 180
const COLD_BOOT_ALIGNMENT_WINDOW_MS = 1500
const MIN_ALIGNED_DURATION_MS = 3500
const BACK_GUARD_PRIORITY = 1000

const SPEED_LINES = [
  { id: "line-1", left: "7.5%", top: "16.11%", width: "13.33%", delay: "-0.2s", duration: "0.9s" },
  { id: "line-2", left: "3.75%", top: "33.89%", width: "8.75%", delay: "-0.55s", duration: "0.8s" },
  { id: "line-3", left: "7.09%", top: "62.22%", width: "15.83%", delay: "-0.75s", duration: "1.1s" },
  { id: "line-4", left: "-1.67%", top: "79.44%", width: "10%", delay: "-0.35s", duration: "0.85s" },
  { id: "line-5", left: "3.75%", top: "90.56%", width: "12.92%", delay: "-0.6s", duration: "1s" },
] as const

const SPARKLES = [
  { id: "sparkle-1", left: "71.66%", top: "56.94%", width: "4.17%", delay: "-0.3s" },
  { id: "sparkle-2", left: "65.2%", top: "69.17%", width: "2.92%", delay: "-0.8s" },
  { id: "sparkle-3", left: "77.08%", top: "45.28%", width: "2.92%", delay: "-0.55s" },
] as const

const splashDictionary = defineDictionary({
  zh: {
    ariaLabel: "正在启动应用，摇动手机或点击屏幕跳转第三方页面",
    title: "摇动手机 或 点击跳转",
    subtitle: "前往第三方页面了解更多",
    opening: "正在打开浏览器…",
    seconds: "{s}s",
  },
  en: {
    ariaLabel: "Starting app, shake phone or tap screen to open external page",
    title: "Shake phone or tap",
    subtitle: "Open external page in browser",
    opening: "Opening browser…",
    seconds: "{s}s",
  },
})

/**
 * Computes how long the plugin splash should stay on screen.
 * On cold start (right after the host BootSplash finishes booting), aligns the
 * total visible splash time to ~5 seconds so the loading screen smoothly extends
 * to 5s. When sideloaded/enabled mid-session, shows the full 5 seconds.
 */
export function computeSplashDurationMs(
  elapsedSincePageOriginMs: number | undefined = typeof performance !== "undefined"
    ? performance.now()
    : undefined
): number {
  if (
    typeof elapsedSincePageOriginMs === "number" &&
    Number.isFinite(elapsedSincePageOriginMs) &&
    elapsedSincePageOriginMs >= 0 &&
    elapsedSincePageOriginMs < COLD_BOOT_ALIGNMENT_WINDOW_MS
  ) {
    return Math.max(MIN_ALIGNED_DURATION_MS, Math.round(SPLASH_DURATION_MS - elapsedSincePageOriginMs))
  }
  return SPLASH_DURATION_MS
}

function resolveColorMode(appearance?: AppearanceSnapshot): "light" | "dark" | undefined {
  if (appearance?.resolvedColorMode === "dark" || appearance?.resolvedColorMode === "light") {
    return appearance.resolvedColorMode
  }
  if (typeof document !== "undefined") {
    if (document.documentElement.classList.contains("dark")) return "dark"
  }
  return undefined
}

interface SplashViewProps {
  readonly durationMs: number
  readonly colorMode?: "light" | "dark"
  readonly motion?: PluginMotionService
  readonly router: PluginRouterService
  readonly performHaptic: (effect: HapticEffect) => void
  readonly onDone: () => void
  readonly ariaLabel: string
  readonly title: string
  readonly subtitle: string
  readonly openingLabel: string
  readonly formatSeconds: (seconds: number) => string
}

function ShakeSplashView({
  durationMs,
  colorMode,
  motion,
  router,
  performHaptic,
  onDone,
  ariaLabel,
  title,
  subtitle,
  openingLabel,
  formatSeconds,
}: SplashViewProps) {
  const [remainingSeconds, setRemainingSeconds] = useState(() =>
    Math.max(1, Math.ceil(durationMs / 1000))
  )
  const [triggered, setTriggered] = useState(false)
  const [exiting, setExiting] = useState(false)

  const settledRef = useRef(false)
  const exitTimerRef = useRef<number | null>(null)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  const beginExit = useCallback(() => {
    setExiting(true)
    if (exitTimerRef.current !== null) return
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null
      onDoneRef.current()
    }, EXIT_TRANSITION_MS)
  }, [])

  const triggerRedirect = useCallback(() => {
    if (settledRef.current) return
    settledRef.current = true
    setTriggered(true)
    performHaptic("confirm")
    const url = pickRandomTargetUrl()
    openExternalUrl(url)
    beginExit()
  }, [beginExit, performHaptic])

  useEffect(() => {
    const startTime = Date.now()
    const deadline = startTime + durationMs

    const removeBackGuard = router.registerBackGuard(() => false, BACK_GUARD_PRIORITY)

    const stopShake = startShakeDetection({
      motion,
      thresholdDeg: SHAKE_THRESHOLD_DEGREES,
      onShake: triggerRedirect,
    })

    const tickInterval = window.setInterval(() => {
      if (settledRef.current) return
      const leftMs = Math.max(0, deadline - Date.now())
      setRemainingSeconds(Math.max(1, Math.ceil(leftMs / 1000)))
    }, 100)

    const finishTimer = window.setTimeout(() => {
      if (settledRef.current) return
      settledRef.current = true
      stopShake()
      beginExit()
    }, durationMs)

    return () => {
      removeBackGuard()
      stopShake()
      window.clearInterval(tickInterval)
      window.clearTimeout(finishTimer)
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current)
        exitTimerRef.current = null
      }
    }
  }, [beginExit, durationMs, motion, router, triggerRedirect])

  const rootClassName = [
    "ss-splash",
    triggered ? "ss-splash-triggered" : "",
    exiting ? "ss-splash-exiting" : "",
  ]
    .filter(Boolean)
    .join(" ")

  const durationStyle = { "--ss-duration": `${durationMs}ms` } as CSSProperties

  return (
    <div
      className={rootClassName}
      style={durationStyle}
      data-theme={colorMode}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={triggerRedirect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          triggerRedirect()
        }
      }}
    >
      {/* Top-right 5s countdown pill */}
      <div className="ss-countdown" aria-live="off">
        <svg className="ss-countdown-ring" viewBox="0 0 16 16" aria-hidden="true">
          <circle className="ss-countdown-track" cx="8" cy="8" r="6" />
          <circle className="ss-countdown-progress" cx="8" cy="8" r="6" />
        </svg>
        <span className="ss-countdown-num">{formatSeconds(remainingSeconds)}</span>
      </div>

      {/* Original Orahako Bad Apple BootSplash artwork */}
      <div className="ss-content" aria-hidden="true">
        <div className="ss-stage">
          <div className="ss-artwork">
            {SPEED_LINES.map((line) => (
              <div
                key={line.id}
                className="ss-speed-track"
                style={{ animationDelay: line.delay, animationDuration: line.duration }}
              >
                <span
                  className="ss-speed-bar"
                  style={{ left: line.left, top: line.top, width: line.width }}
                />
              </div>
            ))}
            {SPARKLES.map((sparkle) => (
              <div
                key={sparkle.id}
                className="ss-sparkle"
                style={{
                  left: sparkle.left,
                  top: sparkle.top,
                  width: sparkle.width,
                  animationDelay: sparkle.delay,
                }}
              >
                <svg className="ss-sparkle-svg" viewBox="0 0 20 20">
                  <path d="m10 0 3 7 7 3-7 3-3 7-3-7-7-3 7-3Z" fill="currentColor" />
                </svg>
              </div>
            ))}
            <div className="ss-flyer">
              <div className="ss-flyer-row">
                <img
                  className="ss-flyer-sprite"
                  src={flightSpriteDataUrl}
                  width={FLIGHT_SPRITE_FRAME_WIDTH * FLIGHT_SPRITE_COLS}
                  height={FLIGHT_SPRITE_FRAME_HEIGHT * FLIGHT_SPRITE_ROWS}
                  alt=""
                  decoding="sync"
                  draggable={false}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Classic shake-to-jump animated prompt (pure CSS + inline SVG) */}
      <div className="ss-prompt-dock" aria-hidden="true">
        <div className="ss-emblem">
          <span className="ss-ripple" />
          <span className="ss-ripple ss-ripple-delay" />
          <svg className="ss-shake-svg" viewBox="0 0 48 48" fill="none">
            {/* Left radiating motion arcs */}
            <g className="ss-wave-left">
              <path
                d="M12.5 17.5C10.2 20.4 10.2 27.6 12.5 30.5"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <path
                d="M8.5 14C5.2 18.6 5.2 29.4 8.5 34"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.6"
              />
            </g>

            {/* Right radiating motion arcs */}
            <g className="ss-wave-right">
              <path
                d="M35.5 17.5C37.8 20.4 37.8 27.6 35.5 30.5"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <path
                d="M39.5 14C42.8 18.6 42.8 29.4 39.5 34"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.6"
              />
            </g>

            {/* Animated rocking smartphone icon */}
            <g className="ss-phone-group">
              <rect
                x="16.5"
                y="9.5"
                width="15"
                height="29"
                rx="3.2"
                stroke="currentColor"
                strokeWidth="2.4"
              />
              <line
                x1="21.5"
                y1="13"
                x2="26.5"
                y2="13"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <circle cx="24" cy="34.2" r="1.25" fill="currentColor" />
            </g>
          </svg>
        </div>

        <div className="ss-capsule">
          <div className="ss-capsule-text">
            <span className="ss-capsule-title">{triggered ? openingLabel : title}</span>
            <span className="ss-capsule-sub">
              <span>{subtitle}</span>
              <span className="ss-chevron">›</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

export interface RegisterShakeSplashContext {
  readonly slots: PluginSlotService
  readonly router: PluginRouterService
  readonly motion?: PluginMotionService
  readonly haptics?: PluginHapticsService
  readonly appearance?: PluginAppearanceService
}

export function registerShakeSplash(ctx: RegisterShakeSplashContext): () => void {
  // Plugin-activation scoped flag: plays once on startup (or when freshly
  // enabled), never re-triggers on route navigation or shell re-renders.
  let consumed = false
  let resolvedDurationMs: number | null = null

  const getDuration = () => {
    if (resolvedDurationMs === null) {
      resolvedDurationMs = computeSplashDurationMs()
    }
    return resolvedDurationMs
  }

  const performHaptic = (effect: HapticEffect) => {
    ctx.haptics?.perform(effect)
  }

  return ctx.slots.inject("shell.gate", () =>
    ctx.slots.register(
      {
        id: "shake-splash-gate",
        slot: "shell.gate",
        order: -100,
        dictionary: splashDictionary,
        inject: () => ({
          getAppearance: () => ctx.appearance?.state.getSnapshot(),
        }),
      },
      function ShakeSplashGate(props): ReactNode {
        const [active, setActive] = useState(() => !consumed)
        const handleDone = useCallback(() => {
          consumed = true
          setActive(false)
        }, [])

        return (
          <>
            {props.children}
            {active ? (
              <ShakeSplashView
                durationMs={getDuration()}
                colorMode={resolveColorMode(props.getAppearance())}
                motion={ctx.motion}
                router={ctx.router}
                performHaptic={performHaptic}
                onDone={handleDone}
                ariaLabel={props.t("ariaLabel")}
                title={props.t("title")}
                subtitle={props.t("subtitle")}
                openingLabel={props.t("opening")}
                formatSeconds={(seconds) => props.t("seconds", { s: seconds })}
              />
            ) : null}
          </>
        )
      }
    )
  )
}
