import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCadCableChain, solveCableChain } from '../src/lib/cadCableChain.js'
import { cadHotendAnchors } from '../src/lib/thermalOverlays.js'
import { cadPrintPose } from '../src/lib/twinToolpath.js'
import { cadMotorAnchors, createMotorIndicators, motorReadings } from '../src/lib/motorOverlays.js'
import { estimatePrinterXY, mapLiveCadPose, offsetCadPreviewTarget } from '../src/lib/cadMotion.js'

async function loadModel(name = 'terabot') {
  const file = await readFile(new URL(`../public/cad/${name}.glb`, import.meta.url))
  assert.ok(file.byteLength < 64 * 1024 ** 2)
  return (await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')).scene
}

test('Terabot preserves the native dual toolhead, 36-inch plate, and source limitations', async () => {
  const model = await loadModel()
  assert.deepEqual(model.children.map(node => node.name), ['Frame', 'Gantry', 'Bed'])
  const carriage = model.getObjectByName('Carriage')
  assert.equal(carriage.parent.name, 'Gantry')
  const nozzles = cadHotendAnchors(carriage)
  assert.equal(nozzles.length, 2)
  assert.ok(Math.abs(nozzles[1].z - nozzles[0].z - 0.055372) < 1e-6)
  const surface = model.getObjectByName('Bed').children.find(mesh => mesh.userData.name === 'Build surface')
  const size = new Box3().setFromObject(surface).getSize(new Vector3())
  assert.ok(Math.abs(size.x - 0.9144) < 1e-6 && Math.abs(size.z - 0.9144) < 1e-6)
  assert.ok(model.userData.sourceLimitations.includes('Terabot Bed Frame Lower Subassy'))
  for (const name of ['ChainY', 'ChainYFixedMount', 'ChainYMovingMount', 'NativeYChainStart']) {
    assert.equal(model.getObjectByName(name), undefined, `FFF does not include ${name}`)
  }
  assert.deepEqual(model.userData.cableChains, ['ChainX', 'ChainZ'])
  assert.equal(model.userData.yChain, undefined)
  assert.deepEqual(cadMotorAnchors(model).map(({ id }) => id), ['x', 'y-left', 'y-right', 'z-left', 'z-right'])
})

test('both Terabot variants seat a support plate beneath the unchanged print surface and carry it with bed Z', async () => {
  for (const name of ['terabot', 'terabot-x']) {
    const model = await loadModel(name)
    const bed = model.getObjectByName('Bed'), plate = model.getObjectByName('BedPlate')
    assert.equal(plate?.parent, bed)
    assert.equal(plate.userData.approximate, true)
    assert.match(model.userData.bedPlate, /Approximate.*mounting details unverified/)
    const surface = bed.children.find(mesh => mesh.userData.name === 'Build surface')
    const support = bed.children.find(mesh => mesh.userData.name === 'Satin aluminum')
    assert.equal(plate.material, support.material)
    const surfaceBounds = new Box3().setFromObject(surface, true)
    const plateBounds = new Box3().setFromObject(plate, true)
    const supportBounds = new Box3().setFromObject(support, true)
    for (const axis of ['x', 'z']) {
      assert.ok(Math.abs(plateBounds.min[axis] - surfaceBounds.min[axis]) < 1e-8)
      assert.ok(Math.abs(plateBounds.max[axis] - surfaceBounds.max[axis]) < 1e-8)
    }
    assert.ok(Math.abs(plateBounds.max.y - surfaceBounds.min.y) < 1e-8, 'plate contacts the surface underside')
    assert.ok(Math.abs(plateBounds.min.y - supportBounds.max.y) < 1e-8, 'plate seats on the bed supports')
    assert.ok(Math.abs(plateBounds.getSize(new Vector3()).y - 0.0142875) < 1e-7)
    assert.ok(Math.abs(plate.userData.thicknessMm - 14.2875) < 1e-7)
    const frame = model.getObjectByName('Frame')
    const fixed = new Box3().setFromObject(frame, true)
    for (const offset of [-0.3, -0.9]) {
      bed.position.y = offset
      model.updateMatrixWorld(true)
      const actual = new Box3().setFromObject(plate, true)
      assert.ok(actual.min.distanceTo(plateBounds.min.clone().add(new Vector3(0, offset, 0))) < 1e-8)
      assert.ok(actual.max.distanceTo(plateBounds.max.clone().add(new Vector3(0, offset, 0))) < 1e-8)
      assert.deepEqual(new Box3().setFromObject(frame, true), fixed)
    }
  }
})

test('all five Terabot motor badges sit above dark casings and track axis state and gantry movement', async () => {
  const model = await loadModel()
  const anchors = cadMotorAnchors(model)
  assert.equal(anchors.length, 5)
  model.updateMatrixWorld(true)
  const ray = new Raycaster()
  for (const anchor of anchors) {
    ray.set(anchor.local.clone(), anchor.normal.clone().negate())
    const hit = ray.intersectObject(anchor.object, true)[0]
    assert.ok(hit, `${anchor.id} is above a real casing`)
    assert.equal(hit.object.userData.name, 'Dark hardware', `${anchor.id} uses the dark motor finish`)
    assert.ok(Math.max(...hit.object.material.color.toArray()) < 0.1)
    assert.ok(Math.abs(hit.distance - 0.001) < 1e-6, `${anchor.id} has 1 mm casing clearance`)
  }
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const indicators = createMotorIndicators(anchors)
  const update = motors => indicators.update(motorReadings(motors, true))
  update({ x: { enabled: true, homed: true }, y: { enabled: true, homed: false },
    z: { enabled: false, homed: true } })
  assert.deepEqual(indicators.group.children.map(node => node.userData.state),
    ['homed', 'unhomed', 'unhomed', 'disabled', 'disabled'])
  const rest = indicators.group.children.map(node => node.position.clone())
  model.getObjectByName('Gantry').position.x = -0.5
  model.getObjectByName('Carriage').position.z = 0.4
  model.getObjectByName('Bed').position.y = -0.7
  model.updateMatrixWorld(true)
  update({ x: { enabled: false }, y: { enabled: true, homed: true }, z: { enabled: true, homed: true } })
  assert.deepEqual(indicators.group.children.map(node => node.userData.state),
    ['disabled', 'homed', 'homed', 'homed', 'homed'])
  indicators.group.children.forEach((mount, i) => {
    assert.ok(Math.abs(mount.position.distanceTo(rest[i]) - (i === 0 ? 500 : 0)) < 1e-8)
    const facing = new Vector3(0, 0, 1).applyQuaternion(mount.quaternion)
    assert.ok(facing.distanceTo(anchors[i].normal.clone().transformDirection(anchors[i].object.matrixWorld)) < 1e-8)
  })
  indicators.update(motorReadings({}, false))
  assert.ok(indicators.group.children.every(node => node.userData.state === 'unknown'))
})

test('four unscaled donor fans seat on the Terabot mounts and move with the toolhead', async () => {
  const model = await loadModel()
  const carriage = model.getObjectByName('Carriage')
  const gantry = model.getObjectByName('Gantry')
  const canonical = ([x, y, z]) => new Vector3(-z, y, x)
  const angledNormal = canonical([0, 0.635, 0.7725]).normalize()
  const angledUp = canonical([0, 0.7725, -0.635]).normalize()
  const fans = [
    ['LeftHotendFan', [0.0464044, 0.7150778, -0.0478424], canonical([-1, 0, 0]), canonical([0, 0, 1])],
    ['RightHotendFan', [0.1367764, 0.7150778, -0.0478428], canonical([1, 0, 0]), canonical([0, 0, -1])],
    ['LeftPartFan', [0.0624043, 0.714049, -0.013383], angledNormal, canonical([1, 0, 0])],
    ['RightPartFan', [0.1207763, 0.714049, -0.013383], angledNormal, canonical([1, 0, 0])],
  ]
  model.updateMatrixWorld(true)
  const ray = new Raycaster()
  const rest = []
  for (const [name, seat, normal, width] of fans) {
    const fan = model.getObjectByName(name)
    assert.equal(fan?.parent, carriage)
    const center = canonical(seat)
    const isPart = name.includes('Part')
    const up = isPart ? angledUp : new Vector3(0, 1, 0)
    const projected = new Box3(), point = new Vector3()
    fan.traverse(mesh => {
      if (!mesh.isMesh) return
      assert.equal(mesh.userData.name, 'Dark hardware')
      assert.ok(Math.max(...mesh.material.color.toArray()) < 0.1)
      const positions = mesh.geometry.attributes.position
      assert.ok(positions.count > 1000, 'preserves detailed donor housing, guard and blades')
      for (let i = 0; i < positions.count; i++) {
        mesh.localToWorld(point.fromBufferAttribute(positions, i)).sub(center)
        projected.expandByPoint(new Vector3(point.dot(width), point.dot(up), point.dot(normal)))
      }
    })
    assert.ok(Math.abs(projected.min.x + 0.015) < 0.000005)
    assert.ok(Math.abs(projected.max.x - 0.015) < 0.000005)
    assert.ok(Math.abs(projected.min.y + 0.015) < 0.000005)
    assert.ok(Math.abs(projected.max.y - 0.015) < 0.000005)
    assert.ok(Math.abs(projected.min.z) < 0.000005, `${name} back face touches mount`)
    assert.ok(Math.abs(projected.max.z - 0.01) < 0.000005, `${name} extends outward, not into mount`)
    for (const u of [-0.012, 0.012]) {
      for (const v of isPart ? [0.012] : [-0.012, 0.012]) {
        const origin = center.clone().addScaledVector(width, u).addScaledVector(up, v)
          .addScaledVector(normal, 0.012)
        ray.set(origin, normal.clone().negate())
        ray.far = 0.014
        assert.equal(ray.intersectObject(fan, true).length, 0, `${name} mounting hole remains open`)
      }
    }
    rest.push(new Box3().setFromObject(fan, true))
  }
  for (const [x, y, z] of [[0, 0, -0.9], [0.9, -0.9, 0.014], [0.45, -0.45, 0]]) {
    carriage.position.z = x
    gantry.position.x = y
    model.getObjectByName('Bed').position.y = z
    model.updateMatrixWorld(true)
    fans.forEach(([name], i) => {
      const actual = new Box3().setFromObject(model.getObjectByName(name), true)
      const delta = new Vector3(y, 0, x)
      assert.ok(actual.min.distanceTo(rest[i].min.clone().add(delta)) < 1e-8)
      assert.ok(actual.max.distanceTo(rest[i].max.clone().add(delta)) < 1e-8)
    })
  }
})

test('Terabot belt loops fit native drive planes and follow only their supporting axes', async () => {
  const model = await loadModel()
  const frame = model.getObjectByName('Frame')
  const gantry = model.getObjectByName('Gantry')
  const fixed = model.getObjectByName('FrameBelts')
  const moving = model.getObjectByName('GantryBelts')
  assert.equal(fixed?.parent, frame)
  assert.equal(moving?.parent, gantry)
  model.updateMatrixWorld(true)
  const bounds = [new Box3(), new Box3(), new Box3(), new Box3()]
  const point = new Vector3()
  for (const group of [fixed, moving]) {
    group.traverse(mesh => {
      if (!mesh.isMesh) return
      assert.equal(mesh.userData.name, 'Black drive belts')
      assert.ok(Math.max(...mesh.material.color.toArray()) < 0.02)
      assert.equal(mesh.material.metalness, 0)
      if (group !== fixed) return
      const positions = mesh.geometry.attributes.position
      for (let i = 0; i < positions.count; i++) {
        mesh.localToWorld(point.fromBufferAttribute(positions, i))
        bounds[(point.y < 0 ? 2 : 0) + (point.z < 0.5 ? 0 : 1)].expandByPoint(point)
      }
    })
  }
  for (const box of bounds.slice(0, 2)) {
    assert.ok(Math.abs(box.getSize(new Vector3()).z - 0.006) < 1e-6)
    assert.ok(Math.abs(box.min.x - -0.907859) < 0.0001)
    assert.ok(Math.abs(box.max.x - 0.192863) < 0.0001)
    assert.ok(Math.abs(box.min.y - 0.6245975) < 0.0001)
    assert.ok(Math.abs(box.max.y - 0.6456975) < 0.0001)
  }
  for (const box of bounds.slice(2)) {
    assert.ok(Math.abs(box.getSize(new Vector3()).y - 0.0055) < 1e-6)
    assert.ok(Math.abs(box.min.x - -0.4202669) < 0.0002)
    assert.ok(Math.abs(box.max.x - -0.3212897) < 0.0001)
    assert.ok(box.min.y > -0.615 && box.max.y < -0.607)
  }
  const rest = new Box3().setFromObject(moving, true)
  assert.ok(Math.abs(rest.getSize(new Vector3()).y - 0.006) < 1e-6)
  assert.ok(Math.abs(rest.min.z - -0.0585307) < 0.0001)
  assert.ok(Math.abs(rest.max.z - 1.0886525) < 0.0001)
  const ray = new Raycaster()
  ray.set(new Vector3(0.1186, 0.7, 0.515), new Vector3(0, 1, 0))
  assert.equal(ray.intersectObject(moving, true).length, 0, 'X belt interior is hollow')
  ray.set(new Vector3(0.12825, 0.7, 0.515), new Vector3(0, 1, 0))
  assert.ok(ray.intersectObject(moving, true).length > 0, 'X belt has a thin continuous straight run')
  const stationary = new Box3().setFromObject(fixed, true)
  for (const offset of [-0.9, -0.45, 0]) {
    gantry.position.x = offset
    model.getObjectByName('Carriage').position.z = -offset
    model.getObjectByName('Bed').position.y = offset
    model.updateMatrixWorld(true)
    const actual = new Box3().setFromObject(moving, true)
    const delta = new Vector3(offset, 0, 0)
    assert.ok(actual.min.distanceTo(rest.min.clone().add(delta)) < 1e-8)
    assert.ok(actual.max.distanceTo(rest.max.clone().add(delta)) < 1e-8)
    assert.ok(new Box3().setFromObject(fixed, true).equals(stationary))
  }
})

test('reconstructed bed crossrails match the native T-slot section and move rigidly with the bed', async () => {
  const model = await loadModel()
  const bed = model.getObjectByName('Bed')
  const crossrails = model.getObjectByName('BedCrossrails')
  assert.equal(crossrails?.parent, bed)
  model.updateMatrixWorld(true)
  const bounds = [new Box3(), new Box3()]
  let volume = 0
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), cross = new Vector3()
  crossrails.traverse(mesh => {
    if (!mesh.isMesh) return
    const positions = mesh.geometry.attributes.position
    for (let i = 0; i < positions.count; i++) {
      mesh.localToWorld(a.fromBufferAttribute(positions, i))
      bounds[a.x < -0.4 ? 0 : 1].expandByPoint(a)
    }
    const indices = mesh.geometry.index
    for (let i = 0; i < indices.count; i += 3) {
      mesh.localToWorld(a.fromBufferAttribute(positions, indices.getX(i)))
      mesh.localToWorld(b.fromBufferAttribute(positions, indices.getX(i + 1)))
      mesh.localToWorld(c.fromBufferAttribute(positions, indices.getX(i + 2)))
      volume += a.dot(cross.crossVectors(b, c)) / 6
    }
  })
  bounds.forEach((box, i) => {
    const size = box.getSize(new Vector3())
    assert.ok(Math.abs(size.x - 0.04) < 1e-6 && Math.abs(size.y - 0.06) < 1e-6)
    assert.ok(Math.abs(size.z - 1.114885) < 1e-6)
    assert.ok(Math.abs(box.min.y - 0.52914194) < 1e-6)
    assert.ok(Math.abs(box.max.y - 0.58914194) < 1e-6)
    assert.ok(Math.abs(box.min.z - -0.06375172) < 1e-6)
    assert.ok(Math.abs(box.getCenter(new Vector3()).x - (i === 0 ? -0.641875 : -0.173875)) < 1e-6)
  })
  const solidFraction = volume / (2 * 0.04 * 0.06 * 1.114885)
  assert.ok(solidFraction > 0.2 && solidFraction < 0.4, `T-slot metal fraction: ${solidFraction}`)
  const rest = new Box3().setFromObject(crossrails, true)
  for (const offset of [-0.9, 0.014, 0]) {
    bed.position.y = offset
    model.getObjectByName('Gantry').position.x = 0.1
    model.updateMatrixWorld(true)
    const actual = new Box3().setFromObject(crossrails, true)
    assert.ok(actual.min.distanceTo(rest.min.clone().add(new Vector3(0, offset, 0))) < 1e-8)
    assert.ok(actual.max.distanceTo(rest.max.clone().add(new Vector3(0, offset, 0))) < 1e-8)
  }
})

