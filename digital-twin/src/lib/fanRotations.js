import { Box3, BufferGeometry, Float32BufferAttribute, Mesh, RingGeometry, Vector3 } from 'three'

const turn = Math.PI * 2
// Output-only telemetry drives an illustrative fast fan, not an RPM estimate.
const illustrativeTurnsPerSecond = 24

function shaftTurnsPerSecond(reading) {
  if (!reading?.running) return 0
  const rpm = reading.rpm ?? reading.estimatedRpm
  return Number.isFinite(rpm) ? rpm / 60 : illustrativeTurnsPerSecond * (reading.speed ?? 0)
}

export function cadFanAnchors(carriage) {
  // The four [10138] assemblies in the shipped STEP-derived carriage. The
  // points are in mm at the front shaft face. Normals point out of that face.
  return [
    { id: 'left', fan: 'hotend_cooling', firstTriangle: 7388, position: [-166.8395, 373.4291, -472.258], axis: [-1, 0, 0] },
    { id: 'right', fan: 'hotend_cooling', firstTriangle: 14180, position: [-166.8395, 373.4291, -416.9568], axis: [-1, 0, 0] },
    { id: 'left', fan: 'part_cooling', firstTriangle: 9660, position: [-140.4095, 376.2839, -510.045], axis: [0, 0.5, -Math.sqrt(3) / 2] },
    { id: 'right', fan: 'part_cooling', firstTriangle: 16452, position: [-140.3395, 376.2839, -379.1697], axis: [0, 0.5, Math.sqrt(3) / 2] },
  ].map(({ position, axis, ...fan }) => ({
    ...fan, object: carriage, local: new Vector3(...position).multiplyScalar(0.001), normal: new Vector3(...axis),
  }))
}

// Each identically triangulated fan is fused into the dark hardware. These
// local triangle intervals are the hub sides/caps and the original impeller
// blades. The guard, struts, bearings, screw bosses and housing stay fixed.
const hubRanges = [[248, 296], [512, 556]]
const impellerRanges = [...hubRanges, [1744, 2196]]
const hubVertexCount = hubRanges.reduce((total, [start, end]) => total + (end - start) * 3, 0)

function mountedFanAnchors(carriage) {
  const mounts = [
    ['LeftHotendFan', 'left', 'hotend_cooling', [0, 0, -1]],
    ['RightHotendFan', 'right', 'hotend_cooling', [0, 0, 1]],
    ['LeftPartFan', 'left', 'part_cooling', [-0.7725, 0.635, 0]],
    ['RightPartFan', 'right', 'part_cooling', [-0.7725, 0.635, 0]],
  ].map(([name, id, fan, axis]) => ({
    id, fan, axis, group: carriage?.getObjectByName(name),
  }))
  if (!mounts.some(({ group }) => group)) return null
  const anchors = []
  for (const { id, fan, axis, group } of mounts) {
    const hardware = group?.children.find(node => node.userData.name === 'Dark hardware')
    const geometry = hardware?.geometry
    const position = geometry?.getAttribute('position'), normals = geometry?.getAttribute('normal')
    if (geometry?.index?.count !== 6720 || position?.count !== 2330 || normals?.count !== position.count) {
      console.warn('Skipping mounted CAD fan animation: unsupported donor fan geometry.')
      return []
    }
    // The isolated donor has a different face order from the fused GB4 fans.
    // Its annular hub cap provides the exact shaft direction after mounting.
    const normal = new Vector3().fromBufferAttribute(normals, geometry.index.getX(1744 * 3)).normalize()
    if (normal.dot(new Vector3(...axis)) < 0) normal.negate()
    const local = new Box3().setFromBufferAttribute(position).getCenter(new Vector3())
      .addScaledVector(normal, 0.005)
    anchors.push({
      id, fan, object: hardware, hardware, local, normal, firstTriangle: 0,
      ranges: [[468, 568], [1744, 1824], [1824, 2204]], hubVertexCount: 180 * 3,
    })
  }
  return anchors
}

