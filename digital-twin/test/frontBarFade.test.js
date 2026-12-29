import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, BoxGeometry, Group, Mesh, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createFrontBarFade } from '../src/lib/frontBarFade.js'

test('only the front bar assembly fades for an obstructed close-up and restores cleanly', async () => {
  const file = await readFile(new URL('../public/cad/gigabot-4-regular.glb', import.meta.url))
  const { scene: model } = await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const frame = model.getObjectByName('Frame')
  const originals = frame.children.filter(node => node.isMesh).map(mesh =>
    ({ mesh, geometry: mesh.geometry, material: mesh.material }))
  const fade = createFrontBarFade(model)
  const extracted = originals.filter(({ mesh, geometry }) => mesh.geometry !== geometry)
  assert.equal(extracted.length, 3)
  const overlays = extracted.map(({ mesh }) => mesh.children.find(node => node.name.endsWith('front crossbar')))
  for (const [i, { mesh, geometry, material }] of extracted.entries()) {
    const overlay = overlays[i]
    assert.equal(mesh.material, material)
    assert.notEqual(overlay.material, material)
    assert.equal(mesh.geometry.attributes.position, geometry.attributes.position)
    assert.equal(mesh.geometry.index.count + overlay.geometry.index.count, geometry.index.count)
    const combined = [...mesh.geometry.index.array, ...overlay.geometry.index.array].sort((a, b) => a - b)
    assert.deepEqual(combined, [...geometry.index.array].sort((a, b) => a - b))
    const cornerRanges = mesh.userData.name === 'Satin aluminum' ? [[284796, 288615], [288615, 290655]]
      : mesh.userData.name === 'Matte black branding' ? [[0, 2355]] : []
    if (cornerRanges.length) {
      const faded = new Set(overlay.geometry.index.array), solid = new Set(mesh.geometry.index.array)
      for (const [start, end] of cornerRanges) {
        for (let i = start; i < end; i++) {
          const vertex = geometry.index.getX(i)
          assert.ok(faded.has(vertex) && !solid.has(vertex), 'both front plates and their logo detail fade completely')
        }
      }
    }
  }
  const world = (x, y = 0.392, z = -0.415) => model.localToWorld(new Vector3(x, y, z))
  const camera = new PerspectiveCamera()
  const target = world(-0.25)
  camera.position.copy(world(-1.7))
  assert.equal(fade.update(camera, target, 0), false)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1 && !mesh.material.transparent))
  const front = Math.min(...overlays.map(mesh => mesh.geometry.boundingBox.min.x))
  for (const [distance, min, max] of [
    [0.81, 1, 1], [0.79, 0.98, 0.999], [0.7, 0.5, 0.51], [0.6, 0.005, 0.006],
  ]) {
    camera.position.copy(world(front - distance))
    fade.update(camera, target, 100, true)
    assert.ok(overlays.every(mesh => mesh.material.opacity >= min && mesh.material.opacity <= max),
      `opacity at ${distance * 1000} mm from the bar`)
  }
  camera.position.copy(world(-1.7))
  fade.update(camera, target, 200, true)
  camera.position.copy(world(-0.57))
  const raycaster = new Raycaster(camera.position, target.clone().sub(camera.position).normalize())
  assert.ok(raycaster.intersectObjects(overlays).length > 0)
  assert.equal(fade.update(camera, target, 1000), true)
  let animating
  for (let now = 1016; now <= 2600; now += 16) {
    animating = fade.update(camera, target, now)
    if (now === 1160) assert.ok(overlays.every(mesh => mesh.material.opacity < 0.05),
      'bar becomes almost invisible within 160 ms')
  }
  assert.equal(animating, false, 'fading sleeps after settling')
  assert.ok(overlays.every(mesh => mesh.material.opacity <= 0.006 &&
    mesh.material.transparent && !mesh.material.depthWrite))
  assert.equal(raycaster.intersectObjects(overlays).length, 0, 'ghost does not block hover picking')
  assert.ok(extracted.every(({ material }) => material.opacity === 1 && !material.transparent))

  // Nearby but above the bar, or focusing in front of it, must remain solid.
  camera.position.copy(world(-0.57, 0.6))
  assert.equal(fade.update(camera, world(-0.25, 0.6), 3000, true), false)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1 && mesh.material.depthWrite))
  camera.position.copy(world(-0.57))
  fade.update(camera, world(-0.53), 3100, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1))
  camera.position.copy(world(-0.35))
  fade.update(camera, target, 3200, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1), 'bar behind camera stays solid')
  camera.position.copy(world(-0.455))
  fade.update(camera, target, 3300, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity <= 0.006), 'inside bar is unobstructed immediately with reduced motion')
  camera.position.copy(world(-1.7))
  for (let now = 3400; now <= 5000; now += 16) animating = fade.update(camera, target, now)
  assert.equal(animating, false)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1 && !mesh.material.transparent && mesh.material.depthWrite))

  let disposedMaterials = 0
  for (const mesh of overlays) mesh.material.addEventListener('dispose', () => disposedMaterials++)
  fade.dispose()
  assert.equal(disposedMaterials, 3)
  for (const { mesh, geometry, material } of originals) {
    assert.equal(mesh.geometry, geometry)
    assert.equal(mesh.material, material)
    assert.ok(!mesh.children.some(child => child.name.endsWith('front crossbar')))
  }
})

