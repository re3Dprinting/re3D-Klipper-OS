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
  if (deposited[moves.length] > 32768) return createLargePrintToolpath(program, index)
  const group = new THREE.Group()
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const tipGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 6)
  const material = new THREE.MeshLambertMaterial()
  const total = deposited[moves.length]
  const beads = new THREE.InstancedMesh(geometry, material, total)
  const tip = new THREE.InstancedMesh(tipGeometry, material, 1)
  const place = createBeadPlacer()
  for (let i = 0; i < total; i++) {
    place(beads, i, readPrintMove(moves, moveIndices[i]), 1)
    beads.setColorAt(i, earlierColor)
  }
  beads.instanceColor?.setUsage(THREE.DynamicDrawUsage)
  beads.computeBoundingSphere()
  beads.count = 0
  tip.name = 'Active extrusion'
  tip.count = 0
  tip.visible = false
  tip.frustumCulled = false
  tip.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(beads, tip)
  const bounds = new THREE.Box3(new THREE.Vector3(...index.min), new THREE.Vector3(...index.max))
  let highlightedLayer = -1, previousMove = -1, previousProgress = -1

  function colorLayer(layer, color) {
    const range = index.layers.get(layer)
    if (!range) return
    for (let i = range.start; i < range.end; i++) beads.setColorAt(i, color)
    beads.instanceColor.addUpdateRange(range.start * 3, (range.end - range.start) * 3)
    beads.instanceColor.needsUpdate = true
  }

  function reveal(sample) {
    const { moveIndex, progress } = sample
    if (previousMove === moveIndex && previousProgress === progress) return
    previousMove = moveIndex
    previousProgress = progress
    const move = readPrintMove(moves, moveIndex)
    const layer = highlightedPrintLayer(moves, move, moveIndex, progress)
    if (layer !== highlightedLayer) {
      colorLayer(highlightedLayer, earlierColor)
      colorLayer(layer, currentColor)
      highlightedLayer = layer
    }
    beads.count = progress >= 1 ? deposited[moveIndex + 1] : deposited[moveIndex]
    tip.count = move.extruding && progress > 0 && progress < 1 ? 1 : 0
    tip.visible = tip.count > 0
    if (tip.count) {
      place(tip, 0, move, progress)
      tip.setColorAt(0, currentColor)
      tip.instanceMatrix.needsUpdate = true
      tip.instanceColor.needsUpdate = true
    }
  }

  function dispose() {
    group.removeFromParent()
    beads.dispose()
    tip.dispose()
    geometry.dispose()
    tipGeometry.dispose()
    material.dispose()
  }
  return { group, bounds, reveal, updateView: () => false, dispose }
}

function highlightedPrintLayer(moves, move, moveIndex, progress) {
  return move.extruding && progress === 0
    ? (readPrintMove(moves, moveIndex - 1)?.layer ?? -1) : (move.layer ?? 0)
}

