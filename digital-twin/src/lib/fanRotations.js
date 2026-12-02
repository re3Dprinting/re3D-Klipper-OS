import { DoubleSide, Group, Mesh, MeshBasicMaterial, Shape, ShapeGeometry, Vector3 } from 'three'

export function cadFanAnchors(carriage) {
  // Measured outer faces of the [10138] 30 mm fans in the GB3 FFF STEP export.
  // Positions include 0.5 mm of face clearance; carriage coordinates are meters.
  return [
    { id: 'left', fan: 'hotend_cooling', position: [-166.8395, 373.4291, -472.258], normal: [-1, 0, 0] },
    { id: 'right', fan: 'hotend_cooling', position: [-166.8395, 373.4291, -416.9568], normal: [-1, 0, 0] },
    { id: 'left', fan: 'part_cooling', position: [-140.4095, 376.2839, -510.045], normal: [0, 0.5, -Math.sqrt(3) / 2] },
    { id: 'right', fan: 'part_cooling', position: [-140.3395, 376.2839, -379.1697], normal: [0, 0.5, Math.sqrt(3) / 2] },
  ].map(({ position, normal, ...fan }) => ({
    ...fan, object: carriage, local: new Vector3(...position).multiplyScalar(0.001), normal: new Vector3(...normal),
  }))
}

export function createFanRotations(anchors) {
  const group = new Group()
  group.name = 'Fan rotation indicators'
  group.visible = false
  const radius = 7, halfWidth = 0.7, headWidth = 2.8, end = 2
  const shape = new Shape()
  shape.absarc(0, 0, radius - halfWidth, 0, end, false)
  shape.lineTo((radius - headWidth) * Math.cos(end), (radius - headWidth) * Math.sin(end))
  shape.lineTo(radius * Math.cos(end + 0.4), radius * Math.sin(end + 0.4))
  shape.lineTo((radius + headWidth) * Math.cos(end), (radius + headWidth) * Math.sin(end))
  shape.lineTo((radius + halfWidth) * Math.cos(end), (radius + halfWidth) * Math.sin(end))
  shape.absarc(0, 0, radius + halfWidth, end, 0, true)
  shape.closePath()
  const geometry = new ShapeGeometry(shape)
  const material = new MeshBasicMaterial({
    color: '#38bdf8', transparent: true, opacity: 0.9, depthWrite: false, side: DoubleSide,
  })
  const forward = new Vector3(0, 0, 1)
  const markers = anchors.map((anchor) => {
    const mount = new Group()
    mount.name = `${anchor.id} ${anchor.fan} rotation`
    mount.visible = false
    const rotor = new Group()
    for (const angle of [0, Math.PI]) {
      const arrow = new Mesh(geometry, material)
      arrow.rotation.z = angle
      arrow.raycast = () => {}
      rotor.add(arrow)
    }
    mount.add(rotor)
    group.add(mount)
    return { anchor, mount, rotor }
  })

  function update(readings, seconds) {
    let active = false
    for (const { anchor, mount, rotor } of markers) {
      const state = readings.find(({ id }) => id === anchor.fan)
      mount.visible = state?.running === true
      if (!mount.visible) continue
      active = true
      mount.position.copy(anchor.object.localToWorld(anchor.local.clone()))
      mount.quaternion.setFromUnitVectors(forward, anchor.normal.clone().transformDirection(anchor.object.matrixWorld))
      rotor.rotation.z = seconds * (1 + state.speed * 5)
    }
    group.visible = active
  }

  return { group, update }
}
