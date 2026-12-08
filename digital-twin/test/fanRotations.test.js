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

async function mountedFanModel() {
  const file = await readFile(new URL('../public/cad/terabot.glb', import.meta.url))
  return (await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')).scene
}

test('Terabot donor impellers rotate independently of their fixed guards on all four mounted shafts', async () => {
  const model = await mountedFanModel()
  const carriage = model.getObjectByName('Carriage')
  const names = ['LeftHotendFan', 'RightHotendFan', 'LeftPartFan', 'RightPartFan']
  const housings = names.map(name => model.getObjectByName(name).children[0])
  const indices = housings.map(mesh => mesh.geometry.index.array)
  const vertices = housings.map(mesh => mesh.geometry.attributes.position.array.slice())
  const fans = createCadFans(carriage)
  assert.equal(fans.rotors.length, 4)
  fans.rotors.forEach((rotor, i) => {
    assert.equal(rotor.hardware, housings[i])
    assert.equal(rotor.mount.parent, housings[i])
    assert.equal(rotor.mount.geometry.attributes.position.count, 560 * 3)
    const removed = new Set()
    let vertex = 0
    for (const [start, end] of [[468, 568], [1744, 1824], [1824, 2204]]) {
      for (let k = start * 3; k < end * 3; k++) {
        removed.add(k)
        const actual = new Vector3().fromBufferAttribute(rotor.mount.geometry.attributes.position, vertex++)
          .add(rotor.mount.position)
        const expected = new Vector3().fromBufferAttribute(housings[i].geometry.attributes.position, indices[i][k])
        assert.ok(actual.distanceTo(expected) < 1e-8)
      }
    }
    assert.deepEqual(housings[i].geometry.index.array, indices[i].filter((_, k) => !removed.has(k)))
    assert.ok(rotor.exposure.parent === housings[i])
    const expectedAxis = i < 2 ? new Vector3(0, 0, i === 0 ? -1 : 1)
      : new Vector3(-0.7725, 0.635, 0).normalize()
    assert.ok(rotor.normal.distanceTo(expectedAxis) < 0.0001)
  })
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  const centers = fans.rotors.map(({ mount }) => mount.getWorldPosition(new Vector3()))
  const readings = fanReadings({ hotend_cooling: { rpm: 120 }, part_cooling: { rpm: 0 } }, true)
  fans.update(readings, 0)
  fans.update(readings, 0.125)
  fans.rotors.forEach((rotor, i) => {
    assert.equal(rotor.angle, i < 2 ? Math.PI / 2 : 0)
    assert.ok(rotor.mount.getWorldPosition(new Vector3()).distanceTo(centers[i]) < 1e-8)
    const axial = rotor.normal.clone().multiplyScalar(0.002)
    assert.ok(rotor.mount.localToWorld(axial.clone())
      .distanceTo(rotor.object.localToWorld(rotor.local.clone().add(axial))) < 1e-5)
    assert.deepEqual(housings[i].geometry.attributes.position.array, vertices[i])
  })
  fans.update(fanReadings({ hotend_cooling: { speed: 1 }, part_cooling: { speed: 0 } }, true), 0.2)
  fans.rotors.forEach((rotor, i) => {
    assert.equal(rotor.exposure.visible, i < 2)
    assert.equal(rotor.mount.geometry.drawRange.count, i < 2 ? 540 : Infinity)
    assert.ok(new Vector3(0, 0, 1).applyQuaternion(rotor.exposure.quaternion).distanceTo(rotor.normal) < 1e-8)
  })
  fans.setPlayback(0.125, 120, 0, 120, 1, 0)
  assert.ok(fans.rotors.every(({ fan, angle }) => angle === (fan === 'part_cooling' ? Math.PI / 2 : 0)))
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 1)
  const phases = fans.rotors.map(({ angle }) => angle)
  assert.ok(fans.rotors.every(({ exposure }) => exposure.visible))
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 1, 0)
  assert.deepEqual(fans.rotors.map(({ angle }) => angle), phases)
  assert.ok(fans.rotors.every(({ exposure }) => !exposure.visible))
  fans.stop()
  fans.update(fanReadings({}, false), 999)
  assert.deepEqual(fans.rotors.map(({ angle }) => angle), phases)
  assert.ok(fans.rotors.every(({ mount, exposure }) =>
    mount.geometry.drawRange.count === Infinity && !exposure.visible))
})

