import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'
import { cadPrintPose, cadPrintProgramError, createPlateFrame, createPrintToolpath } from '../src/lib/twinToolpath.js'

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

test('large prints retain exact segments at a distance, dimensional beads up close, and a full-detail active tip', () => {
  const moves = Array.from({ length: 32770 }, (_, i) => ({
    start: { x: i % 20, y: 12, z: 0.2 }, end: { x: i % 20 + 1, y: 12, z: 0.2 },
    extruding: true, tool: i % 2, feature: i % 2 ? 'infill' : 'wall', layer: Math.floor(i / 8192), height: 0.2, width: 0.4,
  }))
  const path = createPrintToolpath({ moves })
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 5000)
  const tip = path.group.getObjectByName('Active extrusion')
  let detail, lines
  const count = () => detail.reduce((total, mesh) => total + (mesh.visible ? mesh.count : 0), 0)
    + lines.reduce((total, mesh) => total + (mesh.visible ? mesh.geometry.drawRange.count / 2 : 0), 0)
  const setDistance = (distance, inspectPrint = false, heightPx = 600) => {
    camera.position.set(10, 0.1, -12 + distance)
    camera.lookAt(10, 0.1, -12)
    camera.updateMatrixWorld()
    while (path.updateView(camera, heightPx, inspectPrint)) {}
  }

  path.reveal({ moveIndex: 17000, progress: 0.5 })
  setDistance(2000)
  detail = path.group.children.filter(mesh => mesh.isInstancedMesh && mesh !== tip)
  lines = path.group.children.filter(mesh => mesh.isLineSegments)
  // The current chunk is prepared first; inspect chunks in deposited order.
  detail.sort((a, b) => a.id - b.id)
  lines.sort((a, b) => a.id - b.id)
  const currentBeads = detail.shift(), currentLines = lines.shift()
  detail.push(currentBeads)
  lines.push(currentLines)
  assert.equal(count(), 17000)
  assert.ok(lines[0].visible && !detail[0].visible)
  assert.ok(lines[4].visible && !detail[4].visible, 'the current chunk uses the same distant detail as finished chunks')
  assert.ok(tip.visible)
  const attributes = lines[0].geometry.attributes
  assert.deepEqual(Array.from(attributes.position.array.slice(0, 6)).map(v => +v.toFixed(2)), [0, 0.1, -12, 1, 0.1, -12])
  assert.equal(attributes.color.getX(0), attributes.color.getX(1))
  assert.equal(attributes.color.getX(1), attributes.color.getX(2), 'feature categories no longer change color')
  assert.ok(Math.abs(attributes.color.getX(2) - detail[0].instanceColor.getX(1)) <= 1 / 255)
  const tipColor = new THREE.Color(), completedColor = new THREE.Color()
  tip.getColorAt(0, tipColor)
  detail[4].getColorAt(17000 % 4096, completedColor)
  assert.ok(tipColor.equals(completedColor), 'active tip matches the rest of the current layer')
  assert.equal(tipColor.getHexString(), 'c5292d')
  const lineMatches = (mesh, hex) => {
    const actual = new THREE.Color().fromBufferAttribute(mesh.geometry.attributes.color, 0)
    const expected = new THREE.Color(hex)
    return ['r', 'g', 'b'].every(channel => Math.abs(actual[channel] - expected[channel]) <= 1 / 255)
  }
  assert.ok(lineMatches(lines[0], '#7c8288'), 'earlier layers are gray in distant rendering')
  const redLine = lines[4].geometry.attributes.color
  for (const [component, value] of [['X', tipColor.r], ['Y', tipColor.g], ['Z', tipColor.b]]) {
    assert.ok(Math.abs(redLine[`get${component}`](0) - value) <= 1 / 255)
  }
  assert.ok(detail[0].boundingSphere.containsPoint(new THREE.Vector3(20.2, 0.1, -12)))

  const version = tip.instanceMatrix.version
  const colorVersion = detail[0].instanceColor.version
  path.reveal({ moveIndex: 17000, progress: 0.5 })
  assert.equal(tip.instanceMatrix.version, version)
  path.reveal({ moveIndex: 17000, progress: 0.6 })
  assert.ok(lines[4].visible && !detail[4].visible, 'advancing extrusion does not reintroduce a speckled bead patch')
  assert.equal(count(), 17000)
  assert.ok(tip.visible)
  assert.equal(detail[0].instanceColor.version, colorVersion, 'moving within a layer does not recolor the print')
  setDistance(1000, true, 1200)
  assert.ok(lines[0].visible && detail[4].visible,
    'PRINT uses lightweight older layers while retaining dimensional current-layer beads')
  setDistance(1000, true, 900)
  assert.ok(lines[0].visible && detail[4].visible, 'current-layer inspection detail survives the quality floor')
  setDistance(450, true, 1200)
  assert.ok(lines[0].visible && detail[4].visible,
    'supersampled inspection keeps roughly two-pixel historical beads in lightweight detail')
  setDistance(5000, true, 900)
  assert.ok(lines[0].visible && !detail[0].visible, 'zooming far out still enables inexpensive distant detail')
  assert.equal(count(), 17000)
  setDistance(60)
  assert.equal(count(), 17000)
  assert.ok(detail[0].visible && lines.every(mesh => !mesh.visible))

  path.reveal({ moveIndex: 4096, progress: 0 })
  setDistance(2000)
  assert.equal(count(), 4096)
  assert.ok(lineMatches(lines[0], '#c5292d'), 'rewinding highlights the earlier layer in the distant representation')
  assert.ok(lineMatches(lines[4], '#7c8288'), 'the formerly current layer is no longer red')
  assert.ok(lines[0].visible && lines.slice(1).every(mesh => !mesh.visible))
  assert.ok(detail.every(mesh => !mesh.visible) && !tip.visible)
  path.reveal({ moveIndex: 0, progress: 0.25 })
  assert.equal(count(), 0)
  assert.ok(tip.visible)
  path.dispose()
})

