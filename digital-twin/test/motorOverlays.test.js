import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Vector3 } from 'three'
import { cadMotorAnchors, createMotorIndicators, motorReadings } from '../src/lib/motorOverlays.js'

test('motor status distinguishes disabled, unhomed, homed, and unavailable without guessing', () => {
  const motors = { x: { enabled: true, homed: true }, y: { enabled: true, homed: false },
    z: { enabled: false, homed: true } }
  assert.deepEqual(motorReadings(motors, true).map(m => m.state), ['homed', 'unhomed', 'disabled'])
  assert.ok(motorReadings(motors, false).every(m => m.state === 'unknown'))
  assert.ok(motorReadings({ x: { homed: true }, y: { enabled: true } }, true)
    .every(m => m.state === 'unknown'))
})

test('all five motor symbols stay on their casing faces through CAD scaling and gantry movement', () => {
  const model = new Group(), frame = new Group(), gantry = new Group()
  frame.name = 'Frame'
  gantry.name = 'Gantry'
  model.add(frame, gantry)
  model.scale.setScalar(1000)
  model.rotation.y = Math.PI / 2
  const anchors = cadMotorAnchors(model)
  const indicators = createMotorIndicators(anchors)
  const readings = motorReadings({}, false)
  indicators.update(readings)
  assert.equal(anchors.length, 5)
  const positions = indicators.group.children.map(mount => mount.position.clone())
  gantry.position.x = 0.1
  indicators.update(readings)
  const moved = indicators.group.children.map(mount => mount.position.clone())
  assert.ok(Math.abs(moved[0].distanceTo(positions[0]) - 100) < 1e-8)
  assert.ok(moved.slice(1).every((p, i) => p.distanceTo(positions[i + 1]) < 1e-8))
  for (const [i, mount] of indicators.group.children.entries()) {
    const anchor = anchors[i]
    assert.ok(mount.position.distanceTo(anchor.object.localToWorld(anchor.local.clone())) < 1e-8)
    const facing = new Vector3(0, 0, 1).applyQuaternion(mount.quaternion)
    assert.ok(facing.distanceTo(anchor.normal.clone().transformDirection(anchor.object.matrixWorld)) < 1e-8)
    assert.deepEqual(mount.scale.toArray(), [1, 1, 1])
  }
})

test('motor symbols switch state without labels, stay inside the casing, and respect depth occlusion', () => {
  const indicators = createMotorIndicators([{ id: 'x', axis: 'x', object: new Group(),
    local: new Vector3(), normal: new Vector3(-1, 0, 0) }])
  const mount = indicators.group.children[0]
  for (const [motor, expected] of [
    [{ enabled: true, homed: true }, 'homed'],
    [{ enabled: true, homed: false }, 'unhomed'],
    [{ enabled: false, homed: true }, 'disabled'],
    [{}, 'unknown'],
  ]) {
    indicators.update(motorReadings({ x: motor }, true))
    assert.equal(mount.userData.state, expected)
    assert.equal(mount.children.filter(node => node.visible).length, 1)
  }
  mount.traverse(node => {
    if (!node.isMesh) return
    node.geometry.computeBoundingBox()
    const bounds = node.geometry.boundingBox
    assert.ok(Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x),
      Math.abs(bounds.min.y), Math.abs(bounds.max.y)) < 12)
    assert.ok(bounds.min.z >= -0.66 && bounds.max.z <= 0.66)
    assert.equal(node.material.depthTest, true)
    const hits = []
    node.raycast(null, hits)
    assert.deepEqual(hits, [])
  })

})

test('native CAD motor positions override only specified casings and reject invalid registration', () => {
  const model = new Group()
  for (const name of ['Frame', 'Gantry']) {
    const group = new Group()
    group.name = name
    model.add(group)
  }
  const original = cadMotorAnchors(model)
  model.userData.motorPositions = { x: [-85, 550, -800], 'y-left': [309, 388, -760] }
  const anchors = cadMotorAnchors(model)
  assert.ok(anchors[0].local.distanceTo(new Vector3(-0.085, 0.55, -0.8)) < 1e-10)
  assert.equal(anchors[0].object.name, 'Gantry')
  assert.ok(anchors[1].local.distanceTo(new Vector3(0.309, 0.388, -0.76)) < 1e-10)
  assert.ok(anchors.slice(2).every((anchor, i) => anchor.local.equals(original[i + 2].local)))
  for (const invalid of [null, [], { unexpected: [0, 0, 0] }, { x: [1, 2] }, { x: [1, NaN, 3] }]) {
    model.userData.motorPositions = invalid
    assert.throws(() => cadMotorAnchors(model), /Invalid CAD motor casing positions/)
  }
})