test('an unsupported mounted fan leaves every housing untouched and reports the skipped animation', async t => {
  const model = await mountedFanModel()
  const housings = ['LeftHotendFan', 'RightHotendFan', 'LeftPartFan', 'RightPartFan']
    .map(name => model.getObjectByName(name).children[0])
  housings[3].geometry.setIndex([0, 1, 2])
  const indices = housings.map(mesh => mesh.geometry.index)
  const warning = t.mock.method(console, 'warn', () => {})
  assert.equal(createCadFans(model.getObjectByName('Carriage')).rotors.length, 0)
  assert.equal(warning.mock.calls.length, 1)
  assert.match(warning.mock.calls[0].arguments[0], /unsupported donor fan geometry/)
  housings.forEach((mesh, i) => {
    assert.equal(mesh.geometry.index, indices[i])
    assert.equal(mesh.children.length, 0)
  })
})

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
  fans.setPlayback(0.125, 120)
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

test('CAD shaft phase follows rated or measured RPM in live motion and file seeks', async () => {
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
  assert.equal(parseFloat(parts.period), 1)
  const turn = 2 * Math.PI, elapsed = 1 / 120
  fans.update(readings, 0)
  fans.update(readings, elapsed)
  for (const { fan, angle } of fans.rotors) {
    const duty = fan === 'hotend_cooling' ? 1 : 0.5
    assert.ok(Math.abs(angle - (elapsed * duty * 13000 / 60 * turn) % turn) < 1e-12)
  }
  fans.setPlayback(0.5 * elapsed, 13000)
  const expectedPart = (turn * (13000 / 60) * (0.5 * elapsed)) % turn
  assert.ok(Math.abs(fans.rotors[2].angle - expectedPart) < 1e-12)
  fans.setPlayback(0.5 * elapsed, 13000, elapsed, 13000)
  assert.ok(Math.abs(fans.rotors[0].angle - (turn * (13000 / 60) * elapsed) % turn) < 1e-12)
  assert.ok(Math.abs(fans.rotors[2].angle - expectedPart) < 1e-12)
  fans.setPlayback(0)
  fans.update(fanReadings({ hotend_cooling: { speed: 1, rpm: 13000 } }, true), 0)
  fans.update(fanReadings({ hotend_cooling: { speed: 1, rpm: 13000 } }, true), 1)
  assert.ok(Math.abs(fans.rotors[0].angle - (turn * (13000 / 60)) % turn) < 1e-12)
  const channel = values => fanReadings({ hotend_cooling: values }, true)[0]
  assert.equal(channel({ speed: 0, rated_rpm: 13000 }).estimatedRpm, 0)
  assert.equal(channel({ rated_rpm: 13000 }).estimatedRpm, null)
  for (const rated_rpm of [null, 0, -1, Infinity, '13000']) {
    assert.equal(channel({ speed: 0.5, rated_rpm }).estimatedRpm, null)
  }
  assert.equal(fanReadings({ hotend_cooling: { speed: 1, rated_rpm: 13000 } }, false)[0].estimatedRpm, null)
})