test('large-print chunks are built on demand across frames, preserving layer colors and rewind geometry', t => {
  t.mock.method(performance, 'now', (() => {
    let timestamp = 0
    return () => timestamp++
  })())
  const moves = Array.from({ length: 80000 }, (_, i) => ({
    start: { x: i % 20, y: 12, z: 0.2 }, end: { x: i % 20 + 1, y: 12, z: 0.2 },
    extruding: true, layer: Math.floor(i / 5000), height: 0.2, width: 0.4,
  }))
  const path = createPrintToolpath({ moves })
  assert.equal(path.group.children.length, 1, 'no future chunks are allocated when the program is loaded')
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 5000)
  camera.position.set(10, 0.1, 48)
  camera.lookAt(10, 0.1, -12)
  camera.updateMatrixWorld()
  path.reveal({ moveIndex: 19001, progress: 0.5 })
  assert.equal(path.group.children.length, 1, 'joining mid-print queues work rather than blocking in reveal')
  assert.equal(path.updateView(camera, 600, true), true, 'large joins need multiple bounded build steps')
  const allocated = () => path.group.children.filter(mesh => mesh.isInstancedMesh &&
    mesh.name !== 'Active extrusion').reduce((sum, mesh) => sum + mesh.instanceMatrix.count, 0)
  const firstAllocation = allocated()
  assert.ok(firstAllocation <= 4 * 4096)
  let frames = 1
  while (path.updateView(camera, 600, true)) assert.ok(++frames < 100)
  const preparedAllocation = allocated()
  assert.ok(allocated() <= 20000, 'future layers have no bead buffers')
  const completed = path.group.children.filter(mesh => mesh.isInstancedMesh &&
    mesh.name !== 'Active extrusion')
  assert.equal(completed.reduce((sum, mesh) => sum + mesh.count, 0), 19001)
  const color = new THREE.Color()
  const colors = completed.flatMap(mesh => Array.from({ length: mesh.count }, (_, i) => {
    mesh.getColorAt(i, color)
    return color.getHexString()
  }))
  assert.equal(colors.filter(hex => hex === 'c5292d').length, 4001, 'only the current deposited layer is red')
  assert.equal(colors.filter(hex => hex === '7c8288').length, 15000)
  path.reveal({ moveIndex: 5001, progress: 0.5 })
  assert.equal(path.updateView(camera, 600, true), false)
  assert.equal(completed.reduce((sum, mesh) => sum + mesh.count, 0), 5001)
  assert.ok(completed.filter(mesh => mesh.count > 0).every(mesh => {
    mesh.getColorAt(mesh.count - 1, color)
    return color.getHexString() === (mesh.count === 1 ? 'c5292d' : '7c8288')
  }))
  path.reveal({ moveIndex: 19001, progress: 0.5 })
  assert.equal(path.updateView(camera, 600, true), false, 'already prepared chunks are reused after rewinding')
  assert.equal(allocated(), preparedAllocation)
  path.dispose()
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