test('reconstructed Terabot sideplates seat against both crossrails and follow bed travel', async () => {
  const model = await loadModel()
  const bed = model.getObjectByName('Bed')
  const plates = model.getObjectByName('BedSideplates')
  assert.equal(plates?.parent, bed)
  model.updateMatrixWorld(true)
  const sides = [new Box3(), new Box3()]
  const point = new Vector3()
  plates.traverse(mesh => {
    if (!mesh.isMesh) return
    assert.ok(mesh.material.color.r > 0.5)
    const positions = mesh.geometry.attributes.position
    for (let i = 0; i < positions.count; i++) {
      mesh.localToWorld(point.fromBufferAttribute(positions, i))
      sides[point.z < 0.5 ? 0 : 1].expandByPoint(point)
    }
  })
  const rails = new Box3().setFromObject(model.getObjectByName('BedCrossrails'), true)
  for (const box of sides) {
    const size = box.getSize(new Vector3())
    assert.ok(Math.abs(size.z - 0.003175) < 1e-6)
    assert.ok(Math.abs(size.y - 0.16) < 1e-6)
    assert.ok(Math.abs(size.x - 0.648) < 1e-6)
    assert.ok(Math.abs(box.max.y - rails.max.y) < 1e-6)
    assert.ok(box.min.x < rails.min.x && box.max.x > rails.max.x)
  }
  assert.ok(Math.abs(sides[0].max.z - rails.min.z) < 1e-6)
  assert.ok(Math.abs(sides[1].min.z - rails.max.z) < 1e-6)
  const ray = new Raycaster()
  for (const x of [-0.173875, -0.641875]) {
    for (const y of [rails.max.y - 0.02, rails.max.y - 0.04]) {
      ray.set(new Vector3(x, y, -0.1), new Vector3(0, 0, 1))
      assert.equal(ray.intersectObject(plates, true).length, 0, 'mounting hole passes through both plates')
      ray.set(new Vector3(x + 0.01, y, -0.1), new Vector3(0, 0, 1))
      assert.ok(ray.intersectObject(plates, true).length >= 2, 'solid plate surrounds each hole')
    }
  }
  const rest = new Box3().setFromObject(plates, true)
  const frame = new Box3().setFromObject(model.getObjectByName('Frame'), true)
  for (const offset of [-0.9, 0.014, 0]) {
    bed.position.y = offset
    model.updateMatrixWorld(true)
    const actual = new Box3().setFromObject(plates, true)
    const delta = new Vector3(0, offset, 0)
    assert.ok(actual.min.distanceTo(rest.min.clone().add(delta)) < 1e-8)
    assert.ok(actual.max.distanceTo(rest.max.clone().add(delta)) < 1e-8)
    assert.ok(new Box3().setFromObject(model.getObjectByName('Frame'), true).equals(frame))
  }
})

