export const cadAxes = [
  { key: 'x', label: 'X carriage', min: -250, max: 320 },
  { key: 'y', label: 'Y gantry', min: -250, max: 340 },
  { key: 'z', label: 'Z bed', min: 0, max: 300 },
]

export function mapCadPose(position, upper, lower = { x: 0, y: 0, z: 0 }, axes = cadAxes) {
  const pose = {}
  for (const { key, min, max } of axes) {
    const coordinate = position?.[key]
    const start = lower?.[key], end = upper?.[key]
    if (![coordinate, start, end].every(Number.isFinite) || end <= start ||
        coordinate < start || coordinate > end) return null
    pose[key] = min + ((coordinate - start) / (end - start)) * (max - min)
  }
  return pose
}

export function mapLiveCadPose(position, upper, lower, importedGap, axes = cadAxes, allowNonPositiveGap = false) {
  const pose = mapCadPose(position, upper, lower, axes)
  if (!pose || !Number.isFinite(importedGap) || (!allowNonPositiveGap && importedGap <= 0)) return null
  // Klipper Z is the nozzle-to-bed distance. Negative first-layer offsets
  // should not render the bed passing through the nozzles.
  return { ...pose, z: Math.max(0, position.z) - importedGap }
}

export function createCadMotionBuffer(initialPose, initialTime) {
  const delayMs = 400
  let samples
  let clockOffset = null
  let lastSourceTime = null
  function sampleTime(arrival, timing) {
    if (!Number.isFinite(timing?.time) || !Number.isFinite(timing?.age) || timing.age < 0) return arrival
    clockOffset ??= arrival - timing.age - timing.time
    lastSourceTime = timing.time
    return timing.time + clockOffset
  }
  function reset(pose, arrival, timing, pathTime, pathMatched = false) {
    clockOffset = null
    lastSourceTime = null
    const time = sampleTime(arrival, timing)
    samples = [{ pose: { ...pose }, time, pathTime, pathMatched }]
  }
  reset(initialPose, initialTime)
  function push(pose, arrival, timing, pathTime, pathMatched = false) {
    // Temperature/fan packets can repeat a cached position; they are not new
    // motion samples and must not add artificial stationary segments.
    if (Number.isFinite(timing?.time) && lastSourceTime !== null && timing.time <= lastSourceTime) return
    const time = sampleTime(arrival, timing)
    if (time < samples.at(-1).time) return
    const sample = { pose: { ...pose }, time, pathTime, pathMatched }
    if (time === samples.at(-1).time) samples[samples.length - 1] = sample
    else samples.push(sample)
    if (samples.length > 16) samples = samples.slice(-16)
  }
  function sample(time) {
    const playbackTime = time - delayMs
    while (samples.length > 1 && samples[1].time <= playbackTime) samples.shift()
    if (samples.length === 1) {
      const { pose, pathTime } = samples[0]
      return Number.isFinite(pathTime) ? { pose, pathTime, done: true } : { pose, done: true }
    }
    const [from, to] = samples
    // After idle or a long gap, ease from the held pose instead of jumping
    // across a segment whose timestamp is far in the past.
    const start = Math.max(from.time, to.time - delayMs)
    const fraction = Math.max(0, Math.min(1, (playbackTime - start) / (to.time - start)))
    const pose = {
      x: from.pose.x + (to.pose.x - from.pose.x) * fraction,
      y: from.pose.y + (to.pose.y - from.pose.y) * fraction,
      z: from.pose.z + (to.pose.z - from.pose.z) * fraction,
    }
    // Path time is a coordinate on the parsed job, not a clock that runs
    // forward by itself. Use the same source timestamps as the CAD pose.
    let pathTime = from.pathTime
    if (Number.isFinite(pathTime) && Number.isFinite(to.pathTime) && to.pathTime >= pathTime) {
      pathTime += (to.pathTime - pathTime) * fraction
    }
    const done = samples.every(sample => sample.pose.x === pose.x && sample.pose.y === pose.y &&
      sample.pose.z === pose.z && sample.pathTime === pathTime)
    const result = { pose, done }
    if (Number.isFinite(pathTime)) result.pathTime = pathTime
    if (from.pathMatched && to.pathMatched && to.pathTime > from.pathTime) {
      result.bracket = {
        startPose: from.pose, endPose: to.pose, startPathTime: from.pathTime, endPathTime: to.pathTime, fraction,
      }
    }
    return result
  }
  return { reset, push, sample }
}

export function offsetCadPreviewTarget(start, dx, dy, axes = cadAxes) {
  const [x, y] = axes
  return {
    x: Math.max(x.min, Math.min(x.max, start.x + dx)),
    y: Math.max(y.min, Math.min(y.max, start.y + dy)),
  }
}

export function estimatePrinterXY(target, lower, upper, axes = cadAxes) {
  const xy = {}
  for (const { key, min, max } of axes.slice(0, 2)) {
    const offset = target[key], start = lower?.[key], end = upper?.[key]
    if (![offset, start, end].every(Number.isFinite) || end <= start ||
        offset < min || offset > max) return null
    xy[key] = start + ((offset - min) / (max - min)) * (end - start)
  }
  return xy
}

export function mapCalibratedXY(pose, points, toPrinter) {
  if (!Array.isArray(points) || points.length !== 2) return null
  const [a, b] = points
  if (![a, b].every(p => Array.isArray(p) && p.length === 4 && p.every(Number.isFinite))) return null
  const from = toPrinter ? 0 : 2
  const to = 2 - from
  const xy = {}
  for (const [i, key] of ['x', 'y'].entries()) {
    const start = a[from + i], end = b[from + i], value = pose[key]
    if (!Number.isFinite(value) || start === end || value < Math.min(start, end) || value > Math.max(start, end)) return null
    xy[key] = a[to + i] + (value - start) / (end - start) * (b[to + i] - a[to + i])
  }
  return xy
}
