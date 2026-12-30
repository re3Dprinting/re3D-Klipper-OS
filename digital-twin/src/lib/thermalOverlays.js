import { Box3, CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three'

const bandHeaters = ['extruder', 'extruder1', 'extruder2']

export function cadHeaterBandAnchors(carriage) {
  if (carriage?.userData.process !== 'fgf') return []
  const meshes = carriage.getObjectByName('GBXToolhead')?.children.filter(node =>
    (node.userData.name ?? node.name) === 'Heater cuffs' && node.isMesh) ?? []
  if (meshes.length !== 1) throw new Error('FGF temperature labels require one heater-cuff mesh.')
  const object = meshes[0], geometry = object.geometry
  const positions = geometry.getAttribute('position'), index = geometry.index
  if (!positions || (index?.count ?? positions.count) % 3 !== 0) {
    throw new Error('FGF heater cuffs require triangle geometry.')
  }
  const triangles = []
  const point = new Vector3()
  for (let i = 0; i < (index?.count ?? positions.count); i += 3) {
    const bounds = new Box3()
    for (let j = 0; j < 3; j++) {
      bounds.expandByPoint(point.fromBufferAttribute(positions, index ? index.getX(i + j) : i + j))
    }
    triangles.push(bounds)
  }
  triangles.sort((a, b) => a.min.y - b.min.y)
  const bands = []
  // Merge occupied triangle spans, not vertex rows on the cylindrical end faces.
  for (const bounds of triangles) {
    const previous = bands.at(-1)
    if (previous && bounds.min.y <= previous.max.y + 0.000001) previous.union(bounds)
    else bands.push(bounds)
  }
  if (bands.length !== bandHeaters.length || bands.some(bounds =>
    ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite) ||
    bounds.max.y <= bounds.min.y || bounds.max.z <= bounds.min.z)) {
    throw new Error('FGF temperature labels require three separate, finite heater bands.')
  }
  return bands.map((bounds, i) => ({
    id: bandHeaters[i], object, local: bounds.getCenter(new Vector3()),
    radius: (bounds.max.z - bounds.min.z) / 2,
  }))
}

export function heaterBandReadings(heaters, available) {
  return bandHeaters.map((id, i) => {
    const alias = ['nozzle', 'nozzle_right'][i]
    const channel = heaters?.[id] ?? (alias ? heaters?.[alias] : undefined)
    const actual = available && Number.isFinite(channel?.actual) ? channel.actual : null
    return { id, actual, status: !available ? 'Offline' : actual === null ? 'Unavailable' : 'Live',
      display: `${actual === null ? '\u2014' : actual.toFixed(1)}\u00b0C` }
  })
}

export function createHeaterBandLabels(anchors) {
  const group = new Group()
  group.name = 'FGF heater band temperatures'
  const geometry = new PlaneGeometry(32, 24)
  const labels = anchors.map(anchor => {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 256
    const ink = canvas.getContext('2d')
    if (!ink) throw new Error('Unable to create FGF heater temperature labels.')
    ink.textAlign = 'center'
    ink.textBaseline = 'middle'
    const texture = new CanvasTexture(canvas)
    texture.colorSpace = SRGBColorSpace
    const mount = new Mesh(geometry, new MeshBasicMaterial({
      map: texture, transparent: true, depthWrite: false, toneMapped: false,
    }))
    mount.name = `${anchor.id} heater temperature`
    mount.raycast = () => {}
    group.add(mount)
    return { anchor, mount, canvas, ink, texture, painted: null }
  })
  const local = new Vector3(), normal = new Vector3(), facing = new Vector3(0, 0, 1)
  function update(readings) {
    for (const label of labels) {
      const { anchor, mount, canvas, ink, texture } = label
      const reading = readings.find(item => item.id === anchor.id)
      if (!reading) throw new Error(`Missing temperature reading for ${anchor.id}.`)
      local.copy(anchor.local)
      local.x -= anchor.radius + 0.0007
      local.z -= 0.004
      mount.position.copy(anchor.object.localToWorld(local))
      normal.set(-1, 0, 0).transformDirection(anchor.object.matrixWorld)
      mount.quaternion.setFromUnitVectors(facing, normal)
      Object.assign(mount.userData, reading)
      const painted = `${reading.status}:${reading.display}`
      if (painted === label.painted) continue
      ink.clearRect(0, 0, canvas.width, canvas.height)
      ink.fillStyle = reading.actual === null ? '#999da6' : '#ffd400'
      ink.font = 'bold 48px monospace'
      ink.fillText(reading.id, 256, 64)
      ink.fillStyle = reading.actual === null ? '#999da6' : '#f0f3f5'
      ink.font = 'bold 96px monospace'
      ink.fillText(reading.display, 256, 170, 490)
      texture.needsUpdate = true
      label.painted = painted
    }
  }
  return { group, update }
}