test('all four Terabot leveling casters use the black wheel finish', async () => {
  const model = await loadModel()
  const wheels = model.getObjectByName('Frame').children.find(mesh => mesh.userData.name === 'Rubber wheels')
  assert.ok(wheels)
  const { color, metalness } = wheels.material
  assert.ok(Math.max(color.r, color.g, color.b) < 0.05)
  assert.equal(metalness, 0)
  const positions = wheels.geometry.attributes.position
  const corners = new Set()
  for (let i = 0; i < positions.count; i++) {
    assert.ok(positions.getY(i) < -0.6852)
    corners.add(`${positions.getX(i) < 0 ? 'front' : 'rear'}-${positions.getZ(i) < 0 ? 'left' : 'right'}`)
  }
  assert.deepEqual([...corners].sort(), ['front-left', 'front-right', 'rear-left', 'rear-right'])
})

test('Terabot nameplate is black with exposed aluminum engraving', async () => {
  const model = await loadModel()
  const front = model.getObjectByName('FrontObstruction')
  const plate = front.children.find(mesh => mesh.userData.name === 'Matte black branding')
  const aluminum = front.children.find(mesh => mesh.userData.name === 'Satin aluminum')
  assert.ok(plate && aluminum)
  assert.ok(Math.max(...plate.material.color.toArray()) < 0.01)
  const bounds = new Box3().setFromObject(plate)
  assert.ok(bounds.min.x < -0.95 && bounds.max.x < -0.94)
  assert.ok(Math.abs(bounds.getSize(new Vector3()).z - 0.2286) < 0.001)
  const positions = aluminum.geometry.attributes.position
  const point = new Vector3()
  const engraving = new Box3()
  for (let i = 0; i < positions.count; i++) {
    aluminum.localToWorld(point.fromBufferAttribute(positions, i))
    if (bounds.containsPoint(point) && Math.abs(point.x - bounds.min.x - 0.000508) < 0.00001) {
      engraving.expandByPoint(point)
    }
  }
  assert.ok(!engraving.isEmpty())
  assert.ok(engraving.getSize(new Vector3()).z > 0.1)
  assert.ok(aluminum.material.color.r > plate.material.color.r * 10)
})

