import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'
import { cadPrintPose, cadPrintProgramError, createPlateFrame, createPrintToolpath, createPrintSurface } from '../src/lib/twinToolpath.js'

function near(a, b) {
  assert.ok(a.distanceTo(b) < 0.00001, `${a.toArray()} != ${b.toArray()}`)
}

test('single-nozzle CAD previews reject unsupported tools and travel beyond reduced Z clearance', () => {
  const valid = parseGcode('G0 Z20 F600\nM83\nG1 X10 E1')
  assert.equal(cadPrintProgramError(valid, 1, 20), '')
  assert.match(cadPrintProgramError(valid, 1, 19.999), /exceeds.*Z clearance/)
  assert.match(cadPrintProgramError(parseGcode('G0 Z-0.01 F600'), 1, 20), /exceeds.*Z clearance/)
  assert.match(cadPrintProgramError(parseGcode('T1\nG0 X10 F600'), 1, 20), /unsupported tool/)
  assert.match(cadPrintProgramError(valid, 1, NaN), /unavailable/)
})

test('seek reveals a partial extrusion, leaves travel gaps and rewinds completed material', () => {
  const program = parseGcode('M83\n;HEIGHT:0.4\nG0 Z0.4 F600\n;TYPE:Outer wall\nG1 X10 E1\nG0 X17\nT1\n;TYPE:Sparse infill\nG1 X27 E1')
  const path = createPrintToolpath(program)
  const [beads, tip] = path.group.children
  const matrix = new THREE.Matrix4()
  const position = (mesh, index, endpoint) => {
    mesh.getMatrixAt(index, matrix)
    return new THREE.Vector3(0, endpoint, 0).applyMatrix4(matrix)
  }
  const sample = (index, fraction) => {
    const move = program.moves[index]
    return samplePlayback(program, move.startTime + (move.endTime - move.startTime) * fraction)
  }

  path.reveal(sample(3, 0.5))
  assert.deepEqual([beads.count, tip.count], [1, 1])
  near(position(tip, 0, -0.5), new THREE.Vector3(17, 0.2, 0))
  near(position(tip, 0, 0.5), new THREE.Vector3(22, 0.2, 0))
  path.reveal(samplePlayback(program, program.duration))
  assert.deepEqual([beads.count, tip.count], [2, 0])
  assert.equal(beads.instanceColor.getX(0), beads.instanceColor.getX(1), 'all tools and features share the current-layer color')
  path.reveal(sample(2, 0.2))
  assert.deepEqual([beads.count, tip.count], [1, 0])
  path.reveal(sample(1, 0.25))
  assert.deepEqual([beads.count, tip.count], [0, 1])
  near(position(tip, 0, 0.5), new THREE.Vector3(2.5, 0.2, 0))
  path.dispose()
})

test('stacked completed layers form continuous flat walls without exceeding bead dimensions', () => {
  const path = createPrintToolpath({
    moves: [0.2, 0.4].map((z, layer) => ({
      start: { x: 0, y: 0, z }, end: { x: 10, y: 0, z },
      extruding: true, layer, width: 0.8, height: 0.2,
    })),
  })
  path.reveal({ moveIndex: 1, progress: 1 })
  const beads = path.group.children[0]
  const walls = Array.from({ length: beads.count }, (_, i) => {
    const wall = new THREE.Mesh(beads.geometry, beads.material)
    wall.matrixAutoUpdate = false
    beads.getMatrixAt(i, wall.matrix)
    wall.updateMatrixWorld(true)
    return wall
  })
  const ray = new THREE.Raycaster()
  for (const height of [0.02, 0.1, 0.18, 0.1999, 0.2001, 0.22, 0.3, 0.38]) {
    ray.set(new THREE.Vector3(5, height, 2), new THREE.Vector3(0, 0, -1))
    const hit = ray.intersectObjects(walls)[0]
    assert.ok(hit, `the wall is filled at ${height} mm`)
    assert.ok(Math.abs(hit.point.z - 0.4) < 0.00001,
      'layer edges have the same flat outer surface as their centers')
  }
  for (const height of [-0.001, 0.401]) {
    ray.set(new THREE.Vector3(5, height, 2), new THREE.Vector3(0, 0, -1))
    assert.equal(ray.intersectObjects(walls).length, 0, 'smoothing does not enlarge layer height')
  }
  path.dispose()
})

