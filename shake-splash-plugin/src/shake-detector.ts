import type {
  GameRotationVectorSample,
  GyroscopeSample,
  MotionSample,
  PluginMotionService,
} from "@orahako/sdk"

/** Default angular displacement threshold in degrees for shake/tilt detection. */
export const SHAKE_THRESHOLD_DEGREES = 3

const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

/** Ignore tiny stationary gyroscope drift below ~4.5 deg/s. */
const GYRO_DEADZONE_RAD_PER_SEC = 0.08
/** Decay time constant for integrated gyroscope angle so slow drift does not accumulate. */
const GYRO_DECAY_SECONDS = 0.45
/** Cap single-step dt when timestamps jump (e.g. after pause). */
const MAX_INTEGRATION_DT_SECONDS = 0.15

export interface Quaternion {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly w: number
}

function normalizeQuaternion(q: Quaternion): Quaternion | null {
  const norm = Math.hypot(q.x, q.y, q.z, q.w)
  if (!Number.isFinite(norm) || norm < 0.25) return null
  return {
    x: q.x / norm,
    y: q.y / norm,
    z: q.z / norm,
    w: q.w / norm,
  }
}

/**
 * Exact 3D rotation angle in degrees between two orientations represented as
 * quaternions: `2 * acos(min(1, |q1 · q2|))`.
 */
export function quaternionAngleDegrees(a: Quaternion, b: Quaternion): number {
  const qa = normalizeQuaternion(a)
  const qb = normalizeQuaternion(b)
  if (!qa || !qb) return 0
  const dot = Math.min(1, Math.abs(qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w))
  return 2 * Math.acos(dot) * RAD_TO_DEG
}

/**
 * Converts W3C DeviceOrientation intrinsic Z-X'-Y'' Euler angles (in degrees)
 * into a unit quaternion so angular displacement is free of 0°/360° wrap jumps
 * and gimbal artifacts.
 */
export function eulerToQuaternion(alphaDeg: number, betaDeg: number, gammaDeg: number): Quaternion {
  const z = (alphaDeg * DEG_TO_RAD) / 2
  const x = (betaDeg * DEG_TO_RAD) / 2
  const y = (gammaDeg * DEG_TO_RAD) / 2

  const cz = Math.cos(z)
  const sz = Math.sin(z)
  const cx = Math.cos(x)
  const sx = Math.sin(x)
  const cy = Math.cos(y)
  const sy = Math.sin(y)

  return {
    w: cx * cy * cz - sx * sy * sz,
    x: sx * cy * cz - cx * sy * sz,
    y: cx * sy * cz + sx * cy * sz,
    z: cx * cy * sz + sx * sy * cz,
  }
}

function shortestAngleDiffDegrees(a: number, b: number): number {
  const diff = ((a - b + 540) % 360) - 180
  return Math.abs(diff)
}