function createBeadPlacer() {
  const direction = new THREE.Vector3(), across = new THREE.Vector3(), up = new THREE.Vector3()
  const start = new THREE.Vector3(), end = new THREE.Vector3(), scale = new THREE.Vector3()
  const matrix = new THREE.Matrix4()
  return (mesh, index, move, fraction) => {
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
}

function createLargePrintToolpath(program, index) {
  const { moves } = program
  const { deposited, moveIndices, layers } = index
  const total = deposited[moves.length], chunkSize = 16384
  const group = new THREE.Group()
  const bounds = new THREE.Box3(new THREE.Vector3(...index.min), new THREE.Vector3(...index.max))
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const tipGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 6)
  const redMaterial = new THREE.MeshLambertMaterial({ color: currentColor })
  const grayMaterial = new THREE.MeshLambertMaterial({ color: earlierColor })
  const tip = new THREE.InstancedMesh(tipGeometry, redMaterial, 1)
  tip.name = 'Active extrusion'
  tip.count = 0
  tip.visible = false
  tip.frustumCulled = false
  tip.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  group.add(tip)
  const place = createBeadPlacer()
  const chunks = Array.from({ length: Math.ceil(total / chunkSize) }, (_, i) => ({
    offset: i * chunkSize, capacity: Math.min(chunkSize, total - i * chunkSize),
    mesh: null, ranges: null,
  }))
  let red = null, highlightedLayer = -1, grayEnd = 0, visibleCount = 0
  let previousMove = -1, previousProgress = -1, nextToBuild = 0, building = null

  function showChunk(chunk) {
    if (!chunk.mesh) return
    const count = Math.max(0, Math.min(chunk.capacity, grayEnd - chunk.offset))
    chunk.mesh.visible = count > 0
    chunk.mesh.userData.visibleSourceSegments = count
    if (chunk.mesh.isInstancedMesh) chunk.mesh.count = count
    else {
      const end = count === chunk.capacity ? chunk.mesh.geometry.index.count
        : (chunk.ranges.get(highlightedLayer)?.indexStart ?? 0)
      chunk.mesh.geometry.setDrawRange(0, end)
    }
  }

  function* buildChunk(chunk) {
    const sourceIndices = moveIndices.subarray(chunk.offset, chunk.offset + chunk.capacity)
    const read = i => readPrintMove(moves, sourceIndices[i])
    const result = yield* buildPrintSurface(read, sourceIndices, true)
    if (result) {
      chunk.mesh = new THREE.Mesh(result.geometry, grayMaterial)
      chunk.ranges = result.layerRanges
      chunk.mesh.userData.surfaceSegments = result.surfaceSegments
    } else {
      const mesh = new THREE.InstancedMesh(geometry, grayMaterial, chunk.capacity)
      for (let i = 0; i < sourceIndices.length; i++) {
        if (i % 512 === 0) yield
        place(mesh, i, read(i), 1)
      }
      mesh.computeBoundingSphere()
      chunk.mesh = mesh
    }
    chunk.mesh.name = 'Gray print history'
    chunk.mesh.userData.sourceSegments = chunk.capacity
    chunk.mesh.raycast = () => {}
    group.add(chunk.mesh)
    showChunk(chunk)
  }

  function reveal(sample) {
    const { moveIndex, progress } = sample
    if (previousMove === moveIndex && previousProgress === progress) return
    previousMove = moveIndex
    previousProgress = progress
    const move = readPrintMove(moves, moveIndex)
    const layer = highlightedPrintLayer(moves, move, moveIndex, progress)
    if (layer !== highlightedLayer) {
      if (red) { group.remove(red); red.dispose(); red = null }
      highlightedLayer = layer
      const range = layers.get(layer)
      grayEnd = range?.start ?? 0
      if (range) {
        red = new THREE.InstancedMesh(geometry, redMaterial, range.end - range.start)
        red.name = 'Current print layer'
        red.raycast = () => {}
        for (let i = range.start; i < range.end; i++) {
          place(red, i - range.start, readPrintMove(moves, moveIndices[i]), 1)
        }
        red.computeBoundingSphere()
        group.add(red)
      }
      for (const chunk of chunks) showChunk(chunk)
    }
    visibleCount = progress >= 1 ? deposited[moveIndex + 1] : deposited[moveIndex]
    if (red) {
      const range = layers.get(layer)
      red.count = Math.max(0, Math.min(visibleCount - range.start, range.end - range.start))
      red.visible = red.count > 0
    }
    tip.count = move.extruding && progress > 0 && progress < 1 ? 1 : 0
    tip.visible = tip.count > 0
    if (tip.count) {
      place(tip, 0, move, progress)
      tip.instanceMatrix.needsUpdate = true
    }
  }

  function updateView() {
    const deadline = performance.now() + 4
    const last = Math.ceil(grayEnd / chunkSize) - 1
    while (nextToBuild <= last && performance.now() < deadline) {
      building ??= buildChunk(chunks[nextToBuild])
      if (building.next().done) {
        building = null
        nextToBuild++
      }
    }
    return nextToBuild <= last
  }

  function dispose() {
    building = null
    group.removeFromParent()
    red?.dispose()
    for (const chunk of chunks) {
      if (chunk.mesh?.isInstancedMesh) chunk.mesh.dispose()
      else chunk.mesh?.geometry.dispose()
    }
    tip.dispose()
    geometry.dispose()
    tipGeometry.dispose()
    grayMaterial.dispose()
    redMaterial.dispose()
  }
  return { group, bounds, reveal, updateView, dispose }
}

function simplifySurface(points, tolerance) {
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const pending = [[0, points.length - 1]]
  while (pending.length) {
    const [first, last] = pending.pop()
    const a = points[first], b = points[last]
    const dx = b.x - a.x, dy = b.y - a.y
    const lengthSq = dx * dx + dy * dy
    let furthest = -1, distanceSq = tolerance * tolerance
    for (let i = first + 1; i < last; i++) {
      const point = points[i]
      const t = lengthSq ? Math.max(0, Math.min(1,
        ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq)) : 0
      const error = (point.x - a.x - t * dx) ** 2 + (point.y - a.y - t * dy) ** 2
      if (error > distanceSq) { furthest = i; distanceSq = error }
    }
    if (furthest >= 0) {
      keep[furthest] = 1
      pending.push([first, furthest], [furthest, last])
    }
  }
  return points.filter((_, i) => keep[i])
}

export function createPrintSurface(moves, moveIndices, coarse = false) {
  const build = buildPrintSurface(i => moves[i], moveIndices, coarse)
  let step = build.next()
  while (!step.done) step = build.next()
  return step.value
}

