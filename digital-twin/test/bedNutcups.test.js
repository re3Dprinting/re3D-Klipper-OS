import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Group, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createBedNutcups } from '../src/lib/bedNutcups.js'
import { createFrontBarFade } from '../src/lib/frontBarFade.js'

for (const variant of ['regular', 'xlt']) {
  test(`${variant} nutcups follow only the bed, preserve all other frame triangles, and restore cleanly`, async () => {
    const file = await readFile(new URL(`../public/cad/gigabot-4-${variant}.glb`, import.meta.url))
    const { scene: model } = await new GLTFLoader().parseAsync(
      file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
    model.rotation.y = Math.PI / 2
    model.scale.setScalar(1000)
    model.updateMatrixWorld(true)
    const frame = model.getObjectByName('Frame')
    const bed = model.getObjectByName('Bed')
    const gantry = model.getObjectByName('Gantry')
    const housing = frame.children.find(mesh => mesh.userData.name === 'Satin aluminum')
    const original = housing.geometry
    const fade = createFrontBarFade(model)
    const afterFade = housing.geometry
    const nutcups = createBedNutcups(model)
    assert.equal(nutcups.group?.parent, bed)
    assert.equal(nutcups.group.children.length, 2)
    const positions = afterFade.attributes.position
    const removed = new Set()
    nutcups.group.children.forEach(mesh => {
      assert.equal(mesh.geometry.index.count, 4302)
      const first = new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 0)
      let start = -1
      for (let i = 0; i < positions.count; i++) {
        if (first.equals(new Vector3().fromBufferAttribute(positions, i))) { start = i; break }
      }
      assert.ok(start >= 0)
      for (const index of mesh.geometry.index.array) removed.add(start + index)
    })
    assert.deepEqual([...housing.geometry.index.array],
      [...afterFade.index.array].filter(index => !removed.has(index)))
    assert.equal(housing.geometry.attributes.position, positions)
    const center = mesh => new Box3().setFromObject(mesh, true).getCenter(new Vector3())
    const rest = nutcups.group.children.map(center)
    const fixed = housing.localToWorld(new Vector3().fromBufferAttribute(positions, 0))
    for (const offset of [-0.05, -0.3, 0.2, 0]) {
      bed.position.y = offset
      gantry.position.x = 0.1
      model.updateMatrixWorld(true)
      nutcups.group.children.forEach((mesh, i) => {
        assert.ok(center(mesh).distanceTo(rest[i].clone().add(new Vector3(0, offset * 1000, 0))) < 1e-6)
        assert.ok(mesh.getWorldQuaternion(mesh.quaternion.clone()).angleTo(model.quaternion) < 1e-6)
      })
      assert.ok(housing.localToWorld(new Vector3().fromBufferAttribute(positions, 0)).distanceTo(fixed) < 1e-8)
    }
    nutcups.dispose()
    assert.equal(housing.geometry, afterFade)
    assert.equal(nutcups.group.parent, null)
    fade.dispose()
    assert.equal(housing.geometry, original)
  })
}

test('unsupported CAD is left intact', () => {
  const model = new Group()
  assert.equal(createBedNutcups(model).group, null)
  assert.equal(model.children.length, 0)
})
