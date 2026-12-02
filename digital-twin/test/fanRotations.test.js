import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Vector3 } from 'three'
import { cadFanAnchors, createFanRotations } from '../src/lib/fanRotations.js'
import { fanReadings } from '../src/lib/thermalOverlays.js'

test('blue fan arrows rotate only for running outputs and disappear for off or unknown output', () => {
  const animation = createFanRotations(cadFanAnchors(new Group()))
  const readings = fanReadings({ part_cooling: { speed: 0.65 }, hotend_cooling: { speed: 0 } }, true)
  animation.update(readings, 0)
  const visible = animation.group.children.filter((mount) => mount.visible)
  assert.equal(visible.length, 2)
  assert.ok(visible.every((mount) => mount.name.includes('part_cooling')))
  animation.update(readings, 0.1)
  assert.ok(visible.every((mount) => mount.children[0].rotation.z > 0))
  for (const mount of visible) {
    for (const arrow of mount.children[0].children) {
      const points = arrow.geometry.attributes.position
      for (let i = 0; i < points.count; i++) {
        assert.ok(Math.hypot(points.getX(i), points.getY(i)) <= 10)
        assert.equal(points.getZ(i), 0)
      }
    }
  }
  animation.update(fanReadings({}, false), 0.2)
  assert.equal(animation.group.visible, false)
  assert.ok(animation.group.children.every((mount) => !mount.visible))
  animation.update(fanReadings({ part_cooling: { speed: 0 }, hotend_cooling: { speed: 0 } }, true), 0.3)
  assert.equal(animation.group.visible, false)
})

test('fan markers remain centered in their measured face planes as the scaled CAD moves', () => {
  const carriage = new Group()
  carriage.scale.setScalar(1000)
  carriage.rotation.y = Math.PI / 2
  carriage.position.set(200, 700, 100)
  const anchors = cadFanAnchors(carriage)
  const animation = createFanRotations(anchors)
  const readings = fanReadings({ hotend_cooling: { speed: 1 }, part_cooling: { speed: 1 } }, true)
  animation.update(readings, 0)
  const before = animation.group.children.map((mount) => mount.position.clone())
  carriage.position.x += 50
  animation.update(readings, 0.1)
  animation.group.children.forEach((mount, i) => {
    const expectedCenter = carriage.localToWorld(anchors[i].local.clone())
    const expectedNormal = anchors[i].normal.clone().transformDirection(carriage.matrixWorld)
    const normal = new Vector3(0, 0, 1).applyQuaternion(mount.quaternion)
    assert.ok(mount.position.distanceTo(expectedCenter) < 1e-8)
    assert.ok(normal.distanceTo(expectedNormal) < 1e-8)
    assert.ok(Math.abs(mount.position.x - before[i].x - 50) < 1e-8)
    assert.equal(mount.children[0].scale.x, 1)
  })
})
