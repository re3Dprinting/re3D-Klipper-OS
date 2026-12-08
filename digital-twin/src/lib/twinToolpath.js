import * as THREE from 'three'
import { indexPrintMoves, readPrintMove } from './printMoveStore.js'

export const printLayerColors = [
  { id: 'earlier', label: 'Earlier layers', color: '#7c8288' },
  { id: 'current', label: 'Current layer', color: '#c5292d' },
]
const earlierColor = new THREE.Color(printLayerColors[0].color)
const currentColor = new THREE.Color(printLayerColors[1].color)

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

export function cadPrintProgramError(program, nozzleCount, maxHeight) {
  if (!Number.isFinite(maxHeight) || maxHeight <= 0) return 'CAD preview Z clearance is unavailable.'
  const unsupported = tool => !Number.isInteger(tool) || tool < 0 || tool >= nozzleCount
  if (program.tools ? program.tools.some(unsupported) : program.moves.some(move => unsupported(move.tool))) {
    return `This CAD preview supports ${nozzleCount} tool only (T0). The file uses an unsupported tool.`
  }
  if (!program.bounds || program.bounds.min.z < 0 || program.bounds.max.z > maxHeight) {
    return `G-code exceeds the CAD preview Z clearance (0–${Math.floor(maxHeight)} mm).`
  }
  return ''
}

