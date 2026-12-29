import { CircleGeometry, CurvePath, Group, LineCurve3, Mesh, MeshBasicMaterial, TubeGeometry, Vector3 } from 'three'

export function cadMotorAnchors(model) {
  // Measured flat -X casing faces, with 1 mm surface clearance.
  const motors = model.userData.model === 'Terabot' ? [
    { id: 'x', axis: 'x', group: 'Gantry', position: [88.9130, 808.6495, -47.9807] },
    { id: 'y-left', axis: 'y', group: 'Frame', position: [152.8130, 635.1475, -17.1342] },
    { id: 'y-right', axis: 'y', group: 'Frame', position: [152.8130, 635.1475, 1003.7157] },
    { id: 'z-left', axis: 'z', group: 'Frame', position: [-350.4800, -569.9441, -96.5267] },
    { id: 'z-right', axis: 'z', group: 'Frame', position: [-350.4800, -569.9441, 1083.1083] },
  ] : model.userData.model === 'GB4 XLT' ? [
    { id: 'x', axis: 'x', group: 'Gantry', position: [478.8729, 851.9514, -923.6414] },
    { id: 'y-left', axis: 'y', group: 'Frame', position: [747.9579, 811.2313, -913.1314] },
    { id: 'y-right', axis: 'y', group: 'Frame', position: [747.9588, 811.2313, -213.8414] },
    { id: 'z-left', axis: 'z', group: 'Frame', position: [322.8334, -258.9687, -963.0414] },
    { id: 'z-right', axis: 'z', group: 'Frame', position: [322.9296, -258.9687, -163.8414] },
  ] : [
    { id: 'x', axis: 'x', group: 'Gantry', position: [-99.8748, 432.2091, -775.6624] },
    { id: 'y-left', axis: 'y', group: 'Frame', position: [309.4402, 391.4891, -765.1524] },
    { id: 'y-right', axis: 'y', group: 'Frame', position: [309.4402, 391.4890, -65.8622] },
    { id: 'z-left', axis: 'z', group: 'Frame', position: [-39.0213, -373.1109, -815.1524] },
    { id: 'z-right', axis: 'z', group: 'Frame', position: [-38.6318, -373.1109, -15.9524] },
  ]
  const positions = model.userData.motorPositions
  if (positions !== undefined && (!positions || typeof positions !== 'object' || Array.isArray(positions) ||
      Object.entries(positions).some(([id, point]) => !motors.some(motor => motor.id === id) ||
        !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)))) {
    throw new Error('Invalid CAD motor casing positions.')
  }
  return motors.flatMap(({ group, position, ...motor }) => {
    const object = model.children.find(node => node.name === group)
    return object ? [{ ...motor, object, local: new Vector3(...(positions?.[motor.id] ?? position)).multiplyScalar(0.001),
      normal: new Vector3(-1, 0, 0) }] : []
  })
}

export function motorReadings(motors, available) {
  return ['x', 'y', 'z'].map(axis => {
    const motor = motors?.[axis]
    const state = !available ? 'unknown' : motor?.enabled === false ? 'disabled'
      : motor?.enabled !== true ? 'unknown' : motor.homed === true ? 'homed'
        : motor.homed === false ? 'unhomed' : 'unknown'
    const label = { homed: 'Homed', unhomed: 'Enabled, not homed', disabled: 'Disabled',
      unknown: available ? 'Unknown or mixed driver state' : 'Telemetry unavailable' }[state]
    return { axis, state, label }
  })
}

export function createMotorIndicators(anchors) {
  const group = new Group()
  group.name = 'Motor housing status symbols'
  const powerArc = Array.from({ length: 33 }, (_, i) => {
    const angle = (40 + 280 * i / 32) * Math.PI / 180
    return [8 * Math.sin(angle), 8 * Math.cos(angle)]
  })
  const paths = {
    homed: [[[-9, 0], [0, 8], [9, 0]], [[-6, 0], [-6, -8], [6, -8], [6, 0]],
      [[-3, -3], [-1, -5], [3, -1]]],
    unhomed: [powerArc, [[0, 10], [0, 0]]],
    disabled: [powerArc, [[0, 10], [0, 0]], [[-9, 10], [9, -10]]],
    unknown: [[[-4, 5], [-4, 7], [0, 9], [4, 7], [4, 4], [0, 0], [0, -3]]],
  }
  const colors = { homed: '#22c55e', unhomed: '#ffd400', disabled: '#bcbec0', unknown: '#999da6' }
  const symbols = Object.fromEntries(Object.entries(paths).map(([state, strokes]) => {
    const geometry = strokes.map(points => {
      const curve = new CurvePath()
      for (let i = 1; i < points.length; i++) {
        curve.add(new LineCurve3(new Vector3(...points[i - 1], 0), new Vector3(...points[i], 0)))
      }
      return new TubeGeometry(curve, points.length * 3, 0.65, 6, false)
    })
    if (state === 'unknown') geometry.push(new CircleGeometry(1, 12).translate(0, -8, 0))
    return [state, { geometry, material: new MeshBasicMaterial({ color: colors[state], depthWrite: false }) }]
  }))
  const mounts = anchors.map(anchor => {
    const mount = new Group()
    mount.name = `${anchor.id} motor status`
    mount.userData = { id: anchor.id, axis: anchor.axis }
    const variants = Object.fromEntries(Object.entries(symbols).map(([state, symbol]) => {
      const variant = new Group()
      for (const geometry of symbol.geometry) {
        const mesh = new Mesh(geometry, symbol.material)
        mesh.raycast = () => {}
        variant.add(mesh)
      }
      mount.add(variant)
      return [state, variant]
    }))
    group.add(mount)
    return { anchor, mount, variants }
  })
  function update(readings) {
    for (const { anchor, mount, variants } of mounts) {
      const reading = readings.find(item => item.axis === anchor.axis)
      const state = reading?.state ?? 'unknown'
      for (const [name, variant] of Object.entries(variants)) variant.visible = name === state
      mount.userData.state = state
      mount.userData.label = reading?.label ?? 'Telemetry unavailable'
      mount.position.copy(anchor.object.localToWorld(anchor.local.clone()))
      mount.quaternion.setFromUnitVectors(new Vector3(0, 0, 1),
        anchor.normal.clone().transformDirection(anchor.object.matrixWorld))
    }
  }
  update([])
  return { group, update }
}