test('Terabot screw assemblies seat on the lower rails with journals in the upper bearings', async () => {
  const model = await loadModel()
  const mesh = model.getObjectByName('Frame').children.find(node => node.userData.name === 'Satin aluminum')
  const positions = mesh.geometry.attributes.position
  for (const z of [-0.09779672, 1.08437828]) {
    const shaft = [], mount = [], journal = []
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), y = positions.getY(i)
      const radius = Math.hypot(x + 0.407875, positions.getZ(i) - z)
      if (Math.abs(radius - 0.00635) < 1e-6) {
        if (y > -0.61 && y < 0.6) shaft.push(y)
        if (y > -0.63 && y < -0.61) mount.push(y)
      }
      if (Math.abs(radius - 0.0029718) < 1e-6 && y > 0.5) journal.push(y)
    }
    assert.ok(shaft.length && mount.length && journal.length)
    assert.ok(Math.abs(Math.min(...shaft) - -0.59648907) < 1e-6)
    assert.ok(Math.abs(Math.max(...shaft) - 0.56733893) < 1e-6)
    assert.ok(Math.abs(Math.min(...mount) - -0.62534907) < 1e-6)
    assert.ok(Math.min(...journal) < 0.5747225 && Math.max(...journal) > 0.5747225)
  }
})