function* buildPrintSurface(read, moveIndices, coarse) {
  const positions = [], normals = [], indices = []
  const layerRanges = new Map()
  let run = [], previous = null, previousIndex = -2
  let width, height, layer, feature, surfaceSegments = 0
  function vertex(x, y, z, nx, ny, nz) {
    const index = positions.length / 3
    positions.push(x, y, z)
    normals.push(Math.round(nx * 127), Math.round(ny * 127), Math.round(nz * 127), 0)
    return index
  }
  function quad(a, b, c, d) { indices.push(a, b, c, a, c, d) }
  function flush() {
    if (run.length < 2) return
    const closed = run[0].x === run.at(-1).x && run[0].y === run.at(-1).y
    const bulk = feature === 'infill' || feature === 'support'
    const tolerance = !coarse ? Math.min(0.1, width / 8)
      : bulk ? Math.min(1, width * 2) : Math.min(0.2, width / 3)
    const points = simplifySurface(run, tolerance)
    const count = points.length
    surfaceSegments += count - 1
    const start = positions.length / 3, indexStart = indices.length
    const directions = points.slice(1).map((point, i) => {
      const dx = point.x - points[i].x, dz = points[i].y - point.y
      const length = Math.hypot(dx, dz)
      return { x: dx / length, z: dz / length }
    })
    for (let i = 0; i < count; i++) {
      const a = directions[i - 1] ?? (closed ? directions.at(-1) : directions[0])
      const b = directions[i] ?? (closed ? directions[0] : directions.at(-1))
      const denominator = Math.max(0.5, 1 + a.x * b.x + a.z * b.z)
      const mx = -(a.z + b.z) / denominator, mz = (a.x + b.x) / denominator
      const normalLength = Math.hypot(mx, mz)
      const nx = normalLength ? mx / normalLength : -b.z
      const nz = normalLength ? mz / normalLength : b.x
      const point = points[i], x = point.x, z = -point.y
      const low = point.z - height, high = point.z
      const ox = mx * width / 2, oz = mz * width / 2
      vertex(x - ox, low, z - oz, -nx, 0, -nz)
      vertex(x - ox, high, z - oz, -nx, 0, -nz)
      vertex(x + ox, low, z + oz, nx, 0, nz)
      vertex(x + ox, high, z + oz, nx, 0, nz)
      vertex(x - ox, high, z - oz, 0, 1, 0)
      vertex(x + ox, high, z + oz, 0, 1, 0)
      vertex(x - ox, low, z - oz, 0, -1, 0)
      vertex(x + ox, low, z + oz, 0, -1, 0)
      if (i) {
        const p = start + (i - 1) * 8, n = start + i * 8
        quad(p, p + 1, n + 1, n)
        quad(p + 2, n + 2, n + 3, p + 3)
        quad(p + 4, p + 5, n + 5, n + 4)
        quad(p + 6, n + 6, n + 7, p + 7)
      }
    }
    if (!closed) {
      for (const [i, sign, direction] of [[0, -1, directions[0]], [count - 1, 1, directions.at(-1)]]) {
        const base = start + i * 8
        const corners = sign < 0 ? [0, 2, 3, 1] : [0, 1, 3, 2]
        const cap = corners.map(offset => {
          const at = (base + offset) * 3
          return vertex(positions[at], positions[at + 1], positions[at + 2],
            direction.x * sign, 0, direction.z * sign)
        })
        quad(...cap)
      }
    }
    if (!layerRanges.has(layer)) layerRanges.set(layer, { start, end: start, indexStart })
    layerRanges.get(layer).end = positions.length / 3
    layerRanges.get(layer).indexEnd = indices.length
  }
  for (let i = 0; i < moveIndices.length; i++) {
    if (i % 512 === 0) yield
    const move = read(i)
    const w = move.width || 0.8, h = move.height || 0.3
    if (move.start.z !== move.end.z ||
        Math.hypot(move.end.x - move.start.x, move.end.y - move.start.y) < 1e-9) return null
    let contiguous = previous && moveIndices[i] === previousIndex + 1 &&
      move.start.x === previous.end.x && move.start.y === previous.end.y &&
      move.start.z === previous.end.z &&
      Math.abs(w - width) <= (coarse ? Math.min(0.1, width / 10) : Math.min(0.001, width / 1000)) &&
      h === height && (move.layer ?? 0) === layer && move.tool === previous.tool && move.feature === feature
    if (contiguous) {
      const ax = previous.end.x - previous.start.x, ay = previous.end.y - previous.start.y
      const bx = move.end.x - move.start.x, by = move.end.y - move.start.y
      contiguous = ax * bx + ay * by >= -0.5 * Math.hypot(ax, ay) * Math.hypot(bx, by)
    }
    if (!contiguous) {
      flush()
      run = [move.start]
      width = w; height = h; layer = move.layer ?? 0; feature = move.feature
    }
    run.push(move.end)
    previous = move
    previousIndex = moveIndices[i]
  }
  flush()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  // Four-byte alignment keeps packed normals in a native GPU vertex format.
  geometry.setAttribute('normal', new THREE.Int8BufferAttribute(normals, 4, true))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  return { geometry, layerRanges, sourceSegments: moveIndices.length, surfaceSegments }
}
