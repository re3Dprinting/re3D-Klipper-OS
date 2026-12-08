import { Box3, BufferAttribute, BufferGeometry, MathUtils, Mesh, Ray, Sphere, Vector3 } from 'three'

// Complete solids/faces from the shipped, finish-batched GB4 export, including
// the two front corner plates, branding, and bar-mounted covers.
const parts = [
  { name: 'Satin aluminum', vertices: 331468, indices: 863586,
    ranges: [[275964, 276324], [284796, 295047], [396915, 420366]] },
  { name: 'Black polycarbonate', vertices: 19470, indices: 51084, ranges: [[9492, 14460]] },
  { name: 'Matte black branding', vertices: 2258, indices: 6060, ranges: [[0, 6060]] },
]
const region = new Box3(new Vector3(-0.4695, 0.2694, -0.841), new Vector3(-0.428, 0.4146, 0.010))

export function createFrontBarFade(model) {
  const frame = model?.children.find(node => node.name === 'Frame')
  const point = new Vector3()
  const explicit = frame?.children.find(node => node.name === 'FrontObstruction')
  const sources = explicit ? [] : parts.map(part => {
    const mesh = frame?.children.find(node => (node.userData.name ?? node.name) === part.name)
    const geometry = mesh?.geometry
    if (!mesh?.material?.isMaterial || geometry?.index?.count !== part.indices ||
        geometry.attributes.position?.count !== part.vertices) return null
    for (const [start, end] of part.ranges) {
      for (let i = start; i < end; i++) {
        point.fromBufferAttribute(geometry.attributes.position, geometry.index.getX(i))
        if (!region.containsPoint(point)) return null
      }
    }
    return { mesh, geometry, ranges: part.ranges }
  })
  explicit?.traverse(mesh => {
    if (mesh.isMesh && mesh.geometry?.index && mesh.material?.isMaterial) {
      sources.push({ mesh, geometry: mesh.geometry, ranges: [[0, mesh.geometry.index.count]] })
    }
  })
  if (!sources.length || sources.some(source => !source)) return { update: () => false, dispose() {} }

  const pieces = sources.map(({ mesh, geometry, ranges }) => {
    const indices = geometry.index.array
    const count = ranges.reduce((sum, [start, end]) => sum + end - start, 0)
    const removed = new indices.constructor(count), kept = new indices.constructor(indices.length - count)
    let read = 0, written = 0, extracted = 0
    for (const [start, end] of ranges) {
      kept.set(indices.subarray(read, start), written)
      written += start - read
      removed.set(indices.subarray(start, end), extracted)
      extracted += end - start
      read = end
    }
    kept.set(indices.subarray(read), written)
    const stationary = new BufferGeometry(), fading = new BufferGeometry()
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      stationary.setAttribute(name, attribute)
      fading.setAttribute(name, attribute)
    }
    stationary.setIndex(new BufferAttribute(kept, 1))
    fading.setIndex(new BufferAttribute(removed, 1))
    fading.boundingBox = new Box3()
    for (const index of removed) fading.boundingBox.expandByPoint(point.fromBufferAttribute(geometry.attributes.position, index))
    fading.boundingSphere = fading.boundingBox.getBoundingSphere(new Sphere())
    const material = mesh.material.clone()
    const overlay = new Mesh(fading, material)
    overlay.name = `${mesh.userData.name ?? mesh.name} front crossbar`
    overlay.raycast = (raycaster, intersections) => {
      if (material.opacity >= 0.5) Mesh.prototype.raycast.call(overlay, raycaster, intersections)
    }
    mesh.geometry = stationary
    mesh.add(overlay)
    return { mesh, geometry, stationary, overlay, material }
  })
  const bounds = new Box3(), worldBounds = new Box3(), obstruction = new Box3()
  const direction = new Vector3(), hit = new Vector3(), ray = new Ray()
  let opacity = 1, previousTime = null
  return {
    update(camera, target, now, reducedMotion = false) {
      bounds.makeEmpty()
      for (const { overlay } of pieces) {
        overlay.updateWorldMatrix(true, false)
        bounds.union(worldBounds.copy(overlay.geometry.boundingBox).applyMatrix4(overlay.matrixWorld))
      }
      const distance = camera.position.distanceTo(target)
      direction.subVectors(target, camera.position).normalize()
      ray.set(camera.position, direction)
      // Include a small focus margin so the bar fades before covering the
      // gears/nozzles immediately around the orbit target, not just its center.
      obstruction.copy(bounds).expandByScalar(35)
      const blocking = obstruction.containsPoint(camera.position) ||
        (ray.intersectBox(obstruction, hit) && camera.position.distanceTo(hit) < distance)
      const desired = blocking ? MathUtils.lerp(0.005, 1,
        MathUtils.smoothstep(bounds.distanceToPoint(camera.position), 600, 800)) : 1
      const elapsed = previousTime === null ? 0 : MathUtils.clamp((now - previousTime) / 1000, 0, 0.05)
      opacity = reducedMotion ? desired : MathUtils.damp(opacity, desired, 22, elapsed)
      if (Math.abs(opacity - desired) < 0.001) opacity = desired
      for (const { material } of pieces) {
        const transparent = opacity < 1
        if (material.transparent !== transparent) {
          material.transparent = transparent
          material.depthWrite = !transparent
          material.needsUpdate = true
        }
        material.opacity = opacity
      }
      const animating = opacity !== desired
      previousTime = animating ? now : null
      return animating
    },
    dispose() {
      for (const { mesh, geometry, stationary, overlay, material } of pieces) {
        mesh.remove(overlay)
        mesh.geometry = geometry
        stationary.dispose()
        overlay.geometry.dispose()
        material.dispose()
      }
    },
  }
}
