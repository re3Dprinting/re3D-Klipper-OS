// Original 2.85 mm GB4 CAD: shaft to filament centerline 6.985 mm, so the
// nominal filament contact radius is 6.985 - 2.85 / 2. Grip varies in use.
export const GB4_CAD_MM_PER_REV = 2 * Math.PI * 5.56
const TURN = 2 * Math.PI
export const DRIVE_SAMPLE_HOLD_MS = 500
const positive = value => Number.isFinite(value) && value > 0

export function extruderDriveReading(calibration, velocityMmS, allowCadEstimate = false) {
  const reported = positive(calibration?.output_mm_per_rev)
  const mmPerRev = reported ? calibration.output_mm_per_rev : allowCadEstimate ? GB4_CAD_MM_PER_REV : null
  const basis = reported ? (calibration.ratio_source === 'provided' ? 'provided' : 'klipper') : mmPerRev ? 'cad' : null
  const speed = Number.isFinite(velocityMmS) ? velocityMmS : null
  return {
    velocityMmS: speed, mmPerRev, basis,
    shaftRpm: speed !== null && mmPerRev ? speed * 60 / mmPerRev : null,
    motorRpm: speed !== null && positive(calibration?.motor_mm_per_rev) ? speed * 60 / calibration.motor_mm_per_rev : null,
  }
}

export function playbackDriveAngles(program, sample, mmPerRev) {
  const distances = program?.filamentTravel
  const moveIndex = sample?.moveIndex
  const start = 2 * moveIndex
  if (!distances || !Number.isInteger(moveIndex) || start < 0 || start + 3 >= distances.length ||
      !Number.isFinite(sample.progress)) return [0, 0]
  const progress = Math.min(1, Math.max(0, sample.progress))
  return [0, 1].map(tool => {
    if (!positive(mmPerRev?.[tool])) return 0
    const from = distances[start + tool], to = distances[start + 2 + tool]
    return (from + progress * (to - from)) * TURN / mmPerRev[tool]
  })
}

export function createLiveExtruderDrive() {
  const held = [0, 0]
  let active = null, anchor = null

  function elapsed(nowMs) {
    return Math.max(0, Math.min(nowMs, active.expires) - active.start)
  }
  function correctionAt(ms) {
    return active.blendMs > 0 ? active.correction * Math.min(1, ms / active.blendMs) : 0
  }
  function offset(ms) {
    return active.rate * ms / 1000 + correctionAt(ms)
  }

  function stop(nowMs) {
    if (active) held[active.tool] += offset(elapsed(nowMs))
    active = anchor = null
  }

  function observe(report, nowMs) {
    const {tool, velocity, mmPerRev, sampleTime, sampleAge, positionMm, positionTimeMs, positionAgeMs} = report ?? {}
    if (active && Number.isFinite(sampleTime) && sampleTime < active.sampleTime) return
    if ((tool !== 0 && tool !== 1) || !Number.isFinite(sampleTime) || sampleTime < 0 || !Number.isFinite(sampleAge) ||
        sampleAge < 0 || sampleAge >= DRIVE_SAMPLE_HOLD_MS || !Number.isFinite(velocity) || !positive(mmPerRev)) {
      stop(nowMs)
      return
    }
    const sameDrive = active?.tool === tool && active.mmPerRev === mmPerRev
    if (!sameDrive) anchor = null
    const freshPosition = Number.isFinite(positionMm) && Number.isFinite(positionTimeMs) && positionTimeMs >= 0 &&
      Number.isFinite(positionAgeMs) && positionAgeMs >= 0 && positionAgeMs < DRIVE_SAMPLE_HOLD_MS
    const newPosition = freshPosition && (!anchor || positionTimeMs > anchor.time)
    if (sameDrive && sampleTime === active.sampleTime && velocity === active.velocity && !newPosition) return

    let correction = 0, blendMs = 0
    if (active) {
      const ms = elapsed(nowMs)
      held[active.tool] += offset(ms)
      if (nowMs >= active.expires) anchor = null
      else if (sameDrive && ms < active.blendMs) {
        correction = active.correction - correctionAt(ms)
        blendMs = active.blendMs - ms
      }
    }
    const rate = velocity * TURN / mmPerRev
    const expires = nowMs + DRIVE_SAMPLE_HOLD_MS - sampleAge
    if (newPosition) {
      let angle = held[tool] - rate * positionAgeMs / 1000
      // Klipper can return a zero E coordinate when the active trap queue is
      // empty. A resting zero discontinuity cannot establish physical travel.
      const emptyQueue = anchor && positionMm === 0 && anchor.position !== 0 && !velocity && !anchor.velocity
      if (anchor && !emptyQueue) {
        const interval = positionTimeMs - anchor.time
        const delta = positionMm - anchor.position
        // Reject coordinate resets, allowing short extrusion bursts between
        // reports and faster measured load/unload moves.
        const travelLimit = 1 + 2 * Math.max(50, Math.abs(velocity), Math.abs(anchor.velocity)) * interval / 1000
        if (interval <= DRIVE_SAMPLE_HOLD_MS && Math.abs(delta) <= travelLimit) {
          angle = anchor.angle + delta * TURN / mmPerRev
          correction = angle + rate * positionAgeMs / 1000 - held[tool]
          blendMs = Math.min(interval, 200, expires - nowMs)
        }
      }
      if (!emptyQueue) anchor = { time: positionTimeMs, position: positionMm, velocity, angle }
    }
    active = { tool, mmPerRev, sampleTime, velocity, rate, correction, blendMs, start: nowMs, expires }
  }

  function sample(nowMs) {
    const angles = held.slice()
    if (!active) return { angles, moving: false }
    const ms = elapsed(nowMs)
    angles[active.tool] += offset(ms)
    const moving = nowMs < active.expires && (active.rate !== 0 || (Math.abs(active.correction) > 1e-9 && ms < active.blendMs))
    return { angles, moving }
  }
  return { observe, sample, stop }
}