// Average the original CAD blade silhouette around the shaft once at load.
// Each radial band stores the fraction of a turn covered by a physical blade.
function sweptBladeGeometry(rotor) {
  const vertices = rotor.mount.geometry.getAttribute('position')
  const sideways = new Vector3(0, 1, 0).cross(rotor.normal).normalize()
  const upwards = rotor.normal.clone().cross(sideways)
  const point = new Vector3(), projected = []
  let hubRadius = 0, tipRadius = 0
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices, i)
    const x = point.dot(sideways), y = point.dot(upwards)
    const radius = Math.hypot(x, y)
    if (i < rotor.hubVertexCount) hubRadius = Math.max(hubRadius, radius)
    else {
      tipRadius = Math.max(tipRadius, radius)
      projected.push([x, y, point.dot(rotor.normal)])
    }
  }
  const sectors = 64, radialBands = 8, samples = 120
  const geometry = new RingGeometry(hubRadius, tipRadius, sectors, radialBands)
  const positions = geometry.getAttribute('position'), colors = []
  for (let band = 0; band <= radialBands; band++) {
    // Sample inside the faceted rim, whose exact tip only touches at vertices.
    const fraction = Math.max(0.02, Math.min(0.98, band / radialBands))
    const radius = hubRadius + (tipRadius - hubRadius) * fraction
    let covered = 0, depthSum = 0
    for (let sample = 0; sample < samples; sample++) {
      const angle = turn * (sample + 0.5) / samples
      const x = radius * Math.cos(angle), y = radius * Math.sin(angle)
      let front = -Infinity, back = Infinity
      for (let i = 0; i < projected.length; i += 3) {
        const a = projected[i], b = projected[i + 1], c = projected[i + 2]
        const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1]
        const area = bx * cy - by * cx
        if (Math.abs(area) < 1e-14) continue
        const dx = x - a[0], dy = y - a[1]
        const u = (dx * cy - dy * cx) / area, v = (bx * dy - by * dx) / area
        if (u < 0 || v < 0 || u + v > 1) continue
        const depth = a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * v
        front = Math.max(front, depth)
        back = Math.min(back, depth)
      }
      if (Number.isFinite(front)) {
        covered++
        depthSum += (front + back) / 2
      }
    }
    for (let sector = 0; sector <= sectors; sector++) {
      positions.setZ(band * (sectors + 1) + sector, covered ? depthSum / covered : 0)
      colors.push(1, 1, 1, covered / samples)
    }
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 4))
  geometry.computeVertexNormals()
  return geometry
}

function attachExposure(rotors) {
  const swept = sweptBladeGeometry(rotors[0])
  for (const rotor of rotors) {
    const { mount, hardware } = rotor
    const material = hardware.material.clone()
    material.transparent = true
    material.depthWrite = false
    material.forceSinglePass = true
    const blades = new BufferGeometry()
    blades.setAttribute('position', mount.geometry.getAttribute('position'))
    blades.setAttribute('normal', mount.geometry.getAttribute('normal'))
    blades.setDrawRange(rotor.hubVertexCount, blades.getAttribute('position').count - rotor.hubVertexCount)
    rotor.fadingBlades = new Mesh(blades, material)
    rotor.fadingBlades.visible = false
    rotor.fadingBlades.raycast = () => {}
    mount.add(rotor.fadingBlades)

    const exposureMaterial = material.clone()
    exposureMaterial.vertexColors = true
    rotor.exposure = new Mesh(swept, exposureMaterial)
    rotor.exposure.name = `${rotor.id} ${rotor.fan} blade exposure`
    rotor.exposure.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), rotor.normal)
    rotor.exposure.position.copy(mount.position)
    rotor.exposure.visible = false
    rotor.exposure.raycast = () => {}
    hardware.add(rotor.exposure)
    rotor.blur = 0
  }
}

function setExposure(rotor, turnsPerSecond) {
  // Blend to the rotational mean before the five repeated blades alias at
  // 60 Hz. Keep the solid hub and the physical shaft phase throughout.
  const bladeSpacings = Math.abs(turnsPerSecond) * 5 / 60
  const fraction = Math.max(0, Math.min(1, (bladeSpacings - 0.25) / 0.75))
  const blur = fraction * fraction * (3 - 2 * fraction)
  if (blur === rotor.blur) return
  rotor.blur = blur
  rotor.mount.geometry.setDrawRange(0, blur > 0 ? rotor.hubVertexCount : Infinity)
  rotor.fadingBlades.visible = blur > 0 && blur < 1
  rotor.fadingBlades.material.opacity = 1 - blur
  rotor.exposure.visible = blur > 0
  rotor.exposure.material.opacity = blur
}

