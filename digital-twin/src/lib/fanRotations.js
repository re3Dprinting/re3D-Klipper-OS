import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three'

const turn = Math.PI * 2
// A fan without tachometer or nominal RPM uses a readable visual rate.
const illustrativeTurnsPerSecond = 2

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
const impellerRanges = [[248, 296], [512, 556], [1744, 2196]]

function splitRotors(carriage) {
  const hardware = carriage?.children.find(node =>
    (node.userData.name ?? node.name).replaceAll(' ', '').toLowerCase() === 'darkhardware')
  const geometry = hardware?.geometry
  const position = geometry?.getAttribute('position'), normal = geometry?.getAttribute('normal')
  const index = geometry?.index
  if (index?.count !== 56172 || position?.count !== 19866 || normal?.count !== position.count) return []
  const removed = new Uint8Array(index.count)
  const point = new Vector3()
  const rotors = []
  for (const anchor of cadFanAnchors(carriage)) {
    const vertices = [], normals = []
    for (const [start, end] of impellerRanges) {
      for (let i = (anchor.firstTriangle + start) * 3; i < (anchor.firstTriangle + end) * 3; i++) {
        const v = index.getX(i)
        point.fromBufferAttribute(position, v).sub(anchor.local)
        const depth = point.dot(anchor.normal)
        // Do not cut an unrelated re-export that happens to share the counts.
        if (depth > -0.001 || depth < -0.010 || point.lengthSq() - depth * depth > 0.014 ** 2) {
          for (const rotor of rotors) rotor.mount.geometry.dispose()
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
  geometry.setIndex([...index.array.filter((_, i) => !removed[i])])
  for (const { mount } of rotors) hardware.add(mount)
  return rotors
}

export function createCadFans(carriage) {
  const rotors = splitRotors(carriage)
  let previousTime = null
  function stop() { previousTime = null }
  function update(readings, seconds) {
    const elapsed = previousTime === null ? 0 : Math.max(0, seconds - previousTime)
    previousTime = seconds
    for (const rotor of rotors) {
      const reading = readings.find(({ id }) => id === rotor.fan)
      if (!reading?.running) continue
      const rpm = reading.rpm ?? reading.estimatedRpm
      const turnsPerSecond = Number.isFinite(rpm) ? rpm / 60 : reading.speed * illustrativeTurnsPerSecond
      rotor.angle = (rotor.angle + turn * turnsPerSecond * elapsed) % turn
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
    }
  }
  function setPlayback(dutySeconds, ratedRpm) {
    stop()
    const turnsPerSecond = Number.isFinite(ratedRpm) && ratedRpm > 0 ? ratedRpm / 60 : illustrativeTurnsPerSecond
    for (const rotor of rotors) {
      rotor.angle = rotor.fan === 'part_cooling' ? (turn * turnsPerSecond * dutySeconds) % turn : 0
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
    }
  }
  return { rotors, update, setPlayback, stop }
}
