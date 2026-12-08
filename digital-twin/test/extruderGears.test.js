import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { BoxGeometry, Group, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createExtruderGears } from '../src/lib/extruderGears.js'

test('the original GB4 drive hobs and their set screws feed down independently with fixed shafts', async () => {
  const file = await readFile(new URL('../public/cad/gigabot-4-regular.glb', import.meta.url))
  const gltf = await new GLTFLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
  const carriage = gltf.scene.getObjectByName('Carriage')
  const housing = carriage.children.find(node => node.userData.name === 'Satin aluminum')
  const original = housing.geometry
  const gears = createExtruderGears(carriage)
  const rollers = [0, 1].map(tool => carriage.getObjectByName(`T${tool} drive gear`))
  const marks = [0, 1].map(tool => carriage.getObjectByName(`T${tool} drive rotation mark`))
  for (const [tool, mark] of marks.entries()) {
    assert.equal(mark.parent, rollers[tool])
    assert.equal(rollers[tool].children.length, 1)
    assert.ok(mark.position.x < rollers[tool].geometry.boundingBox.min.x)
    assert.equal(mark.material.color.getHexString(), '000000')
    assert.equal(mark.material.depthTest, true)
    assert.equal(mark.visible, true)
    mark.updateMatrix()
    const position = mark.geometry.attributes.position
    for (let i = 0; i < position.count; i++) {
      const point = new Vector3().fromBufferAttribute(position, i).applyMatrix4(mark.matrix)
      const radius = Math.hypot(point.y, point.z)
      assert.ok(radius > 0.002 && radius < 0.0075, 'paint stays on the face, clear of the hub and rim')
    }
    assert.equal(carriage.getObjectByName(`T${tool} drive direction`), undefined)
  }
  const originalStarts = [76038, 93978]
  let removed = 0
  for (let tool = 0; tool <= 1; tool++) {
    const roller = rollers[tool]
    assert.equal(roller.geometry.index.count, 3 * (1728 + 2 * 348))
    assert.equal(roller.material, housing.material)
    const position = new Vector3(), expected = new Vector3()
    for (let i = 0; i < roller.geometry.index.count; i++) {
      position.fromBufferAttribute(roller.geometry.attributes.position, roller.geometry.index.getX(i))
      position.add(roller.position)
      expected.fromBufferAttribute(original.attributes.position, original.index.getX(originalStarts[tool] + i))
      assert.ok(position.distanceTo(expected) < 1e-8)
    }
    removed += roller.geometry.index.count
  }
  const stationaryIndices = original.index.array.filter((_, i) =>
    originalStarts.every((start, tool) => i < start || i >= start + rollers[tool].geometry.index.count))
  assert.deepEqual(housing.geometry.index.array, stationaryIndices)
  assert.equal(removed + housing.geometry.index.count, original.index.count)
  const fixedCenters = rollers.map(roller => roller.getWorldPosition(new Vector3()))
  const restMarks = marks.map(mark => mark.getWorldPosition(new Vector3()))
  // The measured vertical filament sleeves sit on opposite sides of the
  // shafts. Forward feed must carry the contact patch towards the nozzle.
  const sleeveZ = [-0.472294725, -0.416922725]
  const contacts = rollers.map((roller, i) => new Vector3(0, 0,
    Math.sign(sleeveZ[i] - roller.position.z) * 0.00556))
  gears.setAngles(0.4, 0)
  assert.equal(rollers[0].rotation.x, -0.4)
  assert.equal(rollers[1].rotation.x, 0)
  assert.ok(marks[0].getWorldPosition(new Vector3()).distanceTo(restMarks[0]) > 0.001)
  assert.ok(marks[1].getWorldPosition(new Vector3()).distanceTo(restMarks[1]) < 1e-12)
  gears.setAngles(0.4, 0.4)
  for (const [i, roller] of rollers.entries()) {
    assert.ok(roller.localToWorld(contacts[i].clone()).y < fixedCenters[i].y)
    assert.ok(roller.getWorldPosition(new Vector3()).distanceTo(fixedCenters[i]) < 1e-12)
  }
  gears.setAngles(-0.3, 0.4)
  assert.ok(rollers[0].localToWorld(contacts[0].clone()).y > fixedCenters[0].y)
  assert.equal(rollers[1].rotation.x, 0.4)
  const retractedMark = marks[0].getWorldPosition(new Vector3())
  gears.setAngles(-0.3, 0.4)
  assert.ok(marks[0].getWorldPosition(new Vector3()).distanceTo(retractedMark) < 1e-12)
  assert.ok(marks.every(mark => mark.visible))
  gears.setAngles(0, 0)
  assert.ok(marks.every((mark, i) => mark.getWorldPosition(new Vector3()).distanceTo(restMarks[i]) < 1e-12))
  gears.dispose()
  assert.equal(housing.geometry, original)
  assert.equal(housing.children.length, 0)
})

test('an unrelated carriage remains intact', () => {
  const carriage = new Group(), geometry = new BoxGeometry()
  const mesh = new Mesh(geometry)
  mesh.name = 'Satin aluminum'
  carriage.add(mesh)
  const controller = createExtruderGears(carriage)
  controller.setAngles(1, 2)
  controller.dispose()
  assert.equal(mesh.geometry, geometry)
  assert.equal(mesh.children.length, 0)
})
