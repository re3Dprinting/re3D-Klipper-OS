import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry, Group, Mesh, Vector3 } from 'three'
import { createCadCableChain, solveCableChain } from '../src/lib/cadCableChain.js'

test('moving an anchor bends the chain without stretching the links or moving its fixed end', () => {
  const rest = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]]
    .map(([x, y]) => new Vector3(x * 0.02, y * 0.02, 0))
  const lengths = rest.slice(1).map((p, i) => p.distanceTo(rest[i]))
  for (const x of [-0.025, 0.025]) {
    const displacement = new Vector3(x, 0, 0)
    const points = solveCableChain(rest, lengths, displacement)
    assert.ok(points[0].equals(rest[0]))
    assert.ok(points.at(-1).equals(rest.at(-1).clone().add(displacement)))
    assert.ok(points.some((point, i) => i > 0 && i < points.length - 1 && !point.equals(rest[i])))
    for (let i = 0; i < lengths.length; i++) {
      assert.ok(Math.abs(points[i + 1].distanceTo(points[i]) - lengths[i]) < 0.00001)
    }
  }
})

test('a folded chain spreads the bend instead of pinching near its moving end', () => {
  const rest = []
  for (let i = 20; i > 0; i--) rest.push(new Vector3(-i * 0.02, 0, 0))
  for (let i = 0; i <= 10; i++) {
    const angle = Math.PI * i / 10
    rest.push(new Vector3(0.06 * Math.sin(angle), 0.06 * (1 - Math.cos(angle)), 0))
  }
  for (let i = 1; i <= 10; i++) rest.push(new Vector3(-i * 0.02, 0.12, 0))

  const spans = (points) => points.slice(1).map((p, i) => p.clone().sub(points[i]))
  const original = spans(rest)
  for (const x of [-0.05, 0.05]) {
    const displacement = new Vector3(x, 0, 0)
    const points = solveCableChain(rest, original.map((span) => span.length()), displacement)
    const moved = spans(points)
    assert.ok(points.at(-1).equals(rest.at(-1).clone().add(displacement)))
    assert.ok(moved.every((edge, i) => i === 0 || edge.angleTo(moved[i - 1]) < Math.PI / 6))
    assert.ok(moved[0].angleTo(original[0]) < 0.001)
    assert.ok(moved.at(-1).angleTo(original.at(-1)) < 0.001)
  }
})

test('the X return loop rolls half the anchor travel without bowing the straight runs', () => {
  const chain = new Group()
  chain.name = 'ChainX'
  const geometry = new BoxGeometry(0.018, 0.016, 0.03)
  const addLink = (z, y) => {
    const link = new Mesh(geometry)
    link.name = `Link_${String(chain.children.length).padStart(3, '0')}`
    link.position.set(0, y, z)
    chain.add(link)
  }
  for (let i = 29; i > 0; i--) addLink(-i * 0.02, 0)
  for (let i = 0; i <= 10; i++) {
    const angle = Math.PI * i / 10
    addLink(0.06 * Math.sin(angle), 0.06 * (1 - Math.cos(angle)))
  }
  for (let i = 1; i <= 10; i++) addLink(-i * 0.02, 0.12)

  const rest = chain.children.map(({ position, quaternion }) => ({
    position: position.clone(), quaternion: quaternion.clone(),
  }))
  const atRest = (link, i) => link.position.equals(rest[i].position) &&
    link.quaternion.equals(rest[i].quaternion)
  const move = createCadCableChain(chain)
  const loopNose = (positions) => Math.max(...positions.map((point) => point.z))
  const restNose = loopNose(rest.map(({ position }) => position))
  for (const z of [-0.05, -0.025, 0.025, 0.05]) {
    const offset = new Vector3(0, 0, z)
    move(offset)
    const positions = chain.children.map(({ position }) => position)
    for (let i = 0; i < 25; i++) {
      assert.ok(positions[i].distanceTo(rest[i].position) < 0.00001)
    }
    for (let i = positions.length - 7; i < positions.length; i++) {
      assert.ok(positions[i].distanceTo(rest[i].position.clone().add(offset)) < 0.00001)
    }
    assert.ok(Math.abs(loopNose(positions) - restNose - z / 2) < 0.0015)
    for (let i = 1; i < positions.length; i++) {
      const pitch = rest[i].position.distanceTo(rest[i - 1].position)
      assert.ok(Math.abs(positions[i].distanceTo(positions[i - 1]) - pitch) < 0.00001)
    }
  }
  move(new Vector3())
  assert.ok(chain.children.every(atRest))
})

test('invalid imported rolling runs fail explicitly', () => {
  for (const rollingRun of [null, [], { start: -1, axis: 2 }, { start: 0, axis: 3 }, { start: 1.5, axis: 0 }]) {
    const chain = new Group()
    chain.name = 'ChainX'
    chain.userData.rollingRun = rollingRun
    for (let i = 0; i < 6; i++) {
      const link = new Mesh(new BoxGeometry(0.01, 0.01, 0.01))
      link.name = `Link_${String(i).padStart(3, '0')}`
      link.position.z = i * 0.02
      chain.add(link)
    }
    assert.throws(() => createCadCableChain(chain), /Invalid rolling run/)
  }
})