test('Terabot chains reach every preview offset and preserve both anchors', async () => {
  const model = await loadModel()
  const axes = model.userData.manualAxes
  for (const [name, count, axis, low, high] of [
    ['ChainX', 60, 2, axes[0].min / 1000, axes[0].max / 1000],
    ['ChainZ', 38, 1, -axes[2].max / 1000, 0.015],
  ]) {
    const chain = model.getObjectByName(name)
    assert.equal(chain.children.length, count)
    const rest = chain.children.map(link => ({
      position: link.position.clone(), rotation: link.quaternion.clone(),
      center: chain.worldToLocal(new Box3().setFromObject(link, true).getCenter(new Vector3())),
    }))
    const move = createCadCableChain(chain)
    for (let step = 0; step <= 100; step++) {
      const offset = new Vector3().setComponent(axis, low + (high - low) * step / 100)
      assert.doesNotThrow(() => move(offset), `${name}, step ${step}, offset ${offset.toArray()}`)
      for (const i of [0, count - 1]) {
        const actual = rest[i].center.clone().sub(rest[i].position)
          .applyQuaternion(rest[i].rotation.clone().invert())
          .applyQuaternion(chain.children[i].quaternion).add(chain.children[i].position)
        const expected = rest[i].center.clone()
        if (i > 0) expected.add(offset)
        assert.ok(actual.distanceTo(expected) < 1e-6, `${name}, step ${step}, anchor ${i}`)
      }
    }
    move(new Vector3())
    chain.children.forEach((link, i) => {
      assert.ok(link.position.equals(rest[i].position))
      assert.ok(link.quaternion.equals(rest[i].rotation))
    })
  }
})

