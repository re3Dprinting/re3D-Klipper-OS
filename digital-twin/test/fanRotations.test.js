import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Group, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCadFans } from '../src/lib/fanRotations.js'
import { fanReadings } from '../src/lib/thermalOverlays.js'

async function fanAssembly() {
  const file = await readFile(new URL('../public/cad/gigabot-4-regular.glb', import.meta.url))
  const model = await new GLTFLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
  const carriage = model.scene.getObjectByName('Carriage')
  const housing = carriage.children.find(node => node.userData.name === 'Dark hardware')
  const indices = housing.geometry.index.array
  const fans = createCadFans(carriage)
  return { carriage, housing, indices, fans }
}

test('the four original GB4 impellers rotate on their shafts with the guards and screw bosses fixed', async () => {
  const { carriage, housing, indices, fans } = await fanAssembly()
  const removed = new Set(), actual = new Vector3(), expected = new Vector3()
  assert.equal(fans.rotors.length, 4)
  for (const { mount, firstTriangle } of fans.rotors) {
    const attribute = mount.geometry.getAttribute('position')
    assert.equal(attribute.count, 544 * 3)
    assert.equal(mount.material, housing.material)
    let j = 0
    for (const [start, end] of [[248, 296], [512, 556], [1744, 2196]]) {
      for (let k = (firstTriangle + start) * 3; k < (firstTriangle + end) * 3; k++) {
        removed.add(k)
        actual.fromBufferAttribute(attribute, j++).add(mount.position)
        expected.fromBufferAttribute(housing.geometry.getAttribute('position'), indices[k])
        assert.ok(actual.distanceTo(expected) < 1e-8)
      }
    }
  }
  assert.deepEqual(housing.geometry.index.array, indices.filter((_, i) => !removed.has(i)))
  carriage.rotation.y = Math.PI / 2
  carriage.scale.setScalar(1000)
  const centers = fans.rotors.map(({ mount }) => mount.getWorldPosition(new Vector3()))
  const live = fanReadings({ hotend_cooling: { rpm: 120, speed: 0 }, part_cooling: { rpm: 0, speed: 1 } }, true)
  fans.update(live, 100)
  fans.update(live, 100.125)
  fans.rotors.forEach(({ fan, local, normal, mount, angle }, i) => {
    assert.equal(angle, fan === 'hotend_cooling' ? Math.PI / 2 : 0)
    assert.ok(mount.getWorldPosition(new Vector3()).distanceTo(centers[i]) < 1e-8)
    const axial = normal.clone().multiplyScalar(0.002)
    assert.ok(mount.localToWorld(axial.clone()).distanceTo(carriage.localToWorld(local.clone().add(axial))) < 1e-5)
  })
  // Losing telemetry or hiding the tab does not accumulate invisible turns.
  fans.stop()
  fans.update(live, 1000)
  assert.equal(fans.rotors[0].angle, Math.PI / 2)
  // A file seek sets only the parts output. Returning to the same time is exact.
  fans.setPlayback(0.125)
  fans.rotors.forEach(({ fan, angle }) => assert.equal(angle, fan === 'part_cooling' ? Math.PI / 2 : 0))
  fans.setPlayback(0)
  assert.ok(fans.rotors.every(rotor => rotor.angle === 0))
})

test('fan RPM overrides PWM including measured stall and coast; absent tach remains explicit', () => {
  const [coasting, stalled] = fanReadings({
    hotend_cooling: { rpm: 120, speed: 0, rated_rpm: 13000 }, part_cooling: { rpm: 0, speed: 1, rated_rpm: 13000 },
  }, true)
  assert.equal(coasting.running, true)
  assert.match(coasting.detail, /120 RPM measured/)
  assert.equal(stalled.running, false)
  assert.equal(stalled.estimatedRpm, null)
  assert.match(stalled.detail, /0 RPM measured/)
  const [fallback] = fanReadings({ hotend_cooling: { speed: 0.25 } }, true)
  assert.equal(fallback.rpm, null)
  assert.match(fallback.detail, /25% PWM · RPM unavailable/)
  assert.equal(createCadFans(new Group()).rotors.length, 0)
  assert.equal(fanReadings({ hotend_cooling: { rpm: 120 } }, false)[0].running, false)
})

test('rated fans use PWM times nominal RPM on the original rotors and during file seeks', async () => {
  const { fans } = await fanAssembly()
  const readings = fanReadings({
    hotend_cooling: { speed: 1, rated_rpm: 13000 }, part_cooling: { speed: 0.5, rated_rpm: 13000 },
  }, true)
  const [hotend, parts] = readings
  assert.equal(hotend.estimatedRpm, 13000)
  assert.equal(parts.estimatedRpm, 6500)
  assert.equal(parts.rpm, null)
  assert.match(parts.detail, /RPM estimated · 50% PWM/)
  assert.match(parts.display, /RPM est\./)
  assert.equal(parseFloat(parts.period), 60 / 6500)
  const turn = 2 * Math.PI, elapsed = 1 / 120
  fans.update(readings, 0)
  fans.update(readings, elapsed)
  for (const { fan, angle } of fans.rotors) {
    const expectedRpm = fan === 'hotend_cooling' ? 13000 : 6500
    assert.ok(Math.abs(angle - (elapsed * expectedRpm / 60 * turn) % turn) < 1e-12)
  }
  fans.setPlayback(0.5 * elapsed, 13000)
  assert.ok(Math.abs(fans.rotors[2].angle - (elapsed * 6500 / 60 * turn) % turn) < 1e-12)
  const channel = values => fanReadings({ hotend_cooling: values }, true)[0]
  assert.equal(channel({ speed: 0, rated_rpm: 13000 }).estimatedRpm, 0)
  assert.equal(channel({ rated_rpm: 13000 }).estimatedRpm, null)
  for (const rated_rpm of [null, 0, -1, Infinity, '13000']) {
    assert.equal(channel({ speed: 0.5, rated_rpm }).estimatedRpm, null)
  }
  assert.equal(fanReadings({ hotend_cooling: { speed: 1, rated_rpm: 13000 } }, false)[0].estimatedRpm, null)
})
