import { Box3, Quaternion, Vector3 } from 'three'

// Start on the straight lower run, after the fixed-end entry bend.
const rollingRuns = { ChainX: { start: 12, axis: 2 }, ChainY: { start: 11, axis: 0 } }

function planeNormalAxis(points) {
  const { x, y, z } = new Box3().setFromPoints(points).getSize(new Vector3())
  return x <= y && x <= z ? 0 : y <= z ? 1 : 2
}

export function solveCableChain(rest, lengths, displacement, rollingAxis) {
  const count = lengths.length
  const normal = planeNormalAxis(rest)
  const u = (normal + 1) % 3
  const v = (normal + 2) % 3
  const target = rest.at(-1).clone().add(displacement)
  const edges = rest.slice(1).map((point, i) => point.clone().sub(rest[i]).setLength(lengths[i]))
  const angles = edges.map((edge) => Math.atan2(edge.getComponent(v), edge.getComponent(u)))
  const radii = edges.map((edge) => Math.hypot(edge.getComponent(u), edge.getComponent(v)))
  let weights = angles.map((_, i) => Math.sin(Math.PI * i / (count - 1)))
  if (rollingAxis !== undefined) {
    const pitch = lengths.reduce((sum, length) => sum + length, 0) / count
    // The return bend advances half the anchor travel: one straight run pays
    // out the same length that the other takes up.
    const shift = displacement.getComponent(rollingAxis) *
      Math.sign(edges[0].getComponent(rollingAxis)) / (2 * pitch)
    const profile = angles.slice()
    const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b))
    const bendStart = profile.findIndex((angle) => Math.abs(angleDelta(angle, profile[0])) > 0.002)
    const bendEnd = profile.findLastIndex((angle) => Math.abs(angleDelta(angle, profile.at(-1))) > 0.002)
    if (bendStart <= 0 || bendEnd <= bendStart) throw new Error('Invalid rolling cable chain profile.')
    weights = profile.map((_, i) => {
      if (i === 0 || i === count - 1) return 0
      const sample = Math.max(0, Math.min(count - 1, i - shift))
      const j = Math.floor(sample)
      angles[i] = profile[j] + angleDelta(profile[Math.min(j + 1, count - 1)], profile[j]) * (sample - j)
      // Endpoint corrections act on the return bend, not the straight runs.
      const t = (sample - bendStart + 1) / (bendEnd - bendStart + 2)
      return t > 0 && t < 1 ? Math.sin(Math.PI * t) : 0
    })
  }
  const smooth = (values) => {
    let result = values.map((value, i) => value * weights[i])
    for (let pass = 0; pass < 8; pass++) {
      result = result.map((value, i) => (2 * value + (result[i - 1] ?? 0) + (result[i + 1] ?? 0)) / 4)
    }
    return result.map((value, i) => value * weights[i])
  }

  // Fit the moving endpoint by rotating fixed-length spans. Smoothing the angle
  // corrections spreads the bend across several links instead of folding one joint.
  for (let pass = 0; pass < 48; pass++) {
    const alongU = angles.map((angle, i) => radii[i] * Math.cos(angle))
    const alongV = angles.map((angle, i) => radii[i] * Math.sin(angle))
    const du = target.getComponent(u) - rest[0].getComponent(u) - alongU.reduce((a, b) => a + b, 0)
    const dv = target.getComponent(v) - rest[0].getComponent(v) - alongV.reduce((a, b) => a + b, 0)
    if (du ** 2 + dv ** 2 < 1e-14) {
      const points = [rest[0].clone()]
      for (let i = 0; i < count; i++) {
        const edge = edges[i].setComponent(u, alongU[i]).setComponent(v, alongV[i])
        points.push(points[i].clone().add(edge))
      }
      if (points[count].distanceToSquared(target) > 1e-10) break
      points[count].copy(target)
      return points
    }

    // Two endpoint coordinates constrain all span angles; use the smoothed Jacobian
    // to choose a distributed correction while keeping the terminal tangents fixed.
    const jacU = alongV.map((value) => -value)
    const jacV = alongU
    const smoothU = smooth(jacU)
    const smoothV = smooth(jacV)
    const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0)
    const uu = dot(jacU, smoothU)
    const uv = dot(jacU, smoothV)
    const vv = dot(jacV, smoothV)
    const det = uu * vv - uv * uv
    if (det <= 1e-14) break
    const a = (du * vv - dv * uv) / det
    const b = (dv * uu - du * uv) / det
    const corrections = smoothU.map((value, i) => a * value + b * smoothV[i])
    const scale = 0.2 / Math.max(0.2, ...corrections.map(Math.abs))
    for (let i = 0; i < count; i++) angles[i] += corrections[i] * scale
  }
  throw new Error('Cable chain could not reach its anchor at this offset.')
}

