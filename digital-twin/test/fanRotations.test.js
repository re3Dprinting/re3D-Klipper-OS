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
  const [coasting, stalled] = fanReadings({ hotend_cooling: { rpm: 120, speed: 0 }, part_cooling: { rpm: 0, speed: 1 } }, true)
  assert.equal(coasting.running, true)
  assert.match(coasting.detail, /120 RPM measured/)
  assert.equal(stalled.running, false)
  const [fallback] = fanReadings({ hotend_cooling: { speed: 0.25 } }, true)
  assert.equal(fallback.rpm, null)
  assert.match(fallback.detail, /25% PWM · RPM unavailable/)
  assert.equal(createCadFans(new Group()).rotors.length, 0)
  assert.equal(fanReadings({ hotend_cooling: { rpm: 120 } }, false)[0].running, false)
})