test('coordinates stay on the moving CAD bed and meet the selected nozzle in world millimeters', () => {
  const model = new THREE.Group(), bed = new THREE.Group()
  model.scale.setScalar(1000)
  model.rotation.y = Math.PI / 2
  bed.position.set(0.18, 0.12, 0.035)
  model.add(bed)
  model.updateMatrixWorld(true)
  const origin = new THREE.Vector3(-220, 135, 270)
  const nozzles = [new THREE.Vector3(49, 247, -12), new THREE.Vector3(102, 247, -11)]
  const frame = createPlateFrame(bed, origin)
  const point = { x: 29, y: 79, z: 28 }
  const neutralBedY = bed.position.y
  for (const tool of [0, 1]) {
    const pose = cadPrintPose(point, tool, origin, nozzles)
    bed.position.y = neutralBedY - pose.z / 1000
    const bead = frame.localToWorld(new THREE.Vector3(point.x, point.z, -point.y))
    const tip = nozzles[tool].clone().add(new THREE.Vector3(pose.x, 0, -pose.y))
    near(bead, tip)
    near(frame.localToWorld(new THREE.Vector3(0, 0, 0)),
      new THREE.Vector3(origin.x, tip.y - point.z, origin.z))
  }
})

test('large prints keep only the current layer exact while gray history stays coarse at every zoom', () => {
  const moves = Array.from({ length: 32770 }, (_, i) => ({
    start: { x: i % 20, y: 12, z: (Math.floor(i / 8192) + 1) * 0.2 },
    end: { x: i % 20 + 1, y: 12, z: (Math.floor(i / 8192) + 1) * 0.2 },
    extruding: true, tool: i % 2, feature: i % 2 ? 'infill' : 'wall', layer: Math.floor(i / 8192), height: 0.2, width: 0.4,
  }))
  const path = createPrintToolpath({ moves })
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 5000)
  const tip = path.group.getObjectByName('Active extrusion')
  const count = () => path.group.children.filter(mesh => mesh.visible && mesh !== tip)
    .reduce((total, mesh) => total + (mesh.userData.visibleSourceSegments ?? mesh.count), 0)
  const setDistance = distance => {
    camera.position.set(10, 0.1, -12 + distance)
    camera.lookAt(10, 0.1, -12)
    camera.updateMatrixWorld()
    while (path.updateView()) {}
  }

  path.reveal({ moveIndex: 17000, progress: 0.5 })
  setDistance(2000)
  const red = path.group.getObjectByName('Current print layer')
  const surfaces = path.group.children.filter(mesh => mesh.name === 'Gray print history')
  assert.equal(count(), 17000)
  const shadedVolume = () => {
    const visible = path.group.children.filter(mesh => mesh.visible)
    assert.ok(visible.every(mesh => mesh.isMesh && mesh.material.isMeshLambertMaterial &&
      mesh.material.depthTest && mesh.geometry.getAttribute('normal')),
    'every deposited chunk retains lit, depth-tested 3D surfaces rather than unlit centerlines')
  }
  shadedVolume()
  assert.equal(surfaces.filter(mesh => mesh.visible).length, 1)
  assert.ok(surfaces.every(mesh => !mesh.isInstancedMesh),
    'planar gray history allocates no exact instance matrices')
  assert.equal(red.count, 616)
  assert.equal(red.instanceMatrix.count, 8192, 'only one current layer has exact segment buffers')
  assert.ok(surfaces.every(mesh => mesh.geometry.index.count <=
    mesh.userData.sourceSegments * 36), 'separate toolpaths cost no more triangles than full boxes')
  assert.ok(tip.visible)
  assert.equal(tip.material.color.getHexString(), 'c5292d')
  assert.equal(red.material.color.getHexString(), 'c5292d')
  assert.equal(surfaces[0].material.color.getHexString(), '7c8288')
  const matrix = new THREE.Matrix4()
  red.getMatrixAt(0, matrix)
  near(new THREE.Vector3(0, -0.5, 0).applyMatrix4(matrix), new THREE.Vector3(4, 0.5, -12))
  near(new THREE.Vector3(0, 0.5, 0).applyMatrix4(matrix), new THREE.Vector3(5, 0.5, -12))

  const version = tip.instanceMatrix.version
  const redVersion = red.instanceMatrix.version
  path.reveal({ moveIndex: 17000, progress: 0.5 })
  assert.equal(tip.instanceMatrix.version, version)
  path.reveal({ moveIndex: 17000, progress: 0.6 })
  shadedVolume()
  assert.equal(count(), 17000)
  assert.ok(tip.visible)
  assert.equal(red.instanceMatrix.version, redVersion, 'moving within a layer does not rebuild red geometry')
  setDistance(1000)
  shadedVolume()
  setDistance(450)
  shadedVolume()
  setDistance(5000)
  shadedVolume()
  assert.equal(count(), 17000)
  setDistance(60)
  assert.equal(count(), 17000)
  shadedVolume()
  assert.ok(surfaces.every(mesh => mesh.visible), 'zooming close never restores detailed gray beads')
  assert.equal(path.group.getObjectByName('Current print layer'), red,
    'zooming far never substitutes simplified geometry for the red layer')

  path.reveal({ moveIndex: 4096, progress: 0 })
  setDistance(2000)
  assert.equal(count(), 4096)
  const rewoundRed = path.group.getObjectByName('Current print layer')
  assert.notEqual(rewoundRed, red, 'rewinding reconstructs the earlier current layer exactly')
  assert.equal(red.parent, null, 'the previous detailed layer is removed')
  assert.equal(rewoundRed.count, 4096)
  assert.ok(surfaces.every(mesh => !mesh.visible), 'rewinding to the first layer hides all future gray material')
  assert.ok(!tip.visible)
  path.reveal({ moveIndex: 0, progress: 0.25 })
  assert.equal(count(), 0)
  assert.ok(tip.visible)
  path.dispose()
})