test('Terabot front rail, corner plates and nameplate fade on approach without fading its frame', async () => {
  const file = await readFile(new URL('../public/cad/terabot.glb', import.meta.url))
  const { scene: model } = await new GLTFLoader().parseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), '')
  const front = model.getObjectByName('FrontObstruction')
  assert.equal(front?.parent.name, 'Frame')
  const bounds = new Box3().setFromObject(front, true)
  assert.ok(Math.abs(bounds.min.x + 0.958347) < 1e-6)
  assert.ok(Math.abs(bounds.max.x + 0.913584) < 1e-6)
  assert.ok(Math.abs(bounds.getSize(new Vector3()).y - 0.2032) < 0.00002, 'includes both lower corner plates')
  assert.ok(Math.abs(bounds.getSize(new Vector3()).z - 1.230435) < 1e-6, 'includes the full-width rail')
  const sources = front.children.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material }))
  assert.deepEqual(sources.map(({ mesh }) => mesh.userData.name).sort(), ['Matte black branding', 'Satin aluminum'])
  const frameMeshes = model.getObjectByName('Frame').children.filter(node => node.isMesh)
  const frameGeometry = frameMeshes.map(mesh => mesh.geometry)
  model.rotation.y = Math.PI / 2
  model.scale.setScalar(1000)
  model.updateMatrixWorld(true)
  const world = (x, y = 0.635) => model.localToWorld(new Vector3(x, y, 0.493))
  const camera = new PerspectiveCamera()
  const target = world(-0.8)
  const fade = createFrontBarFade(model)
  const overlays = sources.map(({ mesh, geometry }) => {
    const overlay = mesh.children.find(node => node.name.endsWith('front crossbar'))
    assert.ok(overlay)
    assert.equal(mesh.geometry.index.count, 0, 'all faces of the obstruction fade')
    assert.deepEqual(overlay.geometry.index.array, geometry.index.array)
    return overlay
  })
  for (const [distance, min, max] of [
    [0.81, 1, 1], [0.79, 0.98, 0.999], [0.7, 0.5, 0.51], [0.6, 0.005, 0.006],
  ]) {
    camera.position.copy(world(bounds.min.x - distance))
    fade.update(camera, target, 0, true)
    assert.ok(overlays.every(mesh => mesh.material.opacity >= min && mesh.material.opacity <= max),
      `Terabot opacity at ${distance * 1000} mm from the front assembly`)
  }
  const raycaster = new Raycaster(camera.position, target.clone().sub(camera.position).normalize())
  assert.equal(raycaster.intersectObjects(overlays).length, 0, 'transparent bar does not block picking')
  frameMeshes.forEach((mesh, i) => {
    assert.equal(mesh.geometry, frameGeometry[i])
    assert.equal(mesh.material.opacity, 1)
  })
  camera.position.copy(world(-1.5, 0.9))
  fade.update(camera, world(-0.8, 0.9), 100, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1), 'unobstructed close-up stays solid')
  camera.position.copy(world(bounds.min.x - 0.6))
  fade.update(camera, target, 200, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 0.005 && !mesh.material.depthWrite))
  camera.position.copy(world(-1.9))
  fade.update(camera, target, 300, true)
  assert.ok(overlays.every(mesh => mesh.material.opacity === 1 && mesh.material.depthWrite))
  fade.dispose()
  sources.forEach(({ mesh, geometry, material }) => {
    assert.equal(mesh.geometry, geometry)
    assert.equal(mesh.material, material)
    assert.equal(mesh.children.length, 0)
  })
})

test('custom CAD without the verified front bar topology is left untouched', () => {
  const model = new Group(), frame = new Group()
  frame.name = 'Frame'
  const mesh = new Mesh(new BoxGeometry())
  mesh.userData.name = 'Satin aluminum'
  const original = mesh.geometry
  frame.add(mesh)
  model.add(frame)
  const fade = createFrontBarFade(model)
  assert.equal(fade.update(new PerspectiveCamera(), new Vector3(), 0), false)
  fade.dispose()
  assert.equal(mesh.geometry, original)
  assert.equal(mesh.children.length, 0)
})
