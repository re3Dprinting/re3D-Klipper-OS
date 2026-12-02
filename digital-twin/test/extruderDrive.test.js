import test from 'node:test'
import assert from 'node:assert/strict'
import { createLiveExtruderDrive, extruderDriveReading, GB4_CAD_MM_PER_REV, playbackDriveAngles } from '../src/lib/extruderDrive.js'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'

const turn = 2 * Math.PI
const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} != ${expected}`)
function angles(actual, leftTurns, rightTurns) {
  close(actual[0], leftTurns * turn)
  close(actual[1], rightTurns * turn)
}
const reading = (time, values = {}) => ({
  tool: 0, velocity: 10, mmPerRev: 10, sampleTime: time, sampleAge: 0, ...values,
})
const e = (time, position, values = {}) => reading(time, {
  velocity: 0, positionMm: position, positionTimeMs: time, positionAgeMs: 0, ...values,
})

test('filament velocity distinguishes calibrated shaft RPM, motor RPM, and estimated CAD contact radius', () => {
  const calibration = { output_mm_per_rev: 40, motor_mm_per_rev: 8, ratio_source: 'provided' }
  assert.deepEqual(extruderDriveReading(calibration, -8, true), {
    velocityMmS: -8, mmPerRev: 40, basis: 'provided', shaftRpm: -12, motorRpm: -60,
  })
  assert.equal(extruderDriveReading({...calibration, ratio_source:'klipper'}, 0).shaftRpm, 0)
  const motorOnly = { motor_mm_per_rev: 8, rotation_distance_mm: 8 }
  assert.equal(extruderDriveReading(motorOnly, 8).shaftRpm, null)
  assert.equal(extruderDriveReading(motorOnly, 8).motorRpm, 60)
  const estimated = extruderDriveReading(motorOnly, 8, true)
  assert.equal(estimated.basis, 'cad')
  close(estimated.shaftRpm, 480 / GB4_CAD_MM_PER_REV)
  assert.equal(extruderDriveReading(calibration, null).shaftRpm, null)
  assert.equal(extruderDriveReading(null, 8, true).motorRpm, null)
})

test('reports and frame reads advance only the active gear, including same-tick switches and signed retraction', () => {
  const drive = createLiveExtruderDrive()
  drive.observe(reading(40), 10)
  angles(drive.sample(110).angles, 0.1, 0)
  drive.observe(reading(40, {tool: 1, velocity: -10, mmPerRev: 20, sampleAge: 100}), 110)
  angles(drive.sample(310).angles, 0.1, -0.1)
  drive.observe(reading(40, {tool: 1, velocity: 0, mmPerRev: 20, sampleAge: 300}), 310)
  assert.equal(drive.sample(310).moving, false)
  angles(drive.sample(510).angles, 0.1, -0.1)
  drive.observe(reading(39), 510)
  assert.equal(drive.sample(520).moving, false)
})

test('duplicated gateway packets cannot prolong extrapolation, and stop or a gap cannot spin a disconnected gear', () => {
  const drive = createLiveExtruderDrive()
  drive.observe(reading(50, {sampleAge: 100}), 0)
  drive.observe(reading(50, {sampleAge: 250}), 150)
  angles(drive.sample(690).angles, 0.4, 0)
  assert.equal(drive.sample(690).moving, false)
  drive.observe(reading(2000, {tool: 1}), 2000)
  drive.observe(reading(2040, {tool: 1, mmPerRev: null}), 2040)
  angles(drive.sample(2400).angles, 0.4, 0.04)
  drive.observe(reading(2100, {sampleAge: 501}), 2700)
  assert.equal(drive.sample(3000).moving, false)
  drive.observe(reading(3), 3000) // a reconnected gateway can have a new monotonic epoch
  drive.stop(3020)
  angles(drive.sample(10000).angles, 0.42, 0.04)
})

test('fresh E positions recover complete between-tick moves without a visible phase jump or replaying duplicate positions', () => {
  const drive = createLiveExtruderDrive()
  drive.observe(e(0, 15), 1000)
  drive.observe(e(200, 16.5), 1200)
  angles(drive.sample(1200).angles, 0, 0)
  angles(drive.sample(1300).angles, 0.075, 0)
  drive.observe(e(300, 16.5, {positionTimeMs: 200, positionAgeMs: 100}), 1300)
  angles(drive.sample(1400).angles, 0.15, 0)
  assert.equal(drive.sample(1400).moving, false)
  drive.observe(e(400, 16), 1400)
  angles(drive.sample(1600).angles, 0.1, 0)
  assert.equal(drive.sample(1600).moving, false)
})

test('switches, empty-queue sentinel zeros, large E resets, and fresh reports after outages only rebase the observed coordinate', () => {
  const drive = createLiveExtruderDrive()
  drive.observe(e(0, 19), 0)
  drive.observe(e(100, 0), 100)
  drive.observe(e(200, 19), 200)
  angles(drive.sample(300).angles, 0, 0)
  drive.observe(e(300, 9000), 300)
  angles(drive.sample(400).angles, 0, 0)
  drive.observe(e(400, 0, {tool: 1}), 400)
  drive.observe(e(500, 2, {tool: 1}), 500)
  angles(drive.sample(600).angles, 0, 0.2)
  drive.observe(e(2000, 7, {tool: 1}), 2000)
  angles(drive.sample(2200).angles, 0, 0.2)
})

test('constant E velocity and measured positions integrate each revolution exactly once under variable delivery lag', () => {
  const drive = createLiveExtruderDrive()
  drive.observe(e(0, 40, {velocity: 10}), 0)
  drive.observe(e(200, 42, {velocity: 10, sampleAge: 40, positionAgeMs: 40}), 240)
  angles(drive.sample(340).angles, 0.34, 0)
  drive.observe(e(400, 44, {velocity: 10, sampleAge: 10, positionAgeMs: 10}), 410)
  angles(drive.sample(450).angles, 0.45, 0)
})

test('offline drive phases follow pure feed, G92, travel, tool selection, recovery split, dwell, and seeks', () => {
  const program = parseGcode('M83\nG1 E4 F60\nG92 E0\nG1 X10 F600\nT1\nG1 E-2 F60\nG1 X10 Y10 E3 F600\nG4 P1000\nT0\nG1 E-1 F60')
  const at = seconds => playbackDriveAngles(program, samplePlayback(program, seconds), [4, 2])
  angles(at(2), 0.5, 0)
  angles(at(4.5), 1, 0)
  angles(at(6), 1, -0.5)
  angles(at(7.5), 1, -0.25)
  angles(at(8.5), 1, 0.5)
  angles(at(program.duration), 0.75, 0.5)
  angles(at(6), 1, -0.5)
  angles(playbackDriveAngles({}, null, null), 0, 0)
  angles(playbackDriveAngles(program, samplePlayback(program, program.duration), [null, 2]), 0, 0.5)
})

test('signed G-code travel sums helical arc subdivisions and honors flow overrides and absolute E resets', () => {
  const program = parseGcode('M82\nG1 X10 E2 F600\nG92 E20\nM221 S50\nG3 X0 Y10 Z2 I-10 J0 E24 F600\nG1 E22 F60')
  assert.ok(program.moves.length > 4)
  assert.ok(program.filamentTravel instanceof Float64Array)
  assert.equal(program.filamentTravel.length, 2 * (program.moves.length + 1))
  angles(playbackDriveAngles(program, samplePlayback(program, program.duration), [1, 1]), 3, 0)
})