test('large-print gray history builds incrementally and truncates mixed-layer batches on rewind', t => {
  t.mock.method(performance, 'now', (() => {
    let timestamp = 0
    return () => timestamp += 2
  })())
  const moves = Array.from({ length: 80000 }, (_, i) => ({
    start: { x: i % 20, y: 12, z: (Math.floor(i / 5000) + 1) * 0.2 },
    end: { x: i % 20 + 1, y: 12, z: (Math.floor(i / 5000) + 1) * 0.2 },
    extruding: true, layer: Math.floor(i / 5000), height: 0.2, width: 0.4,
  }))
  const path = createPrintToolpath({ moves })
  assert.equal(path.group.children.length, 1, 'no future chunks are allocated when the program is loaded')
  path.reveal({ moveIndex: 69001, progress: 0.5 })
  assert.equal(path.group.children.filter(mesh => mesh.name === 'Gray print history').length, 0,
    'joining mid-print prepares the red layer immediately but queues gray history')
  assert.equal(path.updateView(), true, 'large joins need multiple bounded build steps')
  const allocated = () => path.group.children.filter(mesh => mesh.name === 'Gray print history')
    .reduce((sum, mesh) => sum + mesh.userData.sourceSegments, 0)
  assert.equal(allocated(), 0, 'a partial batch is not attached before all its geometry is ready')
  let frames = 1
  while (path.updateView()) assert.ok(++frames < 200)
  const preparedAllocation = allocated()
  assert.ok(allocated() <= 69001 + 16384, 'only the current batch can allocate ahead of progress')
  const completed = path.group.children.filter(mesh => mesh.name === 'Gray print history')
  const countGray = () => completed.filter(mesh => mesh.visible)
    .reduce((sum, mesh) => sum + mesh.userData.visibleSourceSegments, 0)
  assert.equal(countGray(), 65000)
  assert.equal(path.group.getObjectByName('Current print layer').count, 4001)
  const before = completed[0].geometry.drawRange.count
  path.reveal({ moveIndex: 5001, progress: 0.5 })
  assert.equal(path.updateView(), false)
  assert.equal(countGray(), 5000)
  assert.equal(path.group.getObjectByName('Current print layer').count, 1)
  assert.ok(completed[0].geometry.drawRange.count > 0 && completed[0].geometry.drawRange.count < before,
    'only geometry before the current layer is visible within a mixed batch')
  const { geometry } = completed[0]
  assert.ok(Array.from(geometry.index.array.subarray(0, geometry.drawRange.count))
    .every(i => geometry.attributes.position.getY(i) <= 0.20001),
  'the visible gray triangles contain no vertices from future layers')
  assert.ok(completed.slice(1).every(mesh => !mesh.visible))
  path.reveal({ moveIndex: 69001, progress: 0.5 })
  assert.equal(path.updateView(), false, 'already prepared chunks are reused after rewinding')
  assert.equal(allocated(), preparedAllocation)
  assert.equal(countGray(), 65000)
  path.dispose()
})

