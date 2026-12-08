import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'
import { createCadMotionBuffer } from '../src/lib/cadMotion.js'
import { sampleLivePrint } from '../src/lib/livePrintProgress.js'

const bytes = text => new TextEncoder().encode(text).length
const at = (program, filePosition, position = null, previous = null, state = 'printing', tool = null) =>
  sampleLivePrint(program, { filePosition, position, state, tool }, previous)

test('indexes original UTF-8 byte offsets including BOM, blank lines, CRLF, thumbnails, and a final unterminated line', () => {
  const header = '\uFEFF;°⌁😀\r\n; thumbnail begin\r\n;abc123/4\r\n\r\n'
  const first = header + 'G1 X10 F600 ; µ\r\n'
  const entire = first + 'G1 Y20 E1'
  const p = parseGcode(entire)
  assert.equal(p.sourceByteLength, bytes(entire))
  assert.deepEqual(p.moves.map(m => m.sourceEndByte), [bytes(first), bytes(entire)])
  assert.equal(at(p, bytes(first) - 1).progress, 0)
  assert.deepEqual(at(p, bytes(first)).position, { x: 10, y: 0, z: 0 })
  assert.equal(at(p, bytes(entire) - 1).moveIndex, 0)
  assert.equal(at(p, bytes(entire)).moveIndex, 1)
})

test('matches measured motion while SD dispatch is ahead and handles travel, pause, rewind and completion', () => {
  const p = parseGcode('M83\nG1 X10 F600 E1\nG0 Y10\nG1 X20 E1\n')
  const offset = p.sourceByteLength
  let sample = at(p, offset, { x: 6, y: 0, z: 0 })
  assert.deepEqual([sample.moveIndex, sample.progress, sample.source], [0, .6, 'position'])
  sample = at(p, offset, { x: 10, y: 4, z: 0 }, sample)
  assert.deepEqual([sample.moveIndex, sample.progress], [1, .4])
  assert.equal(p.moves[sample.moveIndex].extruding, false)
  assert.equal(at(p, offset, { x: 0, y: 300, z: 100 }, sample, 'paused'), sample)
  assert.equal(at(p, offset, { x: 0, y: 300, z: 100 }, sample), sample)
  assert.equal(at(p, null, null, sample), sample)
  assert.equal(at(p, offset, null, sample, 'cancelled'), sample)
  const resumed = at(p, offset, { x: 17, y: 10, z: 0 }, sample)
  assert.deepEqual([resumed.moveIndex, resumed.progress], [2, .7])
  assert.equal(at(p, 0, null, resumed).time, 0)
  assert.equal(at(p, 0, null, resumed, 'complete').time, p.duration)
})

test('all arc chords and retraction-debt splits belong to the same dispatched source command', () => {
  const p = parseGcode('M83\nG1 X10 F600\nG1 E-1\nG3 X0 Y10 I-10 J0 E4\n')
  const arc = p.moves.filter(m => m.lineNumber === 4)
  assert.ok(arc.length > 2)
  assert.ok(arc.some(m => m.extruding) && arc.some(m => !m.extruding))
  assert.ok(arc.every(m => m.sourceEndByte === p.sourceByteLength))
  const chosen = arc[Math.floor(arc.length / 2)]
  const xyz = Object.fromEntries(['x','y','z'].map(a => [a, (chosen.start[a] + chosen.end[a]) / 2]))
  const matched = at(p, p.sourceByteLength, xyz)
  assert.equal(p.moves[matched.moveIndex], chosen)
  assert.ok(Math.abs(matched.progress - 0.5) < 1e-8)
  assert.equal(at(p, p.sourceByteLength - 1, xyz), null)
})

test('uses the active tool to distinguish overlapping segments and byte estimates when pose is unavailable', () => {
  const p = parseGcode('M83\nG1 X10 F600 E1\nT1\nG1 X0 E1\n')
  const midpoint = { x: 5, y: 0, z: 0 }
  assert.equal(at(p, p.sourceByteLength, midpoint, null, 'printing', 0).tool, 0)
  assert.equal(at(p, p.sourceByteLength, midpoint, null, 'printing', 1).tool, 1)
  assert.equal(at(p, p.sourceByteLength, null).time, p.duration)
  assert.equal(at(p, p.sourceByteLength, null).source, 'file')
  assert.equal(at(p, null), null)
})

test('measured motion can correct a dispatch estimate farther ahead in the file', () => {
  const p = parseGcode('M83\nG1 X10 F600 E1\nG1 Y10 E1\nG1 X20 E1\n')
  const dispatched = at(p, p.sourceByteLength)
  assert.equal(dispatched.source, 'file')
  const measured = at(p, p.sourceByteLength, { x: 5, y: 0, z: 0 }, dispatched)
  assert.deepEqual([measured.moveIndex, measured.progress, measured.source], [0, .5, 'position'])
})

test('unmatched or missing motion holds confirmed deposition even as the file cursor advances', () => {
  const p = parseGcode('M83\nG1 X10 F600 E1\nG1 Y10 E1\nG1 X20 E1\n')
  const confirmed = at(p, p.moves[0].sourceEndByte, { x: 5, y: 0, z: 0 })
  const parked = { x: 100, y: 100, z: 10 }
  assert.equal(at(p, p.sourceByteLength, parked, confirmed), confirmed)
  assert.equal(at(p, p.sourceByteLength, null, confirmed), confirmed)
  const resumed = at(p, p.sourceByteLength, { x: 10, y: 5, z: 0 }, confirmed)
  assert.deepEqual([resumed.moveIndex, resumed.progress, resumed.source], [1, .5, 'position'])
  assert.equal(at(p, p.sourceByteLength, parked), null)
  assert.equal(at(p, p.sourceByteLength, parked, at(p, p.sourceByteLength)), null)
})

test('between two confirmed samples progress follows the print corner and reversing travel', () => {
  const p = parseGcode('M83\nG1 X10 F600 E1\nG1 Y10 E1\nG1 X0 E1\nG0 Y0\n')
  const start = { x: 0, y: 0, z: 0 }
  const buffer = createCadMotionBuffer(start, 0)
  buffer.reset(start, 0, undefined, 0, true)
  buffer.push(start, 200, undefined, 4, true)
  const corner = samplePlayback(p, buffer.sample(450).pathTime)
  const halfway = samplePlayback(p, buffer.sample(500).pathTime)
  const travel = samplePlayback(p, buffer.sample(575).pathTime)
  assert.deepEqual(corner.position, { x: 10, y: 0, z: 0 })
  assert.deepEqual(halfway.position, { x: 10, y: 10, z: 0 })
  assert.deepEqual(travel.position, { x: 0, y: 5, z: 0 })
  assert.equal(p.moves[travel.moveIndex].extruding, false)
  assert.equal(buffer.sample(2500).pathTime, 4)
})