export function cadHotendAnchors(carriage) {
  if (carriage.userData.process === 'fgf') {
    const tips = carriage.userData.nozzleTips
    if (!Array.isArray(tips) || tips.length !== 1 || !Array.isArray(tips[0]) ||
        tips[0].length !== 3 || !tips[0].every(Number.isFinite)) {
      throw new Error('FGF carriage requires one explicit, finite nozzle tip.')
    }
    return tips.map(tip => new Vector3(...tip))
  }
  const bounds = new Box3().setFromObject(carriage, true)
  const points = []
  carriage.traverse((node) => {
    const positions = node.geometry?.getAttribute('position')
    if (!positions) return
    for (let i = 0; i < positions.count; i++) {
      const point = new Vector3().fromBufferAttribute(positions, i).applyMatrix4(node.matrixWorld)
      if (point.y <= bounds.min.y + 0.001) points.push(point)
    }
  })
  points.sort((a, b) => a.z - b.z)
  let split = 0, gap = 0
  for (let i = 1; i < points.length; i++) {
    const distance = points[i].z - points[i - 1].z
    if (distance > gap) { gap = distance; split = i }
  }
  if (gap < 0.005) return []
  return [points.slice(0, split), points.slice(split)].map((group) =>
    carriage.worldToLocal(new Box3().setFromPoints(group).getCenter(new Vector3())))
}

export function thermalReadings(heaters, activeExtruder, available) {
  const activeKnown = available && ['extruder', 'extruder1'].includes(activeExtruder)
  return [
    { id: 'left', label: 'Left hotend', heater: 'nozzle', extruder: 'extruder' },
    { id: 'right', label: 'Right hotend', heater: 'nozzle_right', extruder: 'extruder1' },
  ].map(({ heater, extruder, ...item }) => {
    const actual = available && Number.isFinite(heaters[heater]?.actual) ? heaters[heater].actual : null
    const target = available && Number.isFinite(heaters[heater]?.target) ? heaters[heater].target : null
    const active = Boolean(extruder && activeKnown && activeExtruder === extruder)
    return { ...item, actual, target, active,
      status: !available ? 'Offline' : actual === null ? 'Unavailable'
        : activeKnown ? active ? 'Active tool' : 'Standby tool' : 'Tool unknown' }
  })
}

// Older gateways may report an empty heater-fan alias. Their two hotend
// readings still describe the stock GB4 shared front-fan control.
function frontFanDuty(heaters) {
  const nozzles = [heaters?.nozzle, heaters?.nozzle_right]
  if (nozzles.some(h => (Number.isFinite(h?.target) && h.target > 0) ||
      (Number.isFinite(h?.actual) && h.actual > 50))) return 1
  return nozzles.every(h => h?.target === 0 && Number.isFinite(h.actual) && h.actual <= 50) ? 0 : null
}

