import assert from 'node:assert/strict'
import test from 'node:test'
import { cableLinkPose, mapGigabot4Position } from '../src/lib/gigabot4.js'

const volume = { x: 590, y: 600, z: 600 }
const nozzleHeight = 825

test('front-left and rear-right map to opposite bed corners', () => {
  const frontLeft = mapGigabot4Position({ x: 0, y: 0, z: 0 }, volume, nozzleHeight)
  const rearRight = mapGigabot4Position({ x: 590, y: 600, z: 0 }, volume, nozzleHeight)
  assert.deepEqual(frontLeft, { x: -295, z: 300, bedY: 825 })
  assert.deepEqual(rearRight, { x: 295, z: -300, bedY: 825 })
})

test('positive Z opens the nozzle gap without moving the carriage or gantry in X/Y', () => {
  const low = mapGigabot4Position({ x: 295, y: 300, z: 0 }, volume, nozzleHeight)
  const high = mapGigabot4Position({ x: 295, y: 300, z: 600 }, volume, nozzleHeight)
  assert.deepEqual([low.x, low.z, high.x, high.z], [0, 0, 0, 0])
  assert.equal(low.bedY, nozzleHeight)
  assert.equal(low.bedY - high.bedY, volume.z)
})

test('a fixed-length cable carrier reaches both anchors throughout carriage travel', () => {
  const fixedX = -350
  const straightLength = 688
  const radius = 38
  const chainLength = straightLength + Math.PI * radius
  for (const movingX of [-270, 27, 322]) {
    assert.deepEqual(cableLinkPose(0, fixedX, movingX, straightLength, radius),
      { x: fixedX, y: 0, angle: 0 })
    const end = cableLinkPose(chainLength, fixedX, movingX, straightLength, radius)
    assert.ok(Math.abs(end.x - movingX) < 1e-8)
    assert.equal(end.y, 2 * radius)
    assert.equal(end.angle, Math.PI)

    const poses = Array.from({ length: 101 }, (_, i) =>
      cableLinkPose(chainLength * i / 100, fixedX, movingX, straightLength, radius))
    for (let i = 1; i < poses.length; i++) {
      const gap = Math.hypot(poses[i].x - poses[i - 1].x, poses[i].y - poses[i - 1].y)
      assert.ok(gap <= chainLength / 100 + 1e-8, 'links should not jump at the bend')
    }
  }
})
