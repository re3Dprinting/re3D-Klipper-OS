export const cadAxes = [
  { key: 'x', label: 'X carriage', min: -250, max: 320 },
  { key: 'y', label: 'Y gantry', min: -250, max: 340 },
  { key: 'z', label: 'Z bed', min: 0, max: 300 },
]

export function mapCadPose(position, upper, lower = { x: 0, y: 0, z: 0 }) {
  const pose = {}
  for (const { key, min, max } of cadAxes) {
    const coordinate = position?.[key]
    const start = lower?.[key], end = upper?.[key]
    if (![coordinate, start, end].every(Number.isFinite) || end <= start ||
        coordinate < start || coordinate > end) return null
    pose[key] = min + ((coordinate - start) / (end - start)) * (max - min)
  }
  return pose
}

export function mapLiveCadPose(position, upper, lower, importedGap) {
  const pose = mapCadPose(position, upper, lower)
  if (!pose || !Number.isFinite(importedGap) || importedGap <= 0) return null
  // Klipper Z is the nozzle-to-bed distance. Negative first-layer offsets
  // should not render the bed passing through the nozzles.
  return { ...pose, z: Math.max(0, position.z) - importedGap }
}

export function interpolateCadPose(from, to, elapsedMs) {
  // Match the gateway's 5 Hz publish cadence without predicting past a sample.
  const fraction = Math.max(0, Math.min(1, elapsedMs / 200))
  if (fraction === 1) return to
  return {
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction,
    z: from.z + (to.z - from.z) * fraction,
  }
}

export function offsetCadPreviewTarget(start, dx, dy) {
  const [x, y] = cadAxes
  return {
    x: Math.max(x.min, Math.min(x.max, start.x + dx)),
    y: Math.max(y.min, Math.min(y.max, start.y + dy)),
  }
}

export function estimatePrinterXY(target, lower, upper) {
  const xy = {}
  for (const { key, min, max } of cadAxes.slice(0, 2)) {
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