function splitRotors(carriage) {
  let anchors = mountedFanAnchors(carriage)
  if (anchors === null) {
    const hardware = carriage?.children.find(node =>
      (node.userData.name ?? node.name).replaceAll(' ', '').toLowerCase() === 'darkhardware')
    const geometry = hardware?.geometry
    const position = geometry?.getAttribute('position'), normal = geometry?.getAttribute('normal')
    if (geometry?.index?.count !== 56172 || position?.count !== 19866 || normal?.count !== position.count) return []
    anchors = cadFanAnchors(carriage).map(anchor => ({
      ...anchor, hardware, ranges: impellerRanges, hubVertexCount,
    }))
  }
  if (!anchors.length) return []
  const removedByHardware = new Map()
  const point = new Vector3()
  const rotors = []
  for (const anchor of anchors) {
    const { hardware } = anchor
    const geometry = hardware.geometry
    const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
    const index = geometry.index
    if (!removedByHardware.has(hardware)) removedByHardware.set(hardware, new Uint8Array(index.count))
    const removed = removedByHardware.get(hardware)
    const vertices = [], normals = []
    for (const [start, end] of anchor.ranges) {
      for (let i = (anchor.firstTriangle + start) * 3; i < (anchor.firstTriangle + end) * 3; i++) {
        const v = index.getX(i)
        point.fromBufferAttribute(position, v).sub(anchor.local)
        const depth = point.dot(anchor.normal)
        // Do not cut an unrelated re-export that happens to share the counts.
        if (depth > -0.001 || depth < -0.010 || point.lengthSq() - depth * depth > 0.014 ** 2) {
          for (const rotor of rotors) rotor.mount.geometry.dispose()
          console.warn('Skipping CAD fan animation: rotor geometry does not match its shaft bounds.')
          return []
        }
        vertices.push(point.x, point.y, point.z)
        normals.push(normal.getX(v), normal.getY(v), normal.getZ(v))
        removed[i] = 1
      }
    }
    const rotorGeometry = new BufferGeometry()
    rotorGeometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
    rotorGeometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
    const mount = new Mesh(rotorGeometry, hardware.material)
    mount.position.copy(anchor.local)
    mount.name = `${anchor.id} ${anchor.fan} impeller`
    rotors.push({ ...anchor, mount, angle: 0 })
  }
  for (const [hardware, removed] of removedByHardware) {
    const geometry = hardware.geometry
    geometry.setIndex([...geometry.index.array.filter((_, i) => !removed[i])])
  }
  for (const { mount, hardware } of rotors) hardware.add(mount)
  attachExposure(rotors)
  return rotors
}

export function createCadFans(carriage) {
  const rotors = splitRotors(carriage)
  let previousTime = null
  function stop() {
    previousTime = null
    for (const rotor of rotors) setExposure(rotor, 0)
  }
  function update(readings, seconds) {
    const elapsed = previousTime === null ? 0 : Math.max(0, seconds - previousTime)
    previousTime = seconds
    for (const rotor of rotors) {
      const reading = readings.find(({ id }) => id === rotor.fan)
      if (!reading?.running) {
        setExposure(rotor, 0)
        continue
      }
      const turnsPerSecond = shaftTurnsPerSecond(reading)
      rotor.angle = (rotor.angle + turn * turnsPerSecond * elapsed) % turn
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
      setExposure(rotor, turnsPerSecond)
    }
  }
  function setPlayback(partDutySeconds, partRatedRpm, hotendDutySeconds = 0, hotendRatedRpm = null,
    partSpeed = 0, hotendSpeed = 0, playbackRate = 1) {
    previousTime = null
    for (const rotor of rotors) {
      const parts = rotor.fan === 'part_cooling'
      const dutySeconds = parts ? partDutySeconds : hotendDutySeconds
      const ratedRpm = parts ? partRatedRpm : hotendRatedRpm
      const turnsPerSecond = Number.isFinite(ratedRpm) && ratedRpm > 0 ? ratedRpm / 60 : illustrativeTurnsPerSecond
      rotor.angle = (turn * turnsPerSecond * dutySeconds) % turn
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
      setExposure(rotor, turnsPerSecond * (parts ? partSpeed : hotendSpeed) * playbackRate)
    }
  }
  return { rotors, update, setPlayback, stop }
}