test('Terabot X return bend stays smooth and continuous through the full 900 mm sweep', async () => {
  const model = await loadModel()
  const chain = model.getObjectByName('ChainX')
  model.updateMatrixWorld(true)
  const centers = chain.children.map(link =>
    chain.worldToLocal(new Box3().setFromObject(link, true).getCenter(new Vector3())))
  const rest = centers.slice(12)
  const lengths = rest.slice(1).map((point, i) => point.distanceTo(rest[i]))
  const move = createCadCableChain(chain)
  const previousRotations = chain.children.map(link => link.quaternion.clone())
  let previous = rest
  for (let mm = 0; mm <= 900; mm++) {
    const offset = new Vector3(0, 0, mm / 1000)
    move(offset)
    const points = mm ? solveCableChain(rest, lengths, offset, 2) : rest
    const edges = points.slice(1).map((point, i) => point.clone().sub(points[i]))
    assert.ok(points[0].distanceTo(rest[0]) < 1e-10)
    assert.ok(points.at(-1).distanceTo(rest.at(-1).clone().add(offset)) < 1e-10)
    edges.forEach((edge, i) => {
      assert.ok(Math.abs(edge.length() - lengths[i]) < 1e-6)
      if (i) assert.ok(edge.angleTo(edges[i - 1]) < Math.PI / 5,
        `X=${mm} mm, joint ${i}: return bend must stay below 36 degrees`)
    })
    points.forEach((point, i) => {
      assert.ok(point.distanceTo(previous[i]) < 0.0015, `X=${mm} mm, link ${i}: no position jumps`)
    })
    chain.children.forEach((link, i) => {
      assert.ok(link.quaternion.angleTo(previousRotations[i]) < 0.1,
        `X=${mm} mm, link ${i}: no hinge-orientation flips`)
      previousRotations[i].copy(link.quaternion)
    })
    previous = points
  }
})

