import { Box3, FramebufferTexture, MathUtils, ShaderMaterial, Vector2, Vector3 } from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

export function createOverheadFade(gantry, surface) {
  if (!gantry || !surface) return {
    update: () => false,
    render: (renderer, scene, camera) => renderer.render(scene, camera),
    dispose() {},
  }
  const factor = { value: 1 }
  const meshes = []
  gantry.traverse(mesh => {
    if (!mesh.isMesh) return
    const raycast = mesh.raycast
    mesh.raycast = function (raycaster, intersections) {
      if (factor.value >= 0.5) raycast.call(this, raycaster, intersections)
    }
    meshes.push({ mesh, raycast })
  })
  const material = new ShaderMaterial({
    uniforms: { capturedFrame: { value: null }, fadeOpacity: factor },
    vertexShader: `varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: `uniform sampler2D capturedFrame;
      uniform float fadeOpacity;
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(texture2D(capturedFrame, vUv).rgb, fadeOpacity);
      }`,
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  })
  const composite = new FullScreenQuad(material), size = new Vector2()
  let capturedFrame
  const bounds = new Box3(), bed = new Box3(), direction = new Vector3()
  let previousTime = null
  return {
    update(camera, target, now, reducedMotion = false) {
      gantry.updateWorldMatrix(true, true)
      surface.updateWorldMatrix(true, false)
      bounds.setFromObject(gantry)
      bed.setFromObject(surface).expandByScalar(35)
      direction.subVectors(camera.position, target).normalize()
      // Fade the moving bridge over the build area, not an overhead close-up
      // focused on the toolhead itself. The margin includes first-layer views.
      const overPrint = !bounds.isEmpty() && !bed.isEmpty() &&
        target.y < bounds.min.y + 20 && camera.position.y > bounds.min.y + 20 &&
        target.x >= bed.min.x && target.x <= bed.max.x &&
        target.z >= bed.min.z && target.z <= bed.max.z
      const proximity = 1 - MathUtils.smoothstep(bounds.distanceToPoint(camera.position), 600, 800)
      const overhead = MathUtils.smoothstep(direction.y, 0.55, 0.85)
      const desired = overPrint ? MathUtils.lerp(1, 0.005, proximity * overhead) : 1
      const elapsed = previousTime === null ? 0 : MathUtils.clamp((now - previousTime) / 1000, 0, 0.05)
      factor.value = reducedMotion ? desired : MathUtils.damp(factor.value, desired, 22, elapsed)
      if (Math.abs(factor.value - desired) < 0.001) factor.value = desired
      const animating = factor.value !== desired
      previousTime = animating ? now : null
      return animating
    },
    render(renderer, scene, camera) {
      if (factor.value === 1 || !gantry.visible) {
        renderer.render(scene, camera)
        return
      }
      const autoClear = renderer.autoClear, visible = gantry.visible
      try {
        renderer.autoClear = true
        renderer.render(scene, camera)
        renderer.getDrawingBufferSize(size)
        if (!capturedFrame || capturedFrame.image.width !== size.x || capturedFrame.image.height !== size.y) {
          capturedFrame?.dispose()
          capturedFrame = new FramebufferTexture(size.x, size.y)
          material.uniforms.capturedFrame.value = capturedFrame
        }
        // Blend complete, already tone-mapped frames, not individual CAD
        // meshes. This preserves occlusion, antialiasing, and fan-blur opacity.
        renderer.copyFramebufferToTexture(capturedFrame)
        gantry.visible = false
        renderer.render(scene, camera)
        gantry.visible = visible
        renderer.autoClear = false
        composite.render(renderer)
      } finally {
        gantry.visible = visible
        renderer.autoClear = autoClear
      }
    },
    dispose() {
      for (const { mesh, raycast } of meshes) mesh.raycast = raycast
      capturedFrame?.dispose()
      material.dispose()
      composite.dispose()
    },
  }
}