export function createPrintToolpath(program) {
  const { moves } = program
  const index = program.toolpathIndex ?? indexPrintMoves(moves)
  const { deposited, moveIndices } = index

  const group = new THREE.Group()
  const geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 6)
  const material = new THREE.MeshStandardMaterial({ roughness: 0.75 })
  const total = deposited[moves.length]
  // Small jobs fit in one draw. Large jobs can cull entire sections and draw
  // subpixel finished beads as lines at their exact 3D endpoints.
  const useDistanceDetail = total > 32768
  const chunks = index.chunks.map(chunk => ({ ...chunk, beads: null, lines: null,
    bounds: new THREE.Box3(), maxWidth: 0, distant: false }))
  const layers = index.layers
  const lineMaterial = useDistanceDetail ? new THREE.LineBasicMaterial({ vertexColors: true }) : null
  const bounds = new THREE.Box3(new THREE.Vector3(...index.min), new THREE.Vector3(...index.max))

  function chunkIndex(index) {
    let low = 0, high = chunks.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (chunks[mid].offset <= index) low = mid
      else high = mid - 1
    }
    return low
  }

  function buildChunk(chunk) {
    const { capacity } = chunk
    const beads = new THREE.InstancedMesh(geometry, material, capacity)
    beads.count = 0
    beads.visible = false
    beads.raycast = () => {}
    group.add(beads)
    chunk.beads = beads
    if (useDistanceDetail) {
      const lines = new THREE.BufferGeometry()
      lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 6), 3))
      lines.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(capacity * 6), 3, true).setUsage(THREE.DynamicDrawUsage))
      lines.setDrawRange(0, 0)
      chunk.lines = new THREE.LineSegments(lines, lineMaterial)
      chunk.lines.visible = false
      chunk.lines.raycast = () => {}
      group.add(chunk.lines)
    }
    for (let local = 0; local < capacity; local++) {
      const move = readPrintMove(moves, moveIndices[chunk.offset + local])
      place(beads, local, move, 1)
      const tint = chunk.layer === highlightedLayer ? currentColor : earlierColor
      beads.setColorAt(local, tint)
      chunk.bounds.expandByPoint(start).expandByPoint(end)
      chunk.maxWidth = Math.max(chunk.maxWidth, move.width || 0.8, move.height || 0.3)
      if (chunk.lines) {
        const { position, color } = chunk.lines.geometry.attributes
        start.toArray(position.array, local * 6)
        end.toArray(position.array, local * 6 + 3)
        color.setXYZ(local * 2, tint.r, tint.g, tint.b)
        color.setXYZ(local * 2 + 1, tint.r, tint.g, tint.b)
      }
    }
    beads.instanceColor?.setUsage(THREE.DynamicDrawUsage)
    beads.boundingSphere = chunk.bounds.expandByScalar(chunk.maxWidth / 2).getBoundingSphere(new THREE.Sphere())
    if (chunk.lines) chunk.lines.geometry.boundingSphere = beads.boundingSphere
    setChunkCount(chunk)
  }
  const tip = new THREE.InstancedMesh(geometry, material, 1)
  tip.name = 'Active extrusion'
  tip.frustumCulled = false
  tip.visible = false
  tip.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(tip)
  const direction = new THREE.Vector3(), across = new THREE.Vector3(), up = new THREE.Vector3()
  const start = new THREE.Vector3(), end = new THREE.Vector3(), scale = new THREE.Vector3()
  const matrix = new THREE.Matrix4()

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
  }

  tip.count = 0
  let lastVisible = -1, previousMove = -1, previousProgress = -1, highlightedLayer = -1
  let visibleCount = 0, nextToBuild = 0
  if (!useDistanceDetail) {
    buildChunk(chunks[0])
    // Keep the existing small-job ordering: finished beads followed by tip.
    group.remove(tip)
    group.add(tip)
  }
  function showChunk(chunk) {
    if (!chunk.beads) return
    chunk.beads.visible = chunk.beads.count > 0 && !chunk.distant
    if (chunk.lines) chunk.lines.visible = chunk.beads.count > 0 && chunk.distant
  }

  function setChunkCount(chunk) {
    if (!chunk.beads) return
    chunk.beads.count = Math.max(0, Math.min(visibleCount - chunk.offset, chunk.capacity))
    if (chunk.lines) chunk.lines.geometry.setDrawRange(0, chunk.beads.count * 2)
    showChunk(chunk)
  }

  function colorLayer(layer, color) {
    const range = layers.get(layer)
    if (!range) return
    for (let index = range.start; index < range.end;) {
      const chunk = chunks[chunkIndex(index)]
      const local = index - chunk.offset
      const count = Math.min(range.end - index, chunk.capacity - local)
      if (!chunk.beads) {
        index += count
        continue
      }
      const lineColors = chunk.lines?.geometry.attributes.color
      for (let i = local; i < local + count; i++) {
        chunk.beads.setColorAt(i, color)
        if (lineColors) {
          lineColors.setXYZ(i * 2, color.r, color.g, color.b)
          lineColors.setXYZ(i * 2 + 1, color.r, color.g, color.b)
        }
      }
      chunk.beads.instanceColor.addUpdateRange(local * 3, count * 3)
      chunk.beads.instanceColor.needsUpdate = true
      if (lineColors) {
        lineColors.addUpdateRange(local * 6, count * 6)
        lineColors.needsUpdate = true
      }
      index += count
    }
  }

  function reveal(sample) {
    const { moveIndex, progress } = sample
    if (previousMove === moveIndex && progress === previousProgress) return
    previousMove = moveIndex
    previousProgress = progress
    const move = readPrintMove(moves, moveIndex)
    const layer = move.extruding && progress === 0
      ? (readPrintMove(moves, moveIndex - 1)?.layer ?? -1) : (move.layer ?? 0)
    if (layer !== highlightedLayer) {
      colorLayer(highlightedLayer, earlierColor)
      colorLayer(layer, currentColor)
      highlightedLayer = layer
    }
    const count = progress >= 1 ? deposited[moveIndex + 1] : deposited[moveIndex]
    visibleCount = count
    const last = count ? chunkIndex(count - 1) : -1
    const lower = Math.max(0, Math.min(last, lastVisible))
    for (let i = lower; i <= Math.max(last, lastVisible); i++) {
      const chunk = chunks[i]
      setChunkCount(chunk)
    }
    lastVisible = last
    tip.count = move.extruding && progress > 0 && progress < 1 ? 1 : 0
    tip.visible = tip.count > 0
    if (tip.count) {
      place(tip, 0, move, progress)
      tip.setColorAt(0, currentColor)
      tip.instanceMatrix.needsUpdate = true
      tip.instanceColor.needsUpdate = true
    }
  }

  const modelView = new THREE.Matrix4()
  function updateView(camera, heightPx, inspectPrint = false) {
    if (!useDistanceDetail || lastVisible < 0) return false
    // Joining mid-print or seeking builds history across frames instead of
    // allocating millions of future beads in one main-thread task.
    const deadline = performance.now() + 4
    if (!chunks[lastVisible].beads) buildChunk(chunks[lastVisible])
    while (nextToBuild <= lastVisible && performance.now() < deadline) {
      if (!chunks[nextToBuild].beads) buildChunk(chunks[nextToBuild])
      nextToBuild++
    }
    const building = nextToBuild <= lastVisible
    if (!(heightPx > 0)) return building
    group.updateWorldMatrix(true, false)
    modelView.multiplyMatrices(camera.matrixWorldInverse, group.matrixWorld)
    const scale = group.matrixWorld.getMaxScaleOnAxis()
    const projection = camera.projectionMatrix.elements[5] * heightPx * scale / 2
    const m = modelView.elements
    for (let i = 0; i <= lastVisible; i++) {
      const chunk = chunks[i]
      if (!chunk.beads) continue
      const {center, radius} = chunk.beads.boundingSphere
      const depth = -(m[2] * center.x + m[6] * center.y + m[10] * center.z + m[14])
      const nearest = camera.isPerspectiveCamera ? Math.max(camera.near, depth - radius * scale) : 1
      // Use the widest bead and nearest point in the chunk, so zoomed-in
      // geometry stays dimensional. Hysteresis avoids flicker while orbiting.
      const detailedLayer = inspectPrint && chunk.layer === highlightedLayer
      const threshold = detailedLayer ? (chunk.distant ? 0.45 : 0.35)
        : inspectPrint ? (chunk.distant ? 2.5 : 2) : (chunk.distant ? 1.25 : 1)
      const distant = chunk.maxWidth * projection / nearest < threshold
      if (distant !== chunk.distant) {
        chunk.distant = distant
        showChunk(chunk)
      }
    }
    return building
  }

  function dispose() {
    group.removeFromParent()
    for (const chunk of chunks) {
      chunk.beads?.dispose()
      chunk.lines?.geometry.dispose()
    }
    lineMaterial?.dispose()
    tip.dispose()
    geometry.dispose()
    material.dispose()
  }
  return { group, bounds, reveal, updateView, dispose }
}