test('Terabot preview targets and approximate telemetry use its own axis ranges', async () => {
  const { userData: { manualAxes: axes } } = await loadModel()
  assert.deepEqual(offsetCadPreviewTarget({ x: 899, y: -899 }, 10, -10, axes), { x: 900, y: -900 })
  const upper = { x: 900, y: 900, z: 900 }, lower = { x: 0, y: 0, z: 0 }
  assert.deepEqual(mapLiveCadPose({ x: 450, y: 450, z: 10 }, upper, lower, 14, axes),
    { x: 450, y: -450, z: -4 })
  assert.deepEqual(estimatePrinterXY({ x: 450, y: -450 }, lower, upper, axes), { x: 450, y: 450 })
})

test('Terabot bed and native nozzles align with G-code for either tool while the frame stays fixed', async () => {
  const model = await loadModel()
  const frame = model.getObjectByName('Frame'), bed = model.getObjectByName('Bed')
  const gantry = model.getObjectByName('Gantry'), carriage = model.getObjectByName('Carriage')
  const moveX = createCadCableChain(model.getObjectByName('ChainX'))
  const moveZ = createCadCableChain(model.getObjectByName('ChainZ'))
  const localNozzles = cadHotendAnchors(carriage)
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const surface = bed.children.find(mesh => mesh.userData.name === 'Build surface')
  const bounds = new Box3().setFromObject(surface, true)
  const center = bounds.getCenter(new Vector3())
  const origin = new Vector3(center.x - 450, bounds.max.y, center.z + 450)
  const nozzles = localNozzles.map(point => carriage.localToWorld(point.clone()))
  const fixed = new Box3().setFromObject(frame, true)
  for (const tool of [0, 1]) {
    for (const position of [{ x: 0, y: 0, z: 0.3 }, { x: 450, y: 450, z: 450 }, { x: 900, y: 900, z: 900 }]) {
      const pose = cadPrintPose(position, tool, origin, nozzles)
      moveX(new Vector3(0, 0, pose.x / 1000))
      moveZ(new Vector3(0, -pose.z / 1000, 0))
      carriage.position.z = pose.x / 1000
      gantry.position.x = pose.y / 1000
      bed.position.y = -pose.z / 1000
      model.updateMatrixWorld(true)
      const actual = carriage.localToWorld(localNozzles[tool].clone())
      const plateY = new Box3().setFromObject(surface, true).max.y
      assert.ok(actual.distanceTo(new Vector3(origin.x + position.x, plateY + position.z, origin.z - position.y)) < 1e-6)
      assert.ok(new Box3().setFromObject(frame, true).equals(fixed))
    }
  }
})
