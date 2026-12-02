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
  const beads = new THREE.InstancedMesh(geometry, material, deposited[moves.length])
  const tip = new THREE.InstancedMesh(geometry, material, 1)
  const colors = ['#ffba35', '#32c2e0'].map(color => new THREE.Color(color))
  beads.frustumCulled = tip.frustumCulled = false
  tip.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(beads, tip)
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
    if (!moves[i].extruding) continue
    place(beads, deposited[i], moves[i], 1)
    bounds.expandByPoint(start).expandByPoint(end)
  }
  beads.count = tip.count = 0

  function reveal(sample) {
    const { moveIndex, progress } = sample
    const move = moves[moveIndex]
    beads.count = progress >= 1 ? deposited[moveIndex + 1] : deposited[moveIndex]
    tip.count = move.extruding && progress > 0 && progress < 1 ? 1 : 0
    if (tip.count) {
      place(tip, 0, move, progress)
      tip.instanceMatrix.needsUpdate = true
      tip.instanceColor.needsUpdate = true
    }
  }

  function dispose() {
    group.removeFromParent()
    beads.dispose()
    tip.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { group, bounds, reveal, dispose }
}