function shortestAngleDiffRadians(a: number, b: number): number {
  const twoPi = Math.PI * 2
  const diff = ((((a - b + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI
  return Math.abs(diff)
}

export interface ShakeEvaluator {
  pushRotationVector(sample: GameRotationVectorSample): boolean
  pushGyroscope(sample: GyroscopeSample): boolean
  pushDeviceOrientation(alpha: number | null, beta: number | null, gamma: number | null): boolean
  pushDeviceMotionRotationRate(
    alphaDegPerSec: number | null,
    betaDegPerSec: number | null,
    gammaDegPerSec: number | null,
    intervalMs: number
  ): boolean
  reset(): void
}

/**
 * Stateful, pure evaluator that returns `true` once the device rotates or
 * shakes by at least `thresholdDeg` (default 3°) from its initial orientation.
 */
export function createShakeEvaluator(thresholdDeg = SHAKE_THRESHOLD_DEGREES): ShakeEvaluator {
  let baselineQuat: Quaternion | null = null
  let baselineEulerRad: { azimuth: number; pitch: number; roll: number } | null = null
  let lastGyroTimestamp: number | null = null
  let accumulatedGyroDeg = 0

  let baselineWebQuat: Quaternion | null = null
  let baselineWebTilt: { beta: number; gamma: number } | null = null
  let accumulatedWebRateDeg = 0

  const integrateRate = (magnitudeDegPerSec: number, dtSeconds: number, current: number): number => {
    if (dtSeconds <= 0 || dtSeconds > MAX_INTEGRATION_DT_SECONDS) return current
    const decayed = current * Math.exp(-dtSeconds / GYRO_DECAY_SECONDS)
    return decayed + magnitudeDegPerSec * dtSeconds
  }

  return {
    pushRotationVector(sample) {
      const quat = normalizeQuaternion({
        x: sample.x,
        y: sample.y,
        z: sample.z,
        w: sample.w,
      })
      if (quat) {
        if (!baselineQuat) {
          baselineQuat = quat
          return false
        }
        return quaternionAngleDegrees(baselineQuat, quat) >= thresholdDeg
      }

      if (
        Number.isFinite(sample.azimuth) &&
        Number.isFinite(sample.pitch) &&
        Number.isFinite(sample.roll)
      ) {
        if (!baselineEulerRad) {
          baselineEulerRad = {
            azimuth: sample.azimuth,
            pitch: sample.pitch,
            roll: sample.roll,
          }
          return false
        }
        const dAz = shortestAngleDiffRadians(sample.azimuth, baselineEulerRad.azimuth) * RAD_TO_DEG
        const dPitch = shortestAngleDiffRadians(sample.pitch, baselineEulerRad.pitch) * RAD_TO_DEG
        const dRoll = shortestAngleDiffRadians(sample.roll, baselineEulerRad.roll) * RAD_TO_DEG
        return Math.hypot(dAz, dPitch, dRoll) >= thresholdDeg
      }
      return false
    },

    pushGyroscope(sample) {
      if (lastGyroTimestamp === null) {
        lastGyroTimestamp = sample.timestamp
        return false
      }
      const dtSeconds = (sample.timestamp - lastGyroTimestamp) / 1000
      lastGyroTimestamp = sample.timestamp

      const speedRadPerSec = Math.hypot(sample.x, sample.y, sample.z)
      const effectiveRadPerSec =
        speedRadPerSec > GYRO_DEADZONE_RAD_PER_SEC ? speedRadPerSec : 0
      accumulatedGyroDeg = integrateRate(
        effectiveRadPerSec * RAD_TO_DEG,
        dtSeconds,
        accumulatedGyroDeg
      )
      return accumulatedGyroDeg >= thresholdDeg
    },

    pushDeviceOrientation(alpha, beta, gamma) {
      const hasAlpha = typeof alpha === "number" && Number.isFinite(alpha)
      const hasBeta = typeof beta === "number" && Number.isFinite(beta)
      const hasGamma = typeof gamma === "number" && Number.isFinite(gamma)
      if (!hasBeta || !hasGamma) return false

      if (hasAlpha) {
        const quat = eulerToQuaternion(alpha, beta, gamma)
        if (!baselineWebQuat) {
          baselineWebQuat = quat
          return false
        }
        return quaternionAngleDegrees(baselineWebQuat, quat) >= thresholdDeg
      }

      if (!baselineWebTilt) {
        baselineWebTilt = { beta, gamma }
        return false
      }
      const dBeta = shortestAngleDiffDegrees(beta, baselineWebTilt.beta)
      const dGamma = shortestAngleDiffDegrees(gamma, baselineWebTilt.gamma)
      return Math.hypot(dBeta, dGamma) >= thresholdDeg
    },

    pushDeviceMotionRotationRate(alphaDegPerSec, betaDegPerSec, gammaDegPerSec, intervalMs) {
      const a = typeof alphaDegPerSec === "number" && Number.isFinite(alphaDegPerSec) ? alphaDegPerSec : 0
      const b = typeof betaDegPerSec === "number" && Number.isFinite(betaDegPerSec) ? betaDegPerSec : 0
      const g = typeof gammaDegPerSec === "number" && Number.isFinite(gammaDegPerSec) ? gammaDegPerSec : 0
      const speedDegPerSec = Math.hypot(a, b, g)
      const deadzoneDegPerSec = GYRO_DEADZONE_RAD_PER_SEC * RAD_TO_DEG
      const effective = speedDegPerSec > deadzoneDegPerSec ? speedDegPerSec : 0
      const dtSeconds = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs / 1000 : 0.02
      accumulatedWebRateDeg = integrateRate(effective, dtSeconds, accumulatedWebRateDeg)
      return accumulatedWebRateDeg >= thresholdDeg
    },

    reset() {
      baselineQuat = null
      baselineEulerRad = null
      lastGyroTimestamp = null
      accumulatedGyroDeg = 0
      baselineWebQuat = null
      baselineWebTilt = null
      accumulatedWebRateDeg = 0
    },
  }
}

export interface StartShakeDetectionOptions {
  readonly motion?: PluginMotionService
  readonly thresholdDeg?: number
  readonly onShake: () => void
}

/**
 * Starts listening for device rotation/shake exceeding `thresholdDeg` (default 3°).
 *
 * Uses Orahako's permission-free `ctx.motion` (`native.motion@1`) on Android
 * first (`gameRotationVector` + `gyroscope`), and automatically falls back to
 * Web `DeviceOrientationEvent` / `DeviceMotionEvent` when native motion is
 * unavailable. Returns an idempotent `stop()` cleanup function.
 */
export function startShakeDetection(options: StartShakeDetectionOptions): () => void {
  const thresholdDeg = options.thresholdDeg ?? SHAKE_THRESHOLD_DEGREES
  const evaluator = createShakeEvaluator(thresholdDeg)

  let stopped = false
  let triggered = false
  let nativeStop: (() => void) | null = null
  let webStop: (() => void) | null = null

  const fire = () => {
    if (stopped || triggered) return
    triggered = true
    stopAll()
    options.onShake()
  }

  const attachWebFallback = () => {
    if (stopped || triggered || webStop || typeof window === "undefined") return

    let sawOrientation = false

    const handleOrientation = (event: DeviceOrientationEvent) => {
      if (stopped || triggered) return
      if (event.beta !== null && event.gamma !== null) {
        sawOrientation = true
      }
      if (evaluator.pushDeviceOrientation(event.alpha, event.beta, event.gamma)) {
        fire()
      }
    }

    const handleMotion = (event: DeviceMotionEvent) => {
      if (stopped || triggered || sawOrientation) return
      const rate = event.rotationRate
      if (!rate) return
      if (
        evaluator.pushDeviceMotionRotationRate(
          rate.alpha,
          rate.beta,
          rate.gamma,
          event.interval || 20
        )
      ) {
        fire()
      }
    }

    window.addEventListener("deviceorientation", handleOrientation, { passive: true })
    window.addEventListener("devicemotion", handleMotion, { passive: true })

    webStop = () => {
      window.removeEventListener("deviceorientation", handleOrientation)
      window.removeEventListener("devicemotion", handleMotion)
    }
  }

  const stopAll = () => {
    const stopNative = nativeStop
    nativeStop = null
    stopNative?.()

    const stopWeb = webStop
    webStop = null
    stopWeb?.()
  }

  const handleNativeSample = (sample: MotionSample) => {
    if (stopped || triggered) return
    if (sample.sensor === "gameRotationVector") {
      if (evaluator.pushRotationVector(sample)) {
        fire()
      }
    } else if (sample.sensor === "gyroscope") {
      if (evaluator.pushGyroscope(sample)) {
        fire()
      }
    }
  }

  if (options.motion?.isAvailable()) {
    const sub = options.motion.subscribe(handleNativeSample, {
      sensors: ["gameRotationVector", "gyroscope"],
      rate: "game",
      onError: () => {
        attachWebFallback()
      },
    })
    nativeStop = () => sub.stop()
    void sub.ready.then((active) => {
      if (!active && !stopped && !triggered) {
        attachWebFallback()
      }
    })
  } else {
    attachWebFallback()
  }

  return () => {
    if (stopped) return
    stopped = true
    stopAll()
  }
}
