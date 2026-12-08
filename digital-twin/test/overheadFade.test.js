import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { createOverheadFade } from '../src/lib/overheadFade.js'

function fixture() {
  const root = new Group(), gantry = new Group(), carriage = new Group()
  const rail = new Mesh(new BoxGeometry(800, 40, 50), new MeshStandardMaterial())
  rail.position.y = 400
  const head = new Mesh(new BoxGeometry(80, 100, 80), rail.material)
  head.position.y = 370
  const blades = new Mesh(new BoxGeometry(20, 20, 2),
    new MeshStandardMaterial({ transparent: true, opacity: 0.6, depthWrite: false }))
  blades.position.set(0, 370, 45)
  carriage.add(head, blades)
  gantry.add(rail, carriage)
  const bed = new Mesh(new BoxGeometry(600, 5, 600), rail.material)
  root.add(gantry, bed)
  const originals = [rail.material, head.material, blades.material, bed.material]
  const raycast = head.raycast
  const fade = createOverheadFade(gantry, bed)
  const camera = new PerspectiveCamera()
  camera.position.set(0, 1000, 0)
  let calls = [], copies = [], width = 640, height = 480
  const renderer = {
    autoClear: true,
    getDrawingBufferSize: size => size.set(width, height),
    copyFramebufferToTexture: texture => copies.push(texture),
    render(scene) { calls.push({ scene, visible: gantry.visible, autoClear: this.autoClear }) },
  }
  const render = () => {
    calls = []
    copies = []
    fade.render(renderer, root, camera)
    return { calls, copies, opacity: calls.length === 1 ? 1 : calls[2].scene.material.uniforms.fadeOpacity.value }
  }
  return { root, gantry, rail, head, blades, bed, originals, raycast, fade, camera,
    renderer, render, resize: (w, h) => { width = w; height = h } }
}

test('overhead build views fade the bridge, preserve fan opacity, and restore materials and picking', () => {
  const { rail, head, blades, bed, originals, raycast, fade, camera, render } = fixture()
  assert.equal(rail.material, head.material, 'shared finishes stay shared within the gantry')
  assert.equal(rail.material, bed.material, 'shared finishes do not need modification')
  const target = new Vector3()
  assert.equal(fade.update(camera, target, 0, true), false)
  assert.ok(Math.abs(render().opacity - 0.005) < 1e-10)
  assert.equal(rail.material.transparent, false, 'solid CAD stays in the opaque depth-tested pass')
  assert.equal(rail.material.depthWrite, true)
  assert.equal(bed.material.opacity, 1)
  assert.equal(bed.material.transparent, false)
  assert.equal(blades.material.opacity, 0.6, 'fan transition opacity is not overwritten')
  blades.material.opacity = 0.2
  fade.update(camera, target, 16, true)
  assert.equal(blades.material.opacity, 0.2)
  assert.ok(Math.abs(render().opacity - 0.005) < 1e-10, 'fan changes do not undo or compound fading')
  const raycaster = new Raycaster(camera.position.clone(), new Vector3(0, -1, 0))
  assert.equal(raycaster.intersectObject(head).length, 0)

  camera.position.set(0, 100, 1000)
  fade.update(camera, target, 32, true)
  assert.equal(render().opacity, 1)
  assert.equal(rail.material.transparent, false)
  assert.equal(rail.material.depthWrite, true)
  assert.equal(blades.material.transparent, true)
  assert.equal(blades.material.depthWrite, false)
  head.updateWorldMatrix(true, false)
  assert.ok(raycaster.intersectObject(head).length > 0)

  fade.dispose()
  assert.deepEqual([rail.material, head.material, blades.material, bed.material], originals)
  assert.equal(head.raycast, raycast)
})