test('high-speed exposure averages the CAD blade silhouette while slow/stopped fans keep their blades', async () => {
  const { fans } = await fanAssembly()
  const [hotend, , part] = fans.rotors
  const swept = hotend.exposure.geometry
  const positions = swept.getAttribute('position'), colors = swept.getAttribute('color')
  const radii = [], coverage = []
  for (let i = 0; i < positions.count; i++) {
    radii.push(Math.hypot(positions.getX(i), positions.getY(i)))
    coverage.push(colors.getW(i))
    assert.ok(positions.getZ(i) < -0.001 && positions.getZ(i) > -0.010)
  }
  assert.ok(Math.abs(Math.min(...radii) - 0.007916) < 0.00001)
  assert.ok(Math.abs(Math.max(...radii) - 0.013719) < 0.00001)
  assert.ok(coverage.every(alpha => alpha > 0.4 && alpha < 0.7))
  assert.ok(Math.max(...coverage) - Math.min(...coverage) > 0.03)
  for (const rotor of fans.rotors) {
    assert.equal(rotor.exposure.geometry, swept)
    assert.ok(rotor.exposure.position.distanceTo(rotor.mount.position) < 1e-10)
    assert.ok(new Vector3(0, 0, 1).applyQuaternion(rotor.exposure.quaternion).distanceTo(rotor.normal) < 1e-8)
  }
  const frame = (hotendRpm, partRpm, time) => fans.update(fanReadings({
    hotend_cooling: { rpm: hotendRpm }, part_cooling: { rpm: partRpm },
  }, true), time)
  frame(13000, 120, 0)
  frame(13000, 120, 1 / 60)
  assert.equal(hotend.exposure.visible, true)
  assert.equal(hotend.exposure.material.opacity, 1)
  assert.equal(hotend.fadingBlades.visible, false)
  assert.equal(hotend.mount.geometry.drawRange.count, 92 * 3)
  assert.equal(part.exposure.visible, false)
  assert.equal(part.mount.geometry.drawRange.count, Infinity)
  const fixedSweep = hotend.exposure.quaternion.clone()
  frame(360, 0, 0.056)
  assert.ok(fixedSweep.equals(hotend.exposure.quaternion))
  assert.equal(hotend.fadingBlades.visible, true)
  assert.ok(hotend.exposure.material.opacity > 0 && hotend.exposure.material.opacity < 1)
  assert.equal(hotend.exposure.material.opacity + hotend.fadingBlades.material.opacity, 1)
  frame(0, 13000, 0.071)
  assert.equal(hotend.exposure.visible, false)
  assert.equal(hotend.fadingBlades.visible, false)
  assert.equal(hotend.mount.geometry.drawRange.count, Infinity)
  assert.equal(part.exposure.visible, true)
  fans.stop()
  assert.ok(fans.rotors.every(rotor => !rotor.exposure.visible && rotor.mount.geometry.drawRange.count === Infinity))
})

test('output-only visual blur does not invent telemetry; playback blur follows duty, pause and slow motion', async () => {
  const { fans } = await fanAssembly()
  const readings = fanReadings({ part_cooling: { speed: 1 }, hotend_cooling: { speed: 0.01 } }, true)
  fans.update(readings, 0)
  assert.equal(fans.rotors[2].exposure.visible, true)
  assert.equal(fans.rotors[0].exposure.visible, false)
  assert.equal(readings[1].rpm, null)
  assert.equal(readings[1].estimatedRpm, null)
  assert.match(readings[1].detail, /RPM unavailable/)
  fans.update(fanReadings({}, false), 0.1)
  assert.ok(fans.rotors.every(rotor => !rotor.exposure.visible))
  const [hotend, , part] = fans.rotors
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 0, 1)
  assert.equal(part.exposure.visible, true)
  assert.equal(hotend.exposure.visible, false)
  const phase = part.angle
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 0, 0)
  assert.equal(part.exposure.visible, false)
  assert.equal(part.angle, phase)
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 1, 0.01)
  assert.ok(fans.rotors.every(rotor => !rotor.exposure.visible))
  assert.equal(part.angle, phase)
  fans.setPlayback(8, 13000)
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 0, 1)
  assert.equal(part.angle, phase)
  fans.setPlayback(1.1, null, 2.5, null, 1, 0, 1)
  assert.equal(part.exposure.visible, true, 'output-only file playback also uses illustrative blur')
})