export function fanReadings(fans, available, heaters) {
  return [
    { id: 'hotend_cooling', label: 'Hotend cooling' },
    { id: 'part_cooling', label: 'Part cooling' },
  ].map((fan) => {
    const channel = fans?.[fan.id]
    const value = channel?.speed
    let speed = available && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
    const tach = channel?.rpm
    let rpm = available && Number.isFinite(tach) && tach >= 0 ? tach : null
    let fromHeaters = channel?.speed_source === 'heater_rule'
    if (available && fan.id === 'hotend_cooling' && !channel?.speed_source) {
      const duty = frontFanDuty(heaters)
      const oldAliasConflict = channel?.source === 'heater_fan heatbreak_fan' && speed !== null && speed !== duty
      if (duty !== null && (speed === null || oldAliasConflict)) {
        speed = duty
        if (oldAliasConflict) rpm = null
        fromHeaters = true
      }
    }
    const rated = channel?.rated_rpm
    const estimatedRpm = rpm === null && speed !== null && Number.isFinite(rated) && rated > 0 ? speed * rated : null
    const shaftRpm = rpm ?? estimatedRpm
    const iconRatedRpm = Number.isFinite(rated) && rated > 0 ? rated : 13000
    const iconDuty = shaftRpm !== null ? Math.min(shaftRpm / iconRatedRpm, 1) : speed ?? 0
    const output = speed === null ? 'Unknown' : speed === 0 ? 'Off' : `${Math.max(1, Math.round(speed * 100))}%`
    const pwm = speed === null ? '' : `${Math.round(speed * 100)}% ${fromHeaters ? '(hotend control)' : 'PWM'}`
    let detail = pwm ? `${pwm} · RPM unavailable` : 'Unavailable'
    let display = output
    if (shaftRpm !== null) {
      const reading = `${Math.round(shaftRpm).toLocaleString()} RPM`
      display = rpm !== null ? reading : `${reading} est.`
      detail = `${reading} ${rpm !== null ? 'measured' : 'estimated'}${pwm ? ' · ' + pwm : ''}`
    }
    return { ...fan, speed, rpm, estimatedRpm, running: shaftRpm !== null ? shaftRpm > 0 : speed !== null && speed > 0,
      output, display, detail, period: `${1 / (0.5 + iconDuty)}s` }
  })
}

export function hoveredThermalPart(raycaster, model, anchors) {
  const hit = raycaster.intersectObject(model, true).find(({ object }) =>
    !object.material?.transparent || object.material.opacity >= 0.3)
  if (!hit) return null
  let closest = null, distance = Infinity
  for (const anchor of anchors) {
    let node = hit.object
    while (node && node !== anchor.object) node = node.parent
    if (!node) continue
    const point = anchor.object.localToWorld(anchor.local.clone())
    const horizontal = Math.hypot(hit.point.x - point.x, hit.point.z - point.z)
    if (hit.point.y >= point.y - 4 && hit.point.y <= point.y + 135
        && horizontal < 40 && horizontal < distance) {
      closest = anchor.id
      distance = horizontal
    }
  }
  return closest
}

export function layoutThermalCallouts(anchors, camera, width, height) {
  if (width < 240 || height < 240) return []
  const cardWidth = Math.min(164, (width - 36) / 2), cardHeight = 130
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  const cards = []
  for (const { id, point } of anchors) {
    const projected = point.clone().project(camera)
    if (![projected.x, projected.y, projected.z].every(Number.isFinite)
        || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) continue
    const anchorX = (projected.x + 1) * width / 2
    const anchorY = (1 - projected.y) * height / 2
    const x = clamp(anchorX + (id === 'left' ? -cardWidth - 26 : 26), 12, width - cardWidth - 12)
    const desiredY = anchorY - 106
    const candidates = [desiredY, ...cards.flatMap((card) => [card.y + cardHeight + 10, card.y - cardHeight - 10])]
      .map((y) => clamp(y, 88, height - cardHeight - 36))
    const overlaps = (y) => cards.some((card) =>
      x < card.x + cardWidth + 8 && x + cardWidth + 8 > card.x
      && y < card.y + cardHeight + 8 && y + cardHeight + 8 > card.y)
    const y = candidates.filter((candidate) => !overlaps(candidate))
      .sort((a, b) => Math.abs(a - desiredY) - Math.abs(b - desiredY))[0]
    if (y === undefined) continue
    cards.push({ id, x, y, width: cardWidth, anchorX, anchorY,
      endX: clamp(anchorX, x + 8, x + cardWidth - 8), endY: clamp(anchorY, y, y + cardHeight) })
  }
  return cards
}