test('fade follows the current bed and gantry, protects toolhead inspection, and settles quickly', () => {
  const { root, gantry, bed, fade, camera, render } = fixture()
  root.position.set(700, -100, 500)
  root.scale.setScalar(1.5)
  camera.position.set(700, 1050, 500)
  const target = new Vector3(700, -100, 500)
  camera.position.z = 3000
  fade.update(camera, target, 0)
  assert.equal(render().opacity, 1)
  camera.position.z = 500
  assert.equal(fade.update(camera, target, 1000), true)
  let animating
  for (let now = 1016; now <= 2600; now += 16) {
    animating = fade.update(camera, target, now)
    if (now === 1160) assert.ok(render().opacity < 0.05)
  }
  assert.equal(animating, false, 'render scheduling can sleep after settling')
  assert.ok(Math.abs(render().opacity - 0.005) < 1e-10)

  fade.update(camera, new Vector3(700, 500, 500), 2700, true)
  assert.equal(render().opacity, 1, 'focusing on the toolhead keeps it visible')
  fade.update(camera, new Vector3(2000, -100, 500), 2800, true)
  assert.equal(render().opacity, 1, 'looking away from the build area stays solid')
  bed.position.x = 1000
  fade.update(camera, target, 2900, true)
  assert.equal(render().opacity, 1, 'bed transforms are not cached')
  bed.position.x = 0
  gantry.position.y = -600
  fade.update(camera, target, 3000, true)
  assert.equal(render().opacity, 1, 'assembly below the focus stays solid')
  fade.dispose()
})

test('only close overhead views fade, without changing material occlusion throughout an orbit', () => {
  const { gantry, rail, blades, fade, camera, render } = fixture()
  const target = new Vector3()
  for (const [distance, opacity] of [[1200, 1], [800, 1], [700, 0.5025], [600, 0.005], [200, 0.005]]) {
    camera.position.set(0, 420 + distance, 0)
    fade.update(camera, target, 0, true)
    assert.ok(Math.abs(render().opacity - opacity) < 1e-10, `opacity at ${distance} mm from assembly`)
  }
  const version = rail.material.version
  for (let elevation = 0.5; elevation <= 1; elevation += 0.025) {
    camera.position.set(0, 700 * elevation, 700 * Math.sqrt(1 - elevation ** 2))
    fade.update(camera, target, 0, true)
    gantry.traverse(mesh => {
      if (mesh.isMesh && mesh !== blades) {
        assert.equal(mesh.material.transparent, false)
        assert.equal(mesh.material.depthWrite, true, 'occlusion does not change as fading begins')
      }
    })
  }
  assert.equal(rail.material.version, version, 'orbiting does not switch shader/render passes')
  fade.dispose()
})

test('whole-image blending preserves draw state, resizes its capture, and disposes resources', () => {
  const { root, gantry, fade, camera, renderer, render, resize } = fixture()
  fade.update(camera, new Vector3(), 0, true)
  const first = render()
  assert.deepEqual(first.calls.map(call => call.visible), [true, false, true])
  assert.deepEqual(first.calls.map(call => call.autoClear), [true, true, false])
  assert.equal(first.calls[0].scene, root)
  assert.equal(first.calls[1].scene, root)
  const material = first.calls[2].scene.material
  assert.equal(material.uniforms.capturedFrame.value, first.copies[0])
  assert.equal(first.copies.length, 1)
  assert.equal(renderer.autoClear, true)
  assert.equal(gantry.visible, true)

  let disposed = 0
  first.copies[0].addEventListener('dispose', () => disposed++)
  material.addEventListener('dispose', () => disposed++)
  first.calls[2].scene.geometry.addEventListener('dispose', () => disposed++)
  resize(800, 600)
  const second = render()
  assert.equal(disposed, 1, 'old framebuffer is freed when the drawing buffer changes')
  assert.notEqual(second.copies[0], first.copies[0])
  assert.deepEqual(second.copies[0].image, { width: 800, height: 600 })
  second.copies[0].addEventListener('dispose', () => disposed++)
  fade.dispose()
  assert.equal(disposed, 4)
})

test('a failed background pass restores gantry visibility and renderer state', () => {
  const { gantry, fade, camera, renderer, render } = fixture()
  fade.update(camera, new Vector3(), 0, true)
  renderer.autoClear = false
  renderer.render = () => {
    if (!gantry.visible) throw new Error('render failed')
  }
  assert.throws(render, /render failed/)
  assert.equal(gantry.visible, true)
  assert.equal(renderer.autoClear, false)
  fade.dispose()
})

test('missing moving assembly or build surface leaves custom CAD untouched', () => {
  for (const [gantry, surface] of [[null, new Mesh()], [new Group(), null]]) {
    const fade = createOverheadFade(gantry, surface)
    assert.equal(fade.update(new PerspectiveCamera(), new Vector3(), 0), false)
    let drawn = false
    fade.render({ render() { drawn = true } }, new Group(), new PerspectiveCamera())
    assert.equal(drawn, true)
    fade.dispose()
  }
})