test('joined distant surfaces reduce curved paths without filling holes, flattening walls, or opening seams', () => {
  const moves = Array.from({ length: 2048 }, (_, i) => {
    const point = step => ({
      x: 10 * Math.cos(step * Math.PI * 2 / 2048),
      y: 10 * Math.sin(step * Math.PI * 2 / 2048), z: 0.4,
    })
    return { start: point(i), end: point(i + 1), width: 0.8, height: 0.4, layer: 0, tool: 0 }
  })
  moves.at(-1).end = moves[0].start
  const surface = createPrintSurface(moves, moves.map((_, i) => i))
  assert.ok(surface.surfaceSegments < moves.length / 8, 'subpixel curves are simplified substantially')
  const mesh = new THREE.Mesh(surface.geometry, new THREE.MeshLambertMaterial())
  mesh.updateMatrixWorld()
  const ray = new THREE.Raycaster()
  for (let i = 0; i < 72; i++) {
    const angle = i * Math.PI * 2 / 72
    const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle))
    ray.set(outward.clone().multiplyScalar(15).setY(0.2), outward.clone().negate())
    const hit = ray.intersectObject(mesh)[0]
    assert.ok(hit, 'the joined side has no gaps')
    assert.ok(Math.abs(Math.hypot(hit.point.x, hit.point.z) - 10.4) <= 0.1,
      'the distant surface stays within 0.1 mm of the curved outer wall')
    ray.set(new THREE.Vector3(0, 0.2, 0), outward)
    const inner = ray.intersectObject(mesh)[0]
    assert.ok(inner && Math.abs(Math.hypot(inner.point.x, inner.point.z) - 9.6) <= 0.1,
      'the inner wall remains visible from the hollow center')
  }
  ray.set(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0))
  assert.equal(ray.intersectObject(mesh).length, 0, 'a closed toolpath must not cap its hollow interior')
  const coarse = createPrintSurface(moves, moves.map((_, i) => i), true)
  const bulk = createPrintSurface(moves.map(move => ({ ...move, feature: 'infill' })),
    moves.map((_, i) => i), true)
  assert.ok(bulk.surfaceSegments <= coarse.surfaceSegments / 2,
    'infill uses at least twice as few segments as visible walls')
  const coarseMesh = new THREE.Mesh(coarse.geometry, mesh.material)
  coarseMesh.updateMatrixWorld()
  assert.equal(ray.intersectObject(coarseMesh).length, 0, 'coarser gray history also keeps the interior hollow')
  for (let i = 0; i < 72; i++) {
    const angle = i * Math.PI * 2 / 72
    const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle))
    ray.set(outward.clone().multiplyScalar(15).setY(0.2), outward.clone().negate())
    const hit = ray.intersectObject(coarseMesh)[0]
    assert.ok(hit && Math.abs(Math.hypot(hit.point.x, hit.point.z) - 10.4) <= 0.2,
      'the gray silhouette remains within 0.2 mm of the curved outer wall')
  }
  const { position, normal } = surface.geometry.attributes
  for (let i = 0; i < position.count; i++) {
    assert.ok([position.getX(i), position.getY(i), position.getZ(i)].every(Number.isFinite))
    assert.ok(Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) < 0.01)
  }
  surface.geometry.dispose()
  coarse.geometry.dispose()
  bulk.geometry.dispose()
  mesh.material.dispose()
})

