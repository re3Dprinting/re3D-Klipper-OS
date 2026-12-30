import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCadCableChain } from '../src/lib/cadCableChain.js'
import { createCadFans } from '../src/lib/fanRotations.js'
import { createExtruderGears } from '../src/lib/extruderGears.js'
import { createFrontBarFade } from '../src/lib/frontBarFade.js'
import { cadHotendAnchors } from '../src/lib/thermalOverlays.js'
import { cadMotorAnchors, createMotorIndicators, motorReadings } from '../src/lib/motorOverlays.js'

async function loadModel() {
  const file = await readFile(new URL('../public/cad/gigabot-4-xlt.glb', import.meta.url))
  assert.ok(file.byteLength < 64 * 1024 ** 2)
  return (await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')).scene
}

test('XLT mechanics retain a larger build plate and the shared animated dual toolhead', async () => {
  const model = await loadModel()
  assert.deepEqual(model.children.map(node => node.name), ['Frame', 'Gantry', 'Bed'])
  const bed = model.getObjectByName('Bed')
  const surface = bed.children.find(node => node.userData.name === 'Build surface')
  const size = new Box3().setFromObject(surface).getSize(new Vector3())
  assert.ok(Math.abs(size.x - 0.762) < 0.001)
  assert.ok(Math.abs(size.z - 0.6096) < 0.001)
  assert.ok(new Box3().setFromObject(model).getSize(new Vector3()).y > 1.48)
  const carriage = model.getObjectByName('Carriage')
  assert.equal(carriage.parent.name, 'Gantry')
  const nozzles = cadHotendAnchors(carriage)
  assert.equal(nozzles.length, 2)
  assert.ok(Math.abs(nozzles[0].y - nozzles[1].y) < 1e-8)
  const fans = createCadFans(carriage)
  assert.equal(fans.rotors.length, 4)
  fans.setPlayback(0.125, 120, 0.125, 120)
  assert.ok(fans.rotors.every(rotor => Math.abs(rotor.angle - Math.PI / 2) < 1e-8))
  const gears = createExtruderGears(carriage)
  gears.setAngles(1, 2)
  assert.equal(carriage.getObjectByName('T0 drive gear').rotation.x, -1)
  assert.equal(carriage.getObjectByName('T1 drive gear').rotation.x, 2)
  gears.dispose()
  fans.stop()
})

test('XLT frame and gantry belts use an opaque matte black finish', async () => {
  const model = await loadModel()
  const belts = []
  model.traverse(node => {
    if (node.isMesh && node.userData.name === 'Black drive belts') belts.push(node)
  })
  assert.equal(belts.length, 2)
  for (const belt of belts) {
    const { color, metalness, roughness, transparent, opacity } = belt.material
    assert.ok(Math.max(color.r, color.g, color.b) <= 0.0021, 'belts stay black under scene lighting')
    assert.equal(metalness, 0)
    assert.ok(roughness >= 0.94)
    assert.equal(transparent, false)
    assert.equal(opacity, 1)
  }
  const fixed = belts.find(belt => belt.parent.name === 'Frame')
  const yBelts = new Box3()
  const points = fixed.geometry.attributes.position
  for (let i = 0; i < points.count; i++) {
    const point = new Vector3().fromBufferAttribute(points, i).applyMatrix4(fixed.matrixWorld)
    if (point.y > 0.8) yBelts.expandByPoint(point)
  }
  const size = yBelts.getSize(new Vector3())
  assert.ok(size.x > 0.93 && size.z > 0.8,
    'both full-length upper Y belts belong to the black finish, not the aluminum batch')
})

test('XLT carries the machined Gigabot 4 plate at the original front mount', async () => {
  const model = await loadModel()
  const front = model.getObjectByName('FrontObstruction')
  const plates = front.children.filter(mesh => mesh.userData.name?.startsWith('[12540] Name Plate Gigabot 4 [Machined]'))
  assert.equal(plates.length, 2)
  assert.ok(plates.some(mesh => mesh.userData.name.endsWith('Matte black branding')))
  assert.ok(plates.some(mesh => mesh.userData.name.endsWith('Satin aluminum')))
  const bounds = new Box3()
  plates.forEach(mesh => bounds.union(new Box3().setFromObject(mesh)))
  const size = bounds.getSize(new Vector3())
  assert.ok(Math.abs(size.x - 0.003175) < 1e-6)
  assert.ok(Math.abs(size.y - 0.03524) < 0.0001)
  assert.ok(Math.abs(size.z - 0.22886) < 0.0001)
  assert.ok(bounds.getCenter(new Vector3()).distanceTo(new Vector3(-0.18165, 0.81108, -0.56320)) < 0.0001)
  model.getObjectByName('Bed').position.y += 0.3
  model.getObjectByName('Gantry').position.x += 0.2
  model.updateMatrixWorld(true)
  const moved = new Box3()
  plates.forEach(mesh => moved.union(new Box3().setFromObject(mesh)))
  assert.ok(moved.equals(bounds))
})

test('XLT corner plate has black engraving floors and walls with an aluminum surround', async () => {
  const model = await loadModel()
  const corner = model.getObjectByName('FrontObstruction').children
    .filter(mesh => mesh.userData.name?.startsWith('[10927] XLT Logo Corner Plate'))
  assert.equal(corner.length, 2)
  const ink = corner.find(mesh => mesh.userData.name.endsWith('Matte black branding'))
  const aluminum = corner.find(mesh => mesh.userData.name.endsWith('Satin aluminum'))
  assert.ok(ink && aluminum)
  assert.ok(ink.material.color.r < 0.05 && ink.material.color.g < 0.05 && ink.material.color.b < 0.05)
  const recess = new Box3().setFromObject(ink)
  const surround = new Box3().setFromObject(aluminum)
  assert.ok(Math.abs(recess.min.x - surround.min.x) < 1e-6)
  assert.ok(Math.abs(recess.max.x - recess.min.x - 0.000508) < 1e-6)
  assert.ok(recess.min.y > surround.min.y && recess.max.y < surround.max.y)
  assert.ok(recess.min.z > surround.min.z && recess.max.z < surround.max.z)
})

test('XLT chains reach the full live-printer travel, including the extended Z-chain near the top', async () => {
  const model = await loadModel()
  for (const [name, count, axis, min, max] of [
    ['ChainX', 50, 2, -0.252, 0.354],
    ['ChainY', 55, 0, -0.553, 0.188],
    ['ChainZ', 50, 1, -0.590, 0.311],
  ]) {
    const chain = model.getObjectByName(name)
    assert.equal(chain.children.length, count)
    const rest = chain.children.map(link => ({
      position: link.position.clone(), rotation: link.quaternion.clone(),
      center: chain.worldToLocal(new Box3().setFromObject(link, true).getCenter(new Vector3())),
    }))
    const move = createCadCableChain(chain)
    for (let step = 0; step <= 100; step++) {
      const offset = new Vector3().setComponent(axis, min + (max - min) * step / 100)
      move(offset)
      for (const i of [0, count - 1]) {
        const actual = rest[i].center.clone().sub(rest[i].position)
          .applyQuaternion(rest[i].rotation.clone().invert())
        actual.applyQuaternion(chain.children[i].quaternion).add(chain.children[i].position)
        const expected = rest[i].center.clone()
        if (i > 0) expected.add(offset)
        assert.ok(actual.distanceTo(expected) < 1e-6, `${name} anchor at step ${step}`)
      }
    }
    move(new Vector3())
    chain.children.forEach((link, i) => {
      assert.ok(link.position.equals(rest[i].position))
      assert.ok(link.quaternion.equals(rest[i].rotation))
    })
  }
})

test('XLT front obstruction fades without changing the remaining frame and restores on disposal', async () => {
  const model = await loadModel()
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const obstruction = model.getObjectByName('FrontObstruction')
  const sources = [...obstruction.children]
  const originals = sources.map(mesh => mesh.geometry)
  const frameMeshes = model.getObjectByName('Frame').children.filter(node => node.isMesh)
  const frameGeometry = frameMeshes.map(mesh => mesh.geometry)
  const bounds = new Box3().setFromObject(obstruction)
  const target = bounds.getCenter(new Vector3())
  const camera = new PerspectiveCamera()
  camera.position.copy(target).add(new Vector3(0, 0, 500))
  target.z -= 100
  const fade = createFrontBarFade(model)
  fade.update(camera, target, 0, true)
  assert.ok(sources.length >= 3)
  assert.ok(sources.every(mesh => mesh.children[0].material.opacity === 0.005))
  frameMeshes.forEach((mesh, i) => assert.equal(mesh.geometry, frameGeometry[i]))
  fade.dispose()
  sources.forEach((mesh, i) => {
    assert.equal(mesh.geometry, originals[i])
    assert.equal(mesh.children.length, 0)
  })

})

test('all five XLT motor badges sit above actual casing faces and follow telemetry and gantry movement', async () => {
  const model = await loadModel()
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const anchors = cadMotorAnchors(model)
  assert.equal(anchors.length, 5)
  const indicators = createMotorIndicators(anchors)
  for (const anchor of anchors) {
    const origin = anchor.object.localToWorld(anchor.local.clone())
    const direction = anchor.normal.clone().transformDirection(anchor.object.matrixWorld).negate()
    const hits = new Raycaster(origin, direction, 0, 5).intersectObject(anchor.object, true)
    assert.ok(hits.length > 0, `${anchor.id} must lie above a motor casing`)
    assert.ok(Math.abs(hits[0].distance - 1) < 0.01, `${anchor.id} must have 1 mm clearance`)
  }
  indicators.update(motorReadings({
    x: { enabled: true, homed: true },
    y: { enabled: false, homed: true },
    z: { enabled: true, homed: false },
  }, true))
  assert.deepEqual(indicators.group.children.map(node => node.userData.state),
    ['homed', 'disabled', 'disabled', 'unhomed', 'unhomed'])
  const positions = indicators.group.children.map(node => node.position.clone())
  model.getObjectByName('Gantry').position.x += 0.1
  indicators.update(motorReadings({}, false))
  indicators.group.children.forEach((node, i) => {
    assert.equal(node.userData.state, 'unknown')
    assert.ok(Math.abs(node.position.distanceTo(positions[i]) - (i === 0 ? 100 : 0)) < 1e-8)
  })
})
