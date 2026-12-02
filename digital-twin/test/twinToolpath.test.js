import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'
import { cadPrintPose, createPlateFrame, createPrintToolpath } from '../src/lib/twinToolpath.js'

function near(a, b) {
  assert.ok(a.distanceTo(b) < 0.00001, `${a.toArray()} != ${b.toArray()}`)
}

test('seek reveals a partial extrusion, leaves travel gaps and rewinds completed material', () => {
  const program = parseGcode('M83\n;HEIGHT:0.4\nG0 Z0.4 F600\nG1 X10 E1\nG0 X17\nT1\nG1 X27 E1')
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
  assert.notEqual(beads.instanceColor.getX(0), beads.instanceColor.getX(1))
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
    extruding: true, tool: i % 2, height: 0.2, width: 0.4,
  }))
  const path = createPrintToolpath({ moves })
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 5000)
  const detail = path.group.children.filter(mesh => mesh.isInstancedMesh)
  const tip = detail.pop()
  const lines = path.group.children.filter(mesh => mesh.isLineSegments)
  const count = () => detail.reduce((total, mesh) => total + (mesh.visible ? mesh.count : 0), 0)
    + lines.reduce((total, mesh) => total + (mesh.visible ? mesh.geometry.drawRange.count / 2 : 0), 0)
  const setDistance = distance => {
    camera.position.set(10, 0.1, -12 + distance)
    camera.lookAt(10, 0.1, -12)
    camera.updateMatrixWorld()
    path.updateView(camera, 600)
  }

  path.reveal({ moveIndex: 17000, progress: 0.5 })
  setDistance(2000)
  assert.equal(count(), 17000)
  assert.ok(lines[0].visible && !detail[0].visible)
  assert.ok(!lines[4].visible && detail[4].visible)
  assert.ok(tip.visible)
  const attributes = lines[0].geometry.attributes
  assert.deepEqual(Array.from(attributes.position.array.slice(0, 6)).map(v => +v.toFixed(2)), [0, 0.1, -12, 1, 0.1, -12])
  assert.equal(attributes.color.getX(0), attributes.color.getX(1))
  assert.notEqual(attributes.color.getX(1), attributes.color.getX(2))
  assert.ok(Math.abs(attributes.color.getX(2) - detail[0].instanceColor.getX(1)) <= 1 / 255)
  assert.ok(detail[0].boundingSphere.containsPoint(new THREE.Vector3(20.2, 0.1, -12)))

  const version = tip.instanceMatrix.version
  path.reveal({ moveIndex: 17000, progress: 0.5 })
  assert.equal(tip.instanceMatrix.version, version)
  setDistance(60)
  assert.equal(count(), 17000)
  assert.ok(detail[0].visible && lines.every(mesh => !mesh.visible))

  path.reveal({ moveIndex: 4096, progress: 0 })
  setDistance(2000)
  assert.equal(count(), 4096)
  assert.ok(lines[0].visible && lines.slice(1).every(mesh => !mesh.visible))
  assert.ok(detail.every(mesh => !mesh.visible) && !tip.visible)
  path.reveal({ moveIndex: 0, progress: 0.25 })
  assert.equal(count(), 0)
  assert.ok(tip.visible)
  path.dispose()
})
