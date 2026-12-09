import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { cadAxes, mapLiveCadPose } from '../src/lib/cadMotion.js'
import { createCadCableChain } from '../src/lib/cadCableChain.js'
import { createCadFans } from '../src/lib/fanRotations.js'
import { createExtruderGears } from '../src/lib/extruderGears.js'
import { cadMotorAnchors } from '../src/lib/motorOverlays.js'
import { cadHeaterBandAnchors, cadHotendAnchors } from '../src/lib/thermalOverlays.js'
import { cadPrintPose, createPlateFrame } from '../src/lib/twinToolpath.js'
import { createFrontBarFade } from '../src/lib/frontBarFade.js'

async function loadModel(name) {
  const file = await readFile(new URL(`../public/cad/${name}.glb`, import.meta.url))
  assert.ok(file.byteLength < 64 * 1024 ** 2)
  return (await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')).scene
}

function snapshot(node) {
  if (node.name === 'Carriage') return null
  const hash = createHash('sha256')
  if (node.isMesh) {
    for (const attribute of [node.geometry.index, ...Object.values(node.geometry.attributes)]) {
      const { buffer, byteOffset, byteLength } = attribute.array
      hash.update(new Uint8Array(buffer, byteOffset, byteLength))
    }
  }
  return { name: node.userData.name ?? node.name, data: node.userData, matrix: node.matrix.toArray(),
    material: node.material ? { color: node.material.color.toArray(),
      metalness: node.material.metalness, roughness: node.material.roughness } : null,
    geometry: hash.digest('hex'), children: node.children.map(snapshot).filter(Boolean) }
}

for (const [variant, baseFile, fgfFile, retainedCount] of [
  ['regular', 'gigabot-4-regular', 'gigabot-x', 2],
  ['xlt', 'gigabot-4-xlt', 'gigabot-x-xlt', 2],
  ['terabot', 'terabot', 'terabot-x', 2],
]) {
  test(`${variant} FGF preserves its intended base, full unscaled GBX assembly and single-nozzle motion`, async () => {
    const native = variant !== 'terabot'
    const extended = variant === 'xlt'
    const [base, model] = await Promise.all([loadModel(baseFile), loadModel(fgfFile)])
    assert.deepEqual(model.children.map(node => node.name), ['Frame', 'Gantry', 'Bed'])
    assert.equal(model.userData.process, 'fgf')
    assert.equal(model.userData.baseVariant, variant)
    assert.match(model.userData.mounting, /[Uu]nverified/)
    for (const name of ['Frame', 'Gantry', 'Bed']) {
      if (native) {
        if (name === 'Bed') {
          assert.deepEqual(model.getObjectByName(name).children.filter(node =>
            node.name !== 'Leadscrew_nutcups').map(snapshot), base.getObjectByName(name).children.map(snapshot))
        }
        continue
      }
      if (name === 'Gantry') continue
      if (name === 'Frame') {
        for (const preserved of ['ChainZ', 'FrontObstruction']) {
          assert.deepEqual(snapshot(model.getObjectByName(preserved)), snapshot(base.getObjectByName(preserved)))
        }
        continue
      }
      const actual = snapshot(model.getObjectByName(name)), expected = snapshot(base.getObjectByName(name))
      assert.deepEqual(actual, expected, name)
    }
    if (extended) {
      for (const name of ['FrontObstruction']) {
        assert.deepEqual(snapshot(model.getObjectByName(name)), snapshot(base.getObjectByName(name)))
      }
      assert.match(model.userData.mounting, /no Y chain.*Regular GBX Y-chain links.*approximate preview/)
    }
    const carriage = model.getObjectByName('Carriage')
    if (extended) assert.deepEqual(carriage.position.toArray(), [0, 0, 0], 'native placement does not inherit the FFF shelf offset')
    else assert.deepEqual(carriage.matrix.toArray(), base.getObjectByName('Carriage').matrix.toArray())
    assert.deepEqual(carriage.children.map(node => node.name),
      ['RailSlider', 'GBXToolhead', 'CarriageDrive', 'ChainXMovingMount'])
    assert.equal(carriage.userData.sourceParts.length, 54)
    assert.equal(carriage.userData.retainedParts.length, retainedCount)
    assert.ok(carriage.userData.retainedParts.every(name =>
      name.startsWith('[11367_11368] ')))
    assert.equal(carriage.getObjectByName('TrolleyHardware'), undefined)
    const backplate = carriage.getObjectByName('GBXBackplate')
    assert.equal(backplate?.parent.name, 'GBXToolhead')
    const plateBounds = new Box3().setFromObject(backplate, true)
    const plateCenter = plateBounds.getCenter(new Vector3())
    const [mountX, mountY, mountZ] = carriage.userData.mountPlane
    const reference = carriage.userData.mountReferenceBounds
    const translation = carriage.getWorldPosition(new Vector3())
    assert.ok(Math.abs(plateBounds.max.x - translation.x - mountX) < 0.00002, 'rear face touches the guide mount plane')
    assert.ok(Math.abs(plateCenter.y - translation.y - mountY) < 0.00002, 'backplate centers on guide height')
    assert.ok(Math.abs(plateCenter.z - translation.z - mountZ) < 0.00002, 'backplate centers on the native carriage position')
    assert.equal(mountX, reference[3])
    assert.ok(Math.abs(mountY - (reference[1] + reference[4]) / 2) < 1e-10)
    if (native) {
      assert.equal(carriage.userData.mountReference, extended ? '[12161] Assembled GBX [XLT].STEP' : 'GBX Reg. Assembly.STEP')
      const bridge = model.getObjectByName('NativeXBridge')
      assert.equal(bridge.parent.name, 'Gantry')
      for (const prefix of ['[11396]', '[11691]', '[11495]']) {
        assert.ok(bridge.userData.sourceParts.some(name => name.startsWith(prefix)))
      }
      const bridgeBounds = new Box3().setFromObject(bridge, true)
      const expected = extended ? [[0.346522, 0.84704, -0.983041], [0.453153, 1.021848, -0.143841]]
        : [[-0.0919848, 0.4272976, -0.8351524], [0.014646, 0.6021056, 0.004048]]
      assert.ok(bridgeBounds.min.distanceTo(new Vector3(...expected[0])) < 0.00002)
      assert.ok(bridgeBounds.max.distanceTo(new Vector3(...expected[1])) < 0.00002)
      assert.ok(plateBounds.min.distanceTo(new Vector3(...(extended
        ? [0.333359, 0.885504, -0.766241] : [-0.105148, 0.4657616, -0.6183518]))) < 0.00002)
      assert.ok(plateBounds.max.distanceTo(new Vector3(...(extended
        ? [0.338121, 0.956062, -0.632891] : [-0.1003855, 0.5363196, -0.4850018]))) < 0.00002)
      const slider = carriage.getObjectByName('RailSlider')
      const sliderBounds = new Box3().setFromObject(slider, true)
      assert.ok(sliderBounds.min.distanceTo(new Vector3(...(extended
        ? [0.337622, 0.892994, -0.769195] : [-0.1008848, 0.4732516, -0.6213064]))) < 0.00002)
      assert.ok(sliderBounds.max.distanceTo(new Vector3(...(extended
        ? [0.358322, 0.926994, -0.626141] : [-0.0801848, 0.5072516, -0.4782524]))) < 0.00002)
      const gantry = model.getObjectByName('Gantry')
      assert.deepEqual(gantry.children.map(node => node.name).sort(),
        ['Carriage', 'ChainX', 'NativeXBridge', 'NativeYSlides', 'ChainXFixedMount', 'ChainYMovingMount'].sort())
      const rails = model.getObjectByName('NativeYRails'), slides = model.getObjectByName('NativeYSlides')
      assert.equal(rails.parent.name, 'Frame')
      assert.equal(slides.parent, gantry)
      assert.equal(rails.userData.sourceParts.filter(name => name.startsWith(extended ? '[11016] ' : '[11398] ')).length, 2)
      assert.equal(rails.userData.sourceParts.filter(name => name.startsWith('[11693] ')).length, 2)
      assert.equal(rails.userData.sourceParts.filter(name => name.startsWith(extended ? '[10067] ' : '[10066] ')).length, 2)
      assert.equal(rails.userData.sourceParts.filter(name => name.startsWith('[11367_11368] ')).length, 0)
      assert.equal(slides.userData.sourceParts.filter(name => name.startsWith('[11367_11368] ')).length, 4)
      assert.equal(slides.userData.sourceParts.filter(name => name.startsWith('[11388] ')).length, 2)
      assert.equal(slides.userData.sourceParts.filter(name => name.startsWith('[11339] ')).length, 4)
      assert.ok(![...rails.userData.sourceParts, ...slides.userData.sourceParts, ...bridge.userData.sourceParts]
        .some(name => name.startsWith('[10382] ')), 'FFF wheel supports are removed')
      model.updateMatrixWorld(true)
      const guideRay = new Raycaster()
      for (const z of extended ? [-0.958441, -0.168441] : [-0.8105524, -0.020552]) {
        guideRay.set(new Vector3(extended ? 0.11 : -0.19, extended ? 0.87 : 0.45, z), new Vector3(0, -1, 0))
        const hit = guideRay.intersectObject(rails, true)[0]
        assert.ok(hit && Math.abs(hit.point.y - (extended ? 0.846231 : 0.4264891)) < 0.00002,
          'native Y guide surface remains at its source height')
      }
      const cups = model.getObjectByName('Leadscrew_nutcups')
      assert.equal(cups.parent.name, 'Bed')
      assert.ok(cups.children.length > 0)
      assert.equal(model.getObjectByName('FrontObstruction').parent.name, 'Frame')
      assert.deepEqual(Object.keys(model.userData.motorPositions).sort(), ['x', 'y-left', 'y-right'])
    }
    for (const prefix of ['[12226]', '[11382]', '[11370]', '[10137]', '[11491]', '[11492]', '[11493]']) {
      assert.ok(carriage.userData.sourceParts.some(name => name.startsWith(prefix)), prefix)
    }
    const toolhead = carriage.getObjectByName('GBXToolhead')
    const cuffs = toolhead.children.find(node => node.userData.name === 'Heater cuffs')
    const screw = toolhead.children.find(node => node.userData.name === 'Extruder screw')
    const aluminum = toolhead.children.find(node => node.userData.name === 'Satin aluminum')
    const bandAnchors = cadHeaterBandAnchors(carriage)
    assert.deepEqual(bandAnchors.map(anchor => anchor.id), ['extruder', 'extruder1', 'extruder2'])
    for (const [i, anchor] of bandAnchors.entries()) {
      assert.equal(anchor.object, cuffs)
      if (i) assert.ok(anchor.local.y > bandAnchors[i - 1].local.y, 'heater channels run bottom to top')
      const start = cuffs.localToWorld(anchor.local.clone().add(new Vector3(-anchor.radius - 0.001, 0, 0)))
      const hit = new Raycaster(start, new Vector3(1, 0, 0)).intersectObject(cuffs)[0]
      assert.ok(hit && Math.abs(hit.distance - 0.001) < 0.00005, 'label radius follows the real sleeve surface')
    }
    for (const part of [cuffs, screw]) {
      assert.ok(part?.isMesh && part.geometry.attributes.position.count > 0, 'accented part geometry is retained')
      assert.equal(part.material.opacity, 1, 'accent finishes do not expose hidden internal parts')
      assert.notEqual(part.material, aluminum.material)
      const { r, g, b } = part.material.color
      const neutral = aluminum.material.color
      assert.ok(Math.hypot(r - neutral.r, g - neutral.g, b - neutral.b) > 0.2,
        'accent remains distinct from the neutral toolhead')
    }
    assert.ok(screw.material.color.b > screw.material.color.r)
    assert.equal(carriage.userData.sourceParts.filter(name => name.startsWith('[12637] ')).length, 3)
    assert.equal(carriage.userData.sourceParts.filter(name => name.startsWith('[12288] ')).length, 1)
    const headBounds = new Box3().setFromObject(toolhead, true)
    assert.ok(Math.abs(headBounds.getSize(new Vector3()).y - 0.551053) < 0.00001)
    const [tip] = cadHotendAnchors(carriage)
    assert.ok(Math.abs(carriage.localToWorld(tip.clone()).y - headBounds.min.y) < 0.00001)
    assert.equal(createCadFans(carriage).rotors.length, 0)
    createExtruderGears(carriage).setAngles(1, 2)
    assert.equal(carriage.getObjectByName('T0 drive gear'), undefined)
    const motors = cadMotorAnchors(model)
    assert.equal(motors.length, 5)
    const ray = new Raycaster()
    model.updateMatrixWorld(true)
    for (const motor of motors) {
      ray.set(motor.local.clone(), motor.normal.clone().negate())
      const hit = ray.intersectObject(motor.object, true)[0]
      assert.equal(hit?.object.userData.name, 'Dark hardware', `${motor.id} still sits on a motor casing`)
      assert.deepEqual(cuffs.material.color.toArray(), hit.object.material.color.toArray(),
        `heater sleeves match the ${motor.id} motor casing`)
      assert.equal(cuffs.material.metalness, hit.object.material.metalness)
      assert.equal(cuffs.material.roughness, hit.object.material.roughness)
      assert.ok(Math.abs(hit.distance - 0.001) < 0.00001)
    }

    const bed = model.getObjectByName('Bed'), gantry = model.getObjectByName('Gantry')
    const frame = model.getObjectByName('Frame')
    const chainGroups = ['ChainX', 'ChainY', 'ChainZ'].map((name, i) =>
      (i === 0 ? gantry : frame).children.find(node => node.name === name))
    const chains = chainGroups.map(group => group ? createCadCableChain(group) : null)
    const axes = model.userData.manualAxes ?? cadAxes
    const surface = bed.children.find(node => node.userData.name === 'Build surface')
    const gap = (carriage.localToWorld(tip.clone()).y - new Box3().setFromObject(surface, true).max.y) * 1000
    assert.equal(gap < 0, variant === 'terabot')

    model.rotation.y = Math.PI / 2
    model.scale.setScalar(1000)
    model.updateMatrixWorld(true)
    const bounds = new Box3().setFromObject(surface, true), center = bounds.getCenter(new Vector3())
    const origin = new Vector3(center.x - 295, bounds.max.y, center.z + 305)
    const nozzles = [carriage.localToWorld(tip.clone())]
    const bandRest = bandAnchors.map(anchor => anchor.object.localToWorld(anchor.local.clone()))
    const slider = carriage.getObjectByName('RailSlider')
    const sliderRest = slider ? new Box3().setFromObject(slider, true) : null
    const bridge = model.getObjectByName('NativeXBridge')
    const bridgeRest = bridge ? new Box3().setFromObject(bridge, true) : null
    const rails = model.getObjectByName('NativeYRails'), supports = model.getObjectByName('NativeYSlides')
    const railRest = rails ? new Box3().setFromObject(rails, true) : null
    const supportRest = supports ? new Box3().setFromObject(supports, true) : null
    const cups = model.getObjectByName('Leadscrew_nutcups')
    const cupRest = cups ? new Box3().setFromObject(cups, true) : null
    const chainSupport = carriage.getObjectByName('ToolheadChainSupport')
    const chainSupportRest = chainSupport ? new Box3().setFromObject(chainSupport, true) : null
    const plate = createPlateFrame(bed, origin)
    const neutral = { bed: bed.position.y, gantry: gantry.position.x, carriage: carriage.position.z }
    const mechanicalUpper = axes[2].max
    const maxHeight = gap + mechanicalUpper
    for (const height of [0.2, 20, maxHeight]) {
      const position = { x: 295, y: 305, z: height }
      const pose = cadPrintPose(position, 0, origin, nozzles)
      assert.ok(pose.z <= mechanicalUpper + 1e-8)
      assert.equal(mapLiveCadPose(position, { x: 590, y: 610, z: maxHeight },
        { x: 0, y: 0, z: 0 }, gap, axes, true).z, height - gap)
      carriage.position.z = neutral.carriage + pose.x / 1000
      gantry.position.x = neutral.gantry + pose.y / 1000
      bed.position.y = neutral.bed - pose.z / 1000
      model.updateMatrixWorld(true)
      const deposited = plate.localToWorld(new Vector3(position.x, height, -position.y))
      assert.ok(deposited.distanceTo(carriage.localToWorld(tip.clone())) < 1e-6)
      bandAnchors.forEach((anchor, i) => {
        const actual = anchor.object.localToWorld(anchor.local.clone())
        assert.ok(actual.distanceTo(bandRest[i].clone().add(new Vector3(pose.x, 0, -pose.y))) < 1e-6,
          'heat-band labels follow the toolhead, not the descending bed')
      })
      if (native) {
        const movedSlider = new Box3().setFromObject(slider, true)
        const movedBridge = new Box3().setFromObject(bridge, true)
        assert.ok(movedSlider.min.distanceTo(sliderRest.min.clone().add(new Vector3(pose.x, 0, -pose.y))) < 1e-6)
        assert.ok(movedBridge.min.distanceTo(bridgeRest.min.clone().add(new Vector3(0, 0, -pose.y))) < 1e-6)
        assert.ok(new Box3().setFromObject(rails, true).min.distanceTo(railRest.min) < 1e-6)
        assert.ok(new Box3().setFromObject(supports, true).min.distanceTo(
          supportRest.min.clone().add(new Vector3(0, 0, -pose.y))) < 1e-6)
        assert.ok(new Box3().setFromObject(cups, true).min.distanceTo(
          cupRest.min.clone().add(new Vector3(0, -pose.z, 0))) < 1e-6)
        assert.ok(new Box3().setFromObject(chainSupport, true).min.distanceTo(
          chainSupportRest.min.clone().add(new Vector3(pose.x, 0, -pose.y))) < 1e-6)
      }
      chains[0]?.(new Vector3(0, 0, pose.x / 1000))
      chains[1]?.(new Vector3(pose.y / 1000, 0, 0))
      chains[2]?.(new Vector3(0, -pose.z / 1000, 0))
    }
    if (native) {
      for (const y of [axes[1].min, 0, axes[1].max]) {
        gantry.position.x = neutral.gantry + y / 1000
        carriage.position.z = neutral.carriage + 0.2
        model.updateMatrixWorld(true)
        const moved = new Box3().setFromObject(supports, true)
        assert.ok(moved.min.z >= (extended ? -790.924 : -351.8152) && moved.max.z <= (extended ? 160.076 : 446.1848),
          'all four Y blocks remain within the native guide length across manual travel')
        assert.ok(new Box3().setFromObject(rails, true).min.distanceTo(railRest.min) < 1e-6)
        chains[1]?.(new Vector3(y / 1000, 0, 0))
      }
    }
  })
}

for (const variant of ['regular', 'xlt']) {
test(`native ${variant} GBX chains retain reference links, end mounts and smooth articulation across preview travel`, async () => {
  const extended = variant === 'xlt'
  const source = extended ? '[12161] Assembled GBX [XLT].STEP' : 'GBX Reg. Assembly.STEP'
  const model = await loadModel(extended ? 'gigabot-x-xlt' : 'gigabot-x')
  const expectedMounts = {
    ChainXFixedMount: 'Gantry', ChainXMovingMount: 'Carriage',
    ChainYFixedMount: 'Frame', ChainYMovingMount: 'Gantry', NativeYChainStart: 'Frame',
  }
  for (const [name, parent] of Object.entries(expectedMounts)) {
    const mount = model.getObjectByName(name)
    assert.equal(mount?.parent.name, parent)
    assert.equal(mount.userData.source, extended && (name.startsWith('ChainY') || name === 'NativeYChainStart')
      ? 'GBX Reg. Assembly.STEP' : source)
    assert.equal(mount.userData.sourceParts.length, 1)
  }
  model.updateMatrixWorld(true)
  const support = model.getObjectByName('ToolheadChainSupport')
  assert.equal(support?.parent.name, 'GBXToolhead')
  assert.equal(support.userData.source, source)
  assert.equal(support.userData.sourceParts.length, 8)
  for (const [prefix, count] of [['[11337] ', 1], ['[11384] ', 1], ['[11544] ', 4], ['[11005] ', 2]]) {
    assert.equal(support.userData.sourceParts.filter(name => name.startsWith(prefix)).length, count)
  }
  const arm = support.children.find(node => node.userData.name === 'Black polycarbonate')
  const armBounds = new Box3().setFromObject(arm, true)
  assert.ok(armBounds.min.distanceTo(new Vector3(...(extended
    ? [0.274309, 0.960832, -0.745616] : [-0.164198, 0.54109, -0.597727]))) < 0.00002)
  assert.ok(armBounds.max.distanceTo(new Vector3(...(extended
    ? [0.445884, 1.014232, -0.680516] : [0.007378, 0.59449, -0.532627]))) < 0.00002)
  const metal = support.children.find(node => node.userData.name === 'Satin aluminum')
  const plateRay = new Raycaster(new Vector3(...(extended
    ? [0.298506, 0.969742, -0.683889] : [-0.14, 0.55, -0.536])), new Vector3(0, -1, 0))
  const plateHit = plateRay.intersectObject(metal, true)[0]
  assert.ok(plateHit && Math.abs(plateHit.point.y - (extended ? 0.960832 : 0.54109)) < 0.00002,
    'native thrust plate supports the chain arm at its reference height')
  for (const [name, count, axis, min, max] of [
    ['ChainX', 41, 2, -250, 320], ['ChainY', 50, 0, -250, 340],
    ['ChainZ', extended ? 50 : 34, 1, -300, 300],
  ]) {
    const chain = model.getObjectByName(name)
    assert.equal(chain.parent.name, name === 'ChainX' ? 'Gantry' : 'Frame')
    assert.equal(chain.userData.source, name === 'ChainY' ? 'GBX Reg. Assembly.STEP' : source)
    if (extended && name === 'ChainZ') assert.equal(chain.userData.sourceLinks, 34)
    assert.equal(chain.children.length, count)
    const links = [...chain.children].sort((a, b) => a.name.localeCompare(b.name))
    const rest = links.map(link => chain.worldToLocal(new Box3().setFromObject(link, true).getCenter(new Vector3())))
    const pivots = rest.map((point, i) => links[i].worldToLocal(chain.localToWorld(point.clone())))
    const poses = links.map(link => ({ position: link.position.clone(), rotation: link.quaternion.clone() }))
    const lengths = rest.slice(1).map((point, i) => point.distanceTo(rest[i]))
    const move = createCadCableChain(chain)
    for (let offset = min; offset <= max; offset += 10) {
      const displacement = new Vector3().setComponent(axis, offset / 1000)
      move(displacement)
      model.updateMatrixWorld(true)
      const points = links.map((link, i) => chain.worldToLocal(link.localToWorld(pivots[i].clone())))
      assert.ok(points[0].distanceTo(rest[0]) < 1e-8, `${name} fixed end`)
      assert.ok(points.at(-1).distanceTo(rest.at(-1).clone().add(displacement)) < 1e-8, `${name} moving end`)
      for (let i = 1; i < points.length; i++) {
        assert.ok(Math.abs(points[i].distanceTo(points[i - 1]) - lengths[i - 1]) < 0.00001,
          `${name} pitch at ${offset} mm`)
        if (i > 1 && name !== 'ChainZ') {
          const previous = points[i - 1].clone().sub(points[i - 2])
          const next = points[i].clone().sub(points[i - 1])
          assert.ok(previous.angleTo(next) < Math.PI / 3, `${name} no kink at ${offset} mm`)
        }
      }
    }
    move(new Vector3())
    assert.ok(links.every((link, i) =>
      link.position.equals(poses[i].position) && link.quaternion.equals(poses[i].rotation)))
  }
})
}

test('GBX XLT renders both native Y belts in black while the runways stay aluminum', async () => {
  const model = await loadModel('gigabot-x-xlt')
  const rails = model.getObjectByName('NativeYRails')
  assert.equal(rails.parent.name, 'Frame')
  assert.equal(rails.userData.sourceParts.filter(part => part.startsWith('[10067] ')).length, 2)
  const belts = rails.children.find(mesh => mesh.userData.name === 'Black drive belts')
  assert.ok(belts?.isMesh)
  assert.ok(Math.max(...belts.material.color.toArray()) < 0.02)
  assert.equal(belts.material.metalness, 0)
  const middle = new Box3().setFromObject(belts, true).getCenter(new Vector3()).z
  const sides = [new Box3(), new Box3()]
  const point = new Vector3(), positions = belts.geometry.attributes.position
  for (let i = 0; i < positions.count; i++) {
    point.fromBufferAttribute(positions, i).applyMatrix4(belts.matrixWorld)
    sides[point.z < middle ? 0 : 1].expandByPoint(point)
  }
  assert.ok(sides[1].min.z - sides[0].max.z > 0.7, 'the belts sit on opposite runways')
  for (const side of sides) {
    const size = side.getSize(new Vector3())
    assert.ok(size.x > 0.93 && size.y < 0.03 && size.z < 0.01,
      'each black belt runs the full length without recoloring its runway')
  }
  const aluminum = rails.children.find(mesh => mesh.userData.name === 'Satin aluminum')
  assert.ok(aluminum.material.color.r > 0.5)
})

test('XLT Y-chain adaptation translates unscaled Regular links and mounts together to the native datum', async () => {
  const [regular, model] = await Promise.all([loadModel('gigabot-x'), loadModel('gigabot-x-xlt')])
  const sourceBounds = regular.getObjectByName('Carriage').userData.mountReferenceBounds
  const targetBounds = model.getObjectByName('Carriage').userData.mountReferenceBounds
  const delta = new Vector3(...[0, 1, 2].map(i =>
    (targetBounds[i] + targetBounds[i + 3] - sourceBounds[i] - sourceBounds[i + 3]) / 2))
  for (const name of ['ChainY', 'ChainYFixedMount', 'ChainYMovingMount', 'NativeYChainStart']) {
    const source = regular.getObjectByName(name), target = model.getObjectByName(name)
    assert.deepEqual(target.children.map(snapshot), source.children.map(snapshot), 'original geometry and finishes are preserved')
    assert.ok(target.position.distanceTo(source.position.clone().add(delta)) < 1e-10)
    assert.ok(target.scale.equals(source.scale))
    assert.ok(target.quaternion.equals(source.quaternion))
    assert.match(target.userData.adaptation, /Approximate XLT placement.*unverified/)
    const sourceBox = new Box3().setFromObject(source, true), targetBox = new Box3().setFromObject(target, true)
    assert.ok(targetBox.min.distanceTo(sourceBox.min.clone().add(delta)) < 1e-8)
    assert.ok(targetBox.max.distanceTo(sourceBox.max.clone().add(delta)) < 1e-8)
  }
})

test('approximate TBX uses the native GBX X bridge, stock supports and direct arm connection', async () => {
  const [regular, model] = await Promise.all([loadModel('gigabot-x'), loadModel('terabot-x')])
  model.updateMatrixWorld(true)
  regular.updateMatrixWorld(true)
  assert.match(model.userData.mounting, /Approximate TBX.*not a native TBX assembly/)
  assert.deepEqual(model.userData.cableChains, ['ChainX', 'ChainY', 'ChainZ'],
    'declare all adapted chains so the viewer validates and animates the complete set')
  const delta = new Box3().setFromObject(model.getObjectByName('GBXBackplate'), true).getCenter(new Vector3())
    .sub(new Box3().setFromObject(regular.getObjectByName('GBXBackplate'), true).getCenter(new Vector3()))
  const headSupport = model.getObjectByName('ToolheadChainSupport')
  assert.equal(headSupport?.parent.name, 'GBXToolhead')
  assert.match(headSupport.userData.adaptation, /Approximate TBX/)
  const armMesh = group => group.children.find(node => node.userData.name === 'Black polycarbonate')
  const actual = new Box3().setFromObject(armMesh(headSupport), true)
  const expected = new Box3().setFromObject(armMesh(regular.getObjectByName('ToolheadChainSupport')), true)
  assert.ok(actual.min.distanceTo(expected.min.clone().add(delta)) < 0.000002)
  assert.ok(actual.max.distanceTo(expected.max.clone().add(delta)) < 0.000002)
  assert.deepEqual(headSupport.userData.sourceParts, regular.getObjectByName('ToolheadChainSupport').userData.sourceParts)
  assert.equal(model.getObjectByName('ChainXArmMount'), undefined, 'no duplicate arm-side chain end bracket')
  assert.equal(model.getObjectByName('TBXChainConnector'), undefined, 'no outboard connector')
  assert.equal(model.getObjectByName('TBXChainSupports'), undefined, 'no custom or stacked supports')
  const moving = model.getObjectByName('ChainXMovingMount')
  assert.equal(moving.parent.name, 'Carriage')
  assert.equal(moving.userData.sourceParts.filter(part => part.includes('GBX CC Mounting Bracket Top')).length, 1)
  for (const name of ['ToolheadChainSupport', 'ChainXMovingMount', 'RailSlider', 'CarriageDrive']) {
    const target = model.getObjectByName(name), source = regular.getObjectByName(name)
    if (name !== 'CarriageDrive') assert.deepEqual(target.userData.sourceParts, source.userData.sourceParts)
    const targetBox = new Box3().setFromObject(target, true), sourceBox = new Box3().setFromObject(source, true)
    assert.ok(targetBox.min.distanceTo(sourceBox.min.clone().add(delta)) < 0.000002,
      `${name} keeps the native GBX toolhead-aligned placement`)
    assert.ok(targetBox.max.distanceTo(sourceBox.max.clone().add(delta)) < 0.000002)
  }
  const chain = model.getObjectByName('ChainX')
  const bridge = model.getObjectByName('NativeXBridge')
  const fixed = model.getObjectByName('ChainXFixedMount')
  assert.equal(bridge.parent.name, 'Gantry')
  assert.equal(fixed.parent.name, 'Gantry')
  assert.equal(bridge.userData.sourceParts.filter(part => part.startsWith('[11350] ')).length, 4,
    'the same four stock GBX supports, each used once')
  for (const prefix of ['[11396]', '[11691]', '[11369]', '[11340]', '[11403]', '[10192]', '[11494]']) {
    assert.ok(bridge.userData.sourceParts.some(part => part.startsWith(prefix)), prefix)
  }
  const beamBounds = bridge.userData.beamBounds, guideBounds = bridge.userData.guideBounds
  assert.ok(Math.abs(beamBounds[3] - beamBounds[0] - 0.0392) < 0.000002)
  assert.ok(Math.abs(beamBounds[4] - beamBounds[1] - 0.060) < 0.000002)
  assert.ok(Math.abs(beamBounds[5] - beamBounds[2] - 1.20913398) < 0.000002)
  assert.deepEqual(model.getObjectByName('Gantry').children.map(node => node.name).sort(),
    ['Carriage', 'ChainX', 'ChainXFixedMount', 'NativeXBridge', 'NativeYSlides', 'ChainYMovingMount'].sort(),
    'the old fused Terabot X beam, guide, motor and belt are replaced, not hidden underneath')
  const ySlides = model.getObjectByName('NativeYSlides')
  assert.equal(ySlides.userData.sourceParts.length, 16)
  assert.equal(ySlides.userData.sourceParts.filter(part => part.startsWith('[11339] ')).length, 4)
  assert.equal(ySlides.userData.sourceParts.filter(part => part.startsWith('[11367_11368] ')).length, 4)
  const sliderBounds = new Box3().setFromObject(model.getObjectByName('RailSlider'), true)
  for (const x of [0, 0.9]) {
    assert.ok(sliderBounds.min.z + x >= guideBounds[2] && sliderBounds.max.z + x <= guideBounds[5],
      'both native GBX X-bearing blocks remain within the adapted guide over 900 mm')
  }
  const sourceChain = new Box3().setFromObject(regular.getObjectByName('ChainX'), true)
  const chainBox = new Box3().setFromObject(chain, true)
  assert.ok(Math.abs(chainBox.min.x - sourceChain.min.x - delta.x) < 0.000002,
    'X chain uses the native lateral datum, not an outboard offset')
  const fixedBox = new Box3().setFromObject(fixed, true)
  assert.ok(Math.abs(fixedBox.min.y - model.getObjectByName('Gantry').position.y -
    chain.userData.supportDeckY) < 0.000002)
  const yChain = model.getObjectByName('ChainY')
  assert.equal(yChain.parent.name, 'Frame')
  for (const [name, parent] of [
    ['ChainYFixedMount', 'Frame'], ['NativeYChainStart', 'Frame'], ['ChainYMovingMount', 'Gantry'],
  ]) {
    const mount = model.getObjectByName(name)
    assert.equal(mount.parent.name, parent)
    assert.equal(mount.userData.source, 'GBX Reg. Assembly.STEP')
    assert.match(mount.userData.adaptation, /Approximate TBX/)
    assert.deepEqual(new Box3().setFromObject(mount, true).getSize(new Vector3()).toArray()
      .map(value => Math.round(value * 1e5)), new Box3().setFromObject(regular.getObjectByName(name), true)
      .getSize(new Vector3()).toArray().map(value => Math.round(value * 1e5)))
  }
  const start = model.getObjectByName('NativeYChainStart')
  assert.ok(start.userData.sourceParts[0].startsWith('[11345] '))
  const startBox = new Box3().setFromObject(start, true)
  const post = yChain.userData.startPostBounds
  assert.ok(startBox.intersectsBox(new Box3(new Vector3(...post.slice(0, 3)), new Vector3(...post.slice(3)))
    .expandByScalar(0.000002)),
    'uncut stock start support reaches the retained corner post')
  assert.ok(startBox.max.x >= post[0] && startBox.min.x <= post[3])
  const movingY = new Box3().setFromObject(model.getObjectByName('ChainYMovingMount'), true)
  const sourceMovingY = new Box3().setFromObject(regular.getObjectByName('ChainYMovingMount'), true)
  assert.ok(Math.abs(movingY.max.y - sourceMovingY.max.y - delta.y) < 0.000002,
    'Y moving bracket uses the native GBX slide/tensioner height')
})

test('TBX native GBX Y runways, four bearings and drives replace the old mechanics across 900 mm', async () => {
  const model = await loadModel('terabot-x')
  const gantry = model.getObjectByName('Gantry'), rails = model.getObjectByName('NativeYRails')
  const slides = model.getObjectByName('NativeYSlides'), core = model.getObjectByName('FrameCore')
  assert.equal(rails.parent.name, 'Frame')
  assert.equal(slides.parent, gantry)
  assert.ok(Math.abs(gantry.position.y - 0.0300015) < 0.000002, 'approved X assembly moves upward rigidly')
  assert.ok(Math.abs(model.userData.gantryLiftMm / 1000 - gantry.position.y) < 1e-10)
  for (const [prefix, count] of [['[11398] ', 2], ['[11693] ', 2], ['[10066] ', 2],
    ['[11051] ', 2], ['[10257] ', 2], ['[11347] ', 4]]) {
    assert.equal(rails.userData.sourceParts.filter(part => part.startsWith(prefix)).length, count, prefix)
  }
  for (const prefix of ['[11565] ', '[11654] ', 'NEMA 23 Stepper ', '[11403] ', '[11681] ', '[10192] ', '[10055] ']) {
    assert.ok(!core.userData.sourceParts.some(part => part.startsWith(prefix)), `old Y part removed: ${prefix}`)
  }
  assert.equal(core.userData.sourceParts.filter(part => part.startsWith('[11577] ')).length, 2,
    'only the two lower frame rails remain; no old upper runways underneath')
  for (const [prefix, count] of [['[11566] ', 4], ['[11579] ', 6], ['[11668] ', 2], ['[11889] ', 4]]) {
    assert.equal(core.userData.sourceParts.filter(part => part.startsWith(prefix)).length, count, prefix)
  }
  assert.deepEqual(model.getObjectByName('FrameBelts').userData.sourceParts,
    ['Reconstructed Left Z belt', 'Reconstructed Right Z belt'], 'old Y belts are removed without removing Z belts')
  assert.deepEqual(Object.keys(model.userData.motorPositions).sort(), ['x', 'y-left', 'y-right'])
  for (const bounds of rails.userData.runwayBounds) {
    assert.ok(Math.abs(bounds[4] - bounds[1] - 0.04) < 0.000002)
    assert.ok(Math.abs(bounds[5] - bounds[2] - 0.04) < 0.000002)
    assert.ok(Math.abs(bounds[3] - bounds[0] - 1.144397) < 0.000002)
  }
  model.updateMatrixWorld(true)
  const ray = new Raycaster()
  for (const guide of rails.userData.guideBounds) {
    for (const x of [-0.75, -0.35, 0.025]) {
      ray.set(new Vector3(x, guide[4] + 0.001, (guide[2] + guide[5]) / 2), new Vector3(0, -1, 0))
      const hit = ray.intersectObject(rails, true)[0]
      assert.ok(hit && Math.abs(hit.point.y - guide[4]) < 0.00002, 'actual guide surface matches the native height')
    }
  }
  const fixed = new Box3().setFromObject(rails, true), rest = new Box3().setFromObject(slides, true)
  for (const y of [0, -0.45, -0.9]) {
    gantry.position.x = y
    model.updateMatrixWorld(true)
    assert.ok(new Box3().setFromObject(rails, true).min.distanceTo(fixed.min) < 1e-10)
    assert.ok(new Box3().setFromObject(slides, true).min.distanceTo(rest.min.clone().add(new Vector3(y, 0, 0))) < 1e-8)
    for (const block of slides.userData.blockBounds) {
      const guide = rails.userData.guideBounds.find(bounds =>
        Math.abs((bounds[2] + bounds[5] - block[2] - block[5]) / 2) < 0.02)
      assert.ok(guide && block[0] + y >= guide[0] && block[3] + y <= guide[3],
        'both blocks on each side remain on their guide at the preview limits')
    }
  }
})

for (const [name, count, sourceCount, axis, direction] of [
  ['ChainX', 61, 41, 2, 1], ['ChainY', 64, 50, 0, -1],
]) {
test(`approximate TBX ${name} retains unscaled GBX links and smooth, anchored articulation over all 900 mm`, async () => {
  const [regular, model] = await Promise.all([loadModel('gigabot-x'), loadModel('terabot-x')])
  const chain = model.getObjectByName(name)
  assert.equal(chain.children.length, count)
  assert.equal(chain.userData.sourceLinks, sourceCount)
  assert.equal(chain.parent.name, name === 'ChainX' ? 'Gantry' : 'Frame')
  model.updateMatrixWorld(true)
  const sourceSizes = regular.getObjectByName(name).children.map(link =>
    new Box3().setFromObject(link, true).getSize(new Vector3()))
  const links = chain.children
  for (const link of links) {
    const size = new Box3().setFromObject(link, true).getSize(new Vector3())
    assert.ok(sourceSizes.some(source => source.distanceTo(size) < 0.000002), 'native link dimensions unchanged')
  }
  const rest = links.map(link => chain.worldToLocal(new Box3().setFromObject(link, true).getCenter(new Vector3())))
  const pivots = rest.map((point, i) => links[i].worldToLocal(chain.localToWorld(point.clone())))
  const poses = links.map(link => ({ position: link.position.clone(), rotation: link.quaternion.clone() }))
  const lengths = rest.slice(1).map((point, i) => point.distanceTo(rest[i]))
  const previousRotations = links.map(link => link.quaternion.clone())
  const movingMount = model.getObjectByName(`${name}MovingMount`)
  const fixedMount = model.getObjectByName(`${name}FixedMount`)
  const fixedRest = new Box3().setFromObject(fixedMount, true)
  const mountRest = new Box3().setFromObject(movingMount, true)
  const endToMount = rest.at(-1).clone().sub(mountRest.getCenter(new Vector3()))
  assert.ok(new Box3().setFromObject(links.at(-1), true).intersectsBox(mountRest),
    'terminal link overlaps the end-bracket attachment')
  const move = createCadCableChain(chain)
  let previous = rest
  for (let mm = 0; mm <= 900; mm++) {
    const offset = new Vector3().setComponent(axis, direction * mm / 1000)
    move(offset)
    model.updateMatrixWorld(true)
    const points = links.map((link, i) => chain.worldToLocal(link.localToWorld(pivots[i].clone())))
    assert.ok(points[0].distanceTo(rest[0]) < 1e-8, `X=${mm}: fixed anchor`)
    assert.ok(points.at(-1).distanceTo(rest.at(-1).clone().add(offset)) < 1e-8, `X=${mm}: moving anchor`)
    const edges = points.slice(1).map((point, i) => point.clone().sub(points[i]))
    edges.forEach((edge, i) => {
      assert.ok(Math.abs(edge.length() - lengths[i]) < 0.000001, `X=${mm}: link pitch`)
      if (i) assert.ok(edge.angleTo(edges[i - 1]) < Math.PI / 5, `X=${mm}: bend below 36 degrees`)
    })
    points.forEach((point, i) => {
      assert.ok(point.distanceTo(previous[i]) < 0.0015, `X=${mm}: no position jumps`)
      assert.ok(links[i].quaternion.angleTo(previousRotations[i]) < 0.1, `X=${mm}: no hinge flips`)
      previousRotations[i].copy(links[i].quaternion)
    })
    if (mm % 100 === 0) {
      if (name === 'ChainX') {
        model.getObjectByName('Carriage').position.z = mm / 1000
      } else {
        model.getObjectByName('Gantry').position.x = -mm / 1000
      }
      model.updateMatrixWorld(true)
      const mount = new Box3().setFromObject(movingMount, true)
      assert.ok(mount.min.distanceTo(mountRest.min.clone().add(offset)) < 1e-8)
      assert.ok(points.at(-1).clone().sub(mount.getCenter(new Vector3())).distanceTo(endToMount) < 1e-8,
        `X=${mm}: chain end follows its carriage bracket`)
      assert.ok(new Box3().setFromObject(fixedMount, true).min.distanceTo(fixedRest.min) < 1e-8,
        'fixed bracket remains with its supporting frame/gantry')
    }
    previous = points
  }
  move(new Vector3())
  assert.ok(links.every((link, i) =>
    link.position.equals(poses[i].position) && link.quaternion.equals(poses[i].rotation)))
})
}

for (const variant of ['regular', 'xlt']) {
  test(`native ${variant} GBX keeps its front assembly fading without fading the new Y guides`, async () => {
    const model = await loadModel(variant === 'xlt' ? 'gigabot-x-xlt' : 'gigabot-x')
    model.rotation.y = Math.PI / 2
    model.scale.setScalar(1000)
    model.updateMatrixWorld(true)
    const front = model.getObjectByName('FrontObstruction')
    const rails = model.getObjectByName('NativeYRails')
    const fade = createFrontBarFade(model)
    const camera = new PerspectiveCamera()
    const target = new Box3().setFromObject(front, true).getCenter(new Vector3())
    camera.position.copy(target).add(new Vector3(0, 0, 500))
    target.z -= 100
    fade.update(camera, target, 0, true)
    const overlays = []
    front.traverse(node => { if (node.name.endsWith('front crossbar')) overlays.push(node) })
    assert.ok(overlays.length >= 3)
    assert.ok(overlays.every(mesh => mesh.material.opacity < 0.006))
    rails.traverse(node => { if (node.isMesh) assert.equal(node.material.opacity, 1) })
    fade.dispose()
  })
}
