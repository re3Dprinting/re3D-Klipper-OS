import * as THREE from 'three'

// All toolpath geometry lives in millimeters in a frame fixed to the plate.
// Printer X is scene +X, printer Y is scene -Z, and layer height is scene +Y.
export function createPlateFrame(bed, frontLeftWorld) {
  const frame = new THREE.Group()
  frame.position.copy(frontLeftWorld)
  frame.updateMatrixWorld()
  bed.attach(frame)
  return frame
}

export function cadPrintPose(position, tool, frame, nozzles) {
  // World anchors were measured at the imported neutral pose, in millimeters.
  const nozzle = nozzles[tool] ?? nozzles[0]
  return {
    x: frame.x + position.x - nozzle.x,
    y: nozzle.z - frame.z + position.y,
    z: position.z - (nozzle.y - frame.y),
  }
}

export function createPrintToolpath(program) {
  const { moves } = program
  const deposited = new Uint32Array(moves.length + 1)
  for (let i = 0; i < moves.length; i++) {
    deposited[i + 1] = deposited[i] + (moves[i].extruding ? 1 : 0)
  }

  const group = new THREE.Group()
  const geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 6)
  const material = new THREE.MeshStandardMaterial({ roughness: 0.75 })
  const total = deposited[moves.length]
  // Small jobs fit in one draw. Large jobs can cull entire sections and draw
  // subpixel finished beads as lines at their exact 3D endpoints.
  const useDistanceDetail = total > 32768
  const chunkSize = useDistanceDetail ? 4096 : Math.max(total, 1)
  const chunks = []
  const lineMaterial = useDistanceDetail ? new THREE.LineBasicMaterial({ vertexColors: true }) : null
  for (let offset = 0; offset < Math.max(total, 1); offset += chunkSize) {
    const capacity = Math.min(chunkSize, total - offset)
    const beads = new THREE.InstancedMesh(geometry, material, capacity)
    beads.count = 0
    beads.visible = false
    group.add(beads)
    const chunk = { beads, capacity, lines: null, bounds: new THREE.Box3(), maxWidth: 0, distant: false }
    if (useDistanceDetail) {
      const lines = new THREE.BufferGeometry()
      lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 6), 3))
      lines.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(capacity * 6), 3, true))
      lines.setDrawRange(0, 0)
      chunk.lines = new THREE.LineSegments(lines, lineMaterial)
      chunk.lines.visible = false
      group.add(chunk.lines)
    }
    chunks.push(chunk)
  }
  const tip = new THREE.InstancedMesh(geometry, material, 1)
  const colors = ['#ffba35', '#32c2e0'].map(color => new THREE.Color(color))
  tip.frustumCulled = false
  tip.visible = false
  tip.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(tip)
  const direction = new THREE.Vector3(), across = new THREE.Vector3(), up = new THREE.Vector3()
  const start = new THREE.Vector3(), end = new THREE.Vector3(), scale = new THREE.Vector3()
  const matrix = new THREE.Matrix4()
  const bounds = new THREE.Box3()

  function place(mesh, index, move, fraction) {
    const height = move.height || 0.3
    start.set(move.start.x, move.start.z - height / 2, -move.start.y)
    end.set(move.end.x, move.end.z - height / 2, -move.end.y)
    direction.subVectors(end, start)
    const length = direction.length()
    direction.normalize()
    across.set(-direction.z, 0, direction.x)
    if (across.lengthSq() < 1e-12) across.set(0, 0, 1)
    else across.normalize()
    up.crossVectors(across, direction)
    matrix.makeBasis(across, direction, up).scale(scale.set(move.width || 0.8, length * fraction, height))
    matrix.setPosition(start.x + (end.x - start.x) * fraction / 2,
      start.y + (end.y - start.y) * fraction / 2, start.z + (end.z - start.z) * fraction / 2)
    mesh.setMatrixAt(index, matrix)
    mesh.setColorAt(index, colors[move.tool % colors.length])
  }

  for (let i = 0; i < moves.length; i++) {
    const move = moves[i]
    if (!move.extruding) continue
    const chunk = chunks[Math.floor(deposited[i] / chunkSize)]
    const local = deposited[i] % chunkSize
    place(chunk.beads, local, move, 1)
    bounds.expandByPoint(start).expandByPoint(end)
    chunk.bounds.expandByPoint(start).expandByPoint(end)
    chunk.maxWidth = Math.max(chunk.maxWidth, move.width || 0.8, move.height || 0.3)
    if (chunk.lines) {
      const {position, color} = chunk.lines.geometry.attributes
      start.toArray(position.array, local * 6)
      end.toArray(position.array, local * 6 + 3)
      const tint = colors[move.tool % colors.length]
      color.setXYZ(local * 2, tint.r, tint.g, tint.b)
      color.setXYZ(local * 2 + 1, tint.r, tint.g, tint.b)
    }
  }
  for (const chunk of chunks) {
    // Include the outer bead surface. Three cannot infer a full bounding
    // sphere from an instance count that starts at zero and grows over time.
    chunk.beads.boundingSphere = chunk.bounds.expandByScalar(chunk.maxWidth / 2).getBoundingSphere(new THREE.Sphere())
    if (chunk.lines) chunk.lines.geometry.boundingSphere = chunk.beads.boundingSphere
  }
  tip.count = 0
  let lastVisible = -1, active = -1, previousMove = -1, previousProgress = -1
  function showChunk(chunk) {
    chunk.beads.visible = chunk.beads.count > 0 && !chunk.distant
    if (chunk.lines) chunk.lines.visible = chunk.beads.count > 0 && chunk.distant
  }

  function reveal(sample) {
    const { moveIndex, progress } = sample
    if (previousMove === moveIndex && progress === previousProgress) return
    previousMove = moveIndex
    previousProgress = progress
    const move = moves[moveIndex]
    const count = progress >= 1 ? deposited[moveIndex + 1] : deposited[moveIndex]
    const last = count ? Math.floor((count - 1) / chunkSize) : -1
    const lower = Math.max(0, Math.min(last, lastVisible))
    for (let i = lower; i <= Math.max(last, lastVisible); i++) {
      const chunk = chunks[i]
      chunk.beads.count = Math.max(0, Math.min(count - i * chunkSize, chunk.capacity))
      if (chunk.lines) chunk.lines.geometry.setDrawRange(0, chunk.beads.count * 2)
      showChunk(chunk)
    }
    lastVisible = last
    active = moveIndex === moves.length - 1 && progress >= 1 ? -1 : Math.floor(deposited[moveIndex] / chunkSize)
    if (chunks[active]?.distant) {
      chunks[active].distant = false
      showChunk(chunks[active])
    }
    tip.count = move.extruding && progress > 0 && progress < 1 ? 1 : 0
    tip.visible = tip.count > 0
    if (tip.count) {
      place(tip, 0, move, progress)
      tip.instanceMatrix.needsUpdate = true
      tip.instanceColor.needsUpdate = true
    }
  }

  const modelView = new THREE.Matrix4()
  function updateView(camera, heightPx) {
    if (!useDistanceDetail || lastVisible < 0 || !(heightPx > 0)) return
    group.updateWorldMatrix(true, false)
    modelView.multiplyMatrices(camera.matrixWorldInverse, group.matrixWorld)
    const scale = group.matrixWorld.getMaxScaleOnAxis()
    const projection = camera.projectionMatrix.elements[5] * heightPx * scale / 2
    const m = modelView.elements
    for (let i = 0; i <= lastVisible; i++) {
      const chunk = chunks[i]
      const {center, radius} = chunk.beads.boundingSphere
      const depth = -(m[2] * center.x + m[6] * center.y + m[10] * center.z + m[14])
      const nearest = camera.isPerspectiveCamera ? Math.max(camera.near, depth - radius * scale) : 1
      // Use the widest bead and nearest point in the chunk, so zoomed-in
      // geometry stays dimensional. Hysteresis avoids flicker while orbiting.
      const distant = i !== active && chunk.maxWidth * projection / nearest < (chunk.distant ? 1.25 : 1)
      if (distant !== chunk.distant) {
        chunk.distant = distant
        showChunk(chunk)
      }
    }
  }

  function dispose() {
    group.removeFromParent()
    for (const chunk of chunks) {
      chunk.beads.dispose()
      chunk.lines?.geometry.dispose()
    }
    lineMaterial?.dispose()
    tip.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { group, bounds, reveal, updateView, dispose }
}