test('distant surfaces preserve travel gaps and fall back to exact beads for non-planar deposition', () => {
  const moves = [0, 20].map(x => ({
    start: { x, y: 0, z: 0.4 }, end: { x: x + 5, y: 0, z: 0.4 },
    width: 0.8, height: 0.4, layer: 0, tool: 0,
  }))
  const result = createPrintSurface(moves, [0, 2])
  const mesh = new THREE.Mesh(result.geometry, new THREE.MeshLambertMaterial())
  mesh.updateMatrixWorld()
  const ray = new THREE.Raycaster(new THREE.Vector3(10, 5, 0), new THREE.Vector3(0, -1, 0))
  assert.equal(ray.intersectObject(mesh).length, 0)
  moves[1].end.z = 0.8
  assert.equal(createPrintSurface(moves, [0, 2]), null)
  result.geometry.dispose()
  mesh.material.dispose()
})

test('current-layer highlighting follows deposition, travel, layer boundaries, and backward seeks', () => {
  const program = parseGcode([
    'M83', ';HEIGHT:0.2', ';LAYER:0', 'G0 Z0.2 F600',
    ';TYPE:Outer wall', 'G1 X10 E1', 'T1', ';TYPE:Inner wall', 'G1 X20 E1',
    ';LAYER:1', 'G0 Z0.4', ';TYPE:Support interface', 'G1 X30 E1', ';TYPE:Top surface', 'G1 X40 E1',
    'G0 Z1.4', 'G0 X45', 'G0 Z0.4',
    ';TYPE:Custom', 'G1 X50 E1',
  ].join('\n'))
  const path = createPrintToolpath(program)
  const [beads, tip] = path.group.children
  const colorAt = (mesh, i) => {
    const color = new THREE.Color()
    mesh.getColorAt(i, color)
    return color.getHexString()
  }
  assert.ok([0, 1, 2, 3, 4].every(i => colorAt(beads, i) === '7c8288'))
  path.reveal(samplePlayback(program, program.duration))
  assert.deepEqual([0, 1, 2, 3, 4].map(i => colorAt(beads, i)),
    ['7c8288', '7c8288', 'c5292d', 'c5292d', 'c5292d'])
  const hop = program.moves.find(move => move.end.z === 1.4)
  path.reveal(samplePlayback(program, (hop.startTime + hop.endTime) / 2))
  assert.equal(colorAt(beads, 2), 'c5292d', 'a travel hop does not clear the current layer')
  const firstLayerEnd = program.moves.find(move => move.extruding && move.end.x === 20)
  path.reveal(samplePlayback(program, firstLayerEnd.endTime))
  assert.deepEqual([0, 1, 2, 3, 4].map(i => colorAt(beads, i)),
    ['c5292d', 'c5292d', '7c8288', '7c8288', '7c8288'])
  const support = program.moves.find(move => move.extruding && move.end.x === 30)
  path.reveal(samplePlayback(program, support.startTime))
  assert.equal(colorAt(beads, 0), 'c5292d', 'zero progress on the next extrusion keeps the last deposited layer current')
  path.reveal(samplePlayback(program, (support.startTime + support.endTime) / 2))
  assert.equal(colorAt(beads, 0), '7c8288')
  assert.ok(tip.visible && colorAt(tip, 0) === 'c5292d' && colorAt(beads, 2) === 'c5292d')
  path.dispose()
})
