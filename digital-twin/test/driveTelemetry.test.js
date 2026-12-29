import assert from 'node:assert/strict'
import test from 'node:test'
import { GB4_CAD_MM_PER_REV, DRIVE_SAMPLE_HOLD_MS } from '../src/lib/extruderDrive.js'
import { createLiveDriveReader, drivePitches, MockTelemetry } from '../src/lib/telemetry.js'

const readLiveDrive = (packet, receivedAt, now) => createLiveDriveReader()(packet, receivedAt, now)

function snapshot(motion = {}) {
  return {
    source: 'moonraker', machine: { model: 'GB4' },
    connection: { moonraker: 'connected', klipper: 'ready' }, job: { state: 'printing' },
    motion: {
      active_extruder: 'extruder1', extruder_velocity_mm_s: -3, extruder_sample_time_ms: 850,
      extruder_sample_age_ms: 50, extruder_position_mm: 140.2, extruder_position_time_ms: 850,
      extruder_position_age_ms: 50, extruder_drives: {
        extruder: { output_mm_per_rev: 60, motor_mm_per_rev: 12, ratio_source: 'provided' },
        extruder1: { output_mm_per_rev: 30, motor_mm_per_rev: 6, ratio_source: 'klipper' },
      }, ...motion,
    },
  }
}

test('the selected feeder alone uses its own signed filament velocity and gearing', () => {
  const packet = snapshot()
  assert.deepEqual(drivePitches(packet), [60, 30])
  const right = readLiveDrive(packet, 100, 120)
  assert.equal(right.tool, 'extruder1')
  assert.equal(right.positionMm, 140.2)
  assert.equal(right.positionTimeMs, 850)
  assert.equal(right.shaftRpm, -6)
  assert.equal(right.motorRpm, -30)
  assert.equal(right.basis, 'klipper')
  const left = readLiveDrive(snapshot({ active_extruder: 'extruder' }), 100, 120)
  assert.equal(left.shaftRpm, -3)
  assert.equal(left.basis, 'provided')
  assert.equal(readLiveDrive(snapshot({ extruder_velocity_mm_s: 0 }), 100, 120).shaftRpm, 0)
})

test('a new velocity sample cannot refresh an old or missing absolute filament position', () => {
  const stale = readLiveDrive(snapshot({ extruder_position_age_ms: DRIVE_SAMPLE_HOLD_MS }), 100, 120)
  assert.equal(stale.velocityMmS, -3)
  assert.equal(stale.positionMm, null)
  assert.equal(stale.positionTimeMs, null)
  assert.equal(readLiveDrive(snapshot({ extruder_position_time_ms: null }), 100, 120).positionMm, null)
  assert.equal(readLiveDrive(snapshot({ extruder_position_mm: 0 }), 100, 120).positionMm, 0)
})

test('gear telemetry drops unknown tools and unavailable, stale or simulated samples', () => {
  for (const motion of [
    { active_extruder: 'extruder2' }, { active_extruder: null },
    { extruder_velocity_mm_s: true, extruding: true, speed_mm_s: 90 },
    { extruder_velocity_mm_s: null }, { extruder_sample_time_ms: null }, { extruder_sample_age_ms: null },
    { extruder_sample_age_ms: -5 }, { extruder_sample_age_ms: DRIVE_SAMPLE_HOLD_MS },
  ]) assert.equal(readLiveDrive(snapshot(motion), 100, 120), null)
  assert.equal(readLiveDrive(snapshot(), 100, 100 + DRIVE_SAMPLE_HOLD_MS - 50), null)
  for (const changes of [
    { source: 'simulated-moonraker' },
    { connection: { moonraker: 'disconnected', klipper: 'ready' } },
    { connection: { moonraker: 'connected', klipper: 'shutdown' } },
  ]) assert.equal(readLiveDrive({ ...snapshot(), ...changes }, 100, 120), null)
  assert.equal(readLiveDrive(new MockTelemetry().state, 0, 0), null)
})

test('a pause, idle transition or tool change holds old extrusion but permits newly reported manual motion', () => {
  const read = createLiveDriveReader()
  assert.equal(read(snapshot(), 100, 120).tool, 'extruder1')
  const paused = snapshot()
  paused.job = { state: 'paused' }
  assert.equal(read(paused, 150, 160), null)
  assert.equal(read(paused, 180, 190), null)
  const purge = { ...paused, motion: { ...paused.motion, extruder_velocity_mm_s: 6, extruder_sample_time_ms: 950 } }
  assert.equal(read(purge, 200, 205).shaftRpm, 12)
  assert.equal(read(purge, 210, 215).positionMm, null)
  const standby = { ...purge, job: { state: 'standby' }, motion: { ...purge.motion, extruder_sample_time_ms: 1050 } }
  assert.equal(read(standby, 300, 302).shaftRpm, 12)
  const swap = { ...standby, motion: { ...standby.motion, active_extruder: 'extruder' } }
  assert.equal(read(swap, 330, 331), null)
  const unload = { ...swap, motion: { ...swap.motion, extruder_velocity_mm_s: -6, extruder_sample_time_ms: 1150 } }
  assert.equal(read(unload, 400, 401).shaftRpm, -6)
  assert.equal(read(null, 410, 411), null)
  assert.equal(read(snapshot(), 420, 421).tool, 'extruder1')
})

test('uncalibrated stock hardware can show the CAD estimate, other machines leave shaft RPM unavailable', () => {
  const packet = snapshot({ extruder_drives: { extruder1: { motor_mm_per_rev: 6, rotation_distance_mm: 6 } } })
  assert.deepEqual(drivePitches(packet), [GB4_CAD_MM_PER_REV, GB4_CAD_MM_PER_REV])
  assert.equal(readLiveDrive(packet, 100, 120).basis, 'cad')
  const other = { ...packet, machine: { model: 'Other' } }
  assert.deepEqual(drivePitches(other), [null, null])
  assert.equal(readLiveDrive(other, 100, 120).shaftRpm, null)
})