export function createCadCableChain(chain) {
  const sourceName = (link) => link.userData.name ?? link.name
  const links = [...chain.children].sort((a, b) => sourceName(a).localeCompare(sourceName(b)))
  if (links.length < 2 || links.some((link, i) => sourceName(link) !== `Link_${String(i).padStart(3, '0')}`)) {
    throw new Error(`Invalid link sequence in ${chain.name}.`)
  }
  const box = new Box3()
  const centers = links.map((link) => chain.worldToLocal(box.setFromObject(link, true).getCenter(new Vector3())))
  const registered = chain.userData.rollingRun
  if (registered !== undefined && (!registered || typeof registered !== 'object' ||
      !Number.isInteger(registered.start) || registered.start < 0 ||
      registered.start > links.length - 4 || !Number.isInteger(registered.axis) ||
      registered.axis < 0 || registered.axis > 2)) {
    throw new Error(`Invalid rolling run in ${chain.name}.`)
  }
  const rolling = registered ?? rollingRuns[chain.name]
  const fixedThrough = rolling?.start ?? 0
  if (fixedThrough && links.length < fixedThrough + 4) throw new Error(`Missing free links in ${chain.name}.`)
  const lengths = centers.slice(1).map((center, i) => center.distanceTo(centers[i]))
  if (lengths.some((length) => !Number.isFinite(length) || length < 0.015 || length > 0.025)) {
    throw new Error(`Invalid link spacing in ${chain.name}.`)
  }
  const tangent = (points, i) => new Vector3().subVectors(
    points[Math.min(i + 1, points.length - 1)], points[Math.max(0, i - 1)],
  ).normalize()
  const tangents = centers.map((_, i) => tangent(centers, i))
  const hingeAxis = new Vector3().setComponent(planeNormalAxis(centers), 1)
  const planarTangents = tangents.map(direction => direction.clone().projectOnPlane(hingeAxis).normalize())
  const rest = links.map((link) => ({ position: link.position.clone(), rotation: link.quaternion.clone() }))
  const rotation = new Quaternion()
  const direction = new Vector3(), cross = new Vector3()
  const previousDisplacement = new Vector3()
  const freeCenters = centers.slice(fixedThrough)
  const freeLengths = lengths.slice(fixedThrough)

  return (displacement) => {
    if (displacement.equals(previousDisplacement)) return
    const points = displacement.lengthSq() === 0
      ? null
      : solveCableChain(freeCenters, freeLengths, displacement, rolling?.axis)
    for (let i = fixedThrough ? fixedThrough + 1 : 0; i < links.length; i++) {
      if (!points) {
        links[i].position.copy(rest[i].position)
        links[i].quaternion.copy(rest[i].rotation)
        continue
      }
      const freeIndex = i - fixedThrough
      // Shortest 3D rotations can flip at opposite tangents when imported
      // centers drift slightly out of plane. Real links turn only on the hinge.
      direction.copy(tangent(points, freeIndex)).projectOnPlane(hingeAxis).normalize()
      rotation.setFromAxisAngle(hingeAxis, Math.atan2(
        cross.crossVectors(planarTangents[i], direction).dot(hingeAxis),
        planarTangents[i].dot(direction),
      ))
      links[i].quaternion.copy(rotation).multiply(rest[i].rotation)
      links[i].position.copy(rest[i].position).sub(centers[i]).applyQuaternion(rotation).add(points[freeIndex])
    }
    previousDisplacement.copy(displacement)
  }
}
