import assert from 'node:assert/strict'
import test from 'node:test'
import { createCadMotionBuffer, estimatePrinterXY, mapCadPose, mapCalibratedXY, mapLiveCadPose, offsetCadPreviewTarget } from '../src/lib/cadMotion.js'

const volume = { x: 590, y: 600, z: 600 }

test('simulated XYZ travels from the near limits to the far limits of the CAD preview', () => {
  assert.deepEqual(mapCadPose({ x: 0, y: 0, z: 0 }, volume), { x: -250, y: -250, z: 0 })
  assert.deepEqual(mapCadPose(volume, volume), { x: 320, y: 340, z: 300 })
  assert.deepEqual(mapCadPose({ x: 295, y: 300, z: 150 }, volume), { x: 35, y: 45, z: 75 })
})

test('an absent or out-of-range simulated position does not move the CAD', () => {
  assert.equal(mapCadPose(null, volume), null)
  assert.equal(mapCadPose({ ...volume, y: 601 }, volume), null)
  assert.equal(mapCadPose({ ...volume, z: NaN }, volume), null)
})

test('live travel uses the reported limits, including a negative Z minimum', () => {
  const lower = { x: 0, y: 0, z: -3 }
  const upper = { x: 590, y: 610, z: 602 }
  assert.deepEqual(mapCadPose({ ...lower, y: upper.y }, upper, lower), { x: -250, y: 340, z: 0 })
  assert.deepEqual(mapCadPose({ ...upper, y: lower.y }, upper, lower), { x: 320, y: -250, z: 300 })
  assert.equal(mapCadPose({ ...lower, z: -4 }, upper, lower), null)
  assert.equal(mapCadPose(lower, upper, null), null)
})

test('live Z tracks the nozzle gap rather than starting at the imported bed height', () => {
  const lower = { x: 0, y: 0, z: -3 }
  const upper = { x: 590, y: 610, z: 602 }
  const gap = 360.7
  const position = { x: 295, y: 305, z: 3 }
  assert.deepEqual(mapLiveCadPose(position, upper, lower, gap), { x: 35, y: 45, z: 3 - gap })
  assert.equal(mapLiveCadPose({ ...position, z: -3 }, upper, lower, gap).z, -gap)
  assert.equal(mapLiveCadPose({ ...position, z: 602 }, upper, lower, gap).z, 602 - gap)
  assert.equal(mapLiveCadPose(position, upper, lower, null), null)
})

test('buffered CAD playback stays continuous through a missed 200 ms update without predicting ahead', () => {
  const poseAt = time => ({ x: time / 10, y: 20 - time / 20, z: -300 + time / 50 })
  const buffer = createCadMotionBuffer(poseAt(0), 0)
  const arrivals = [200, 600, 800]
  for (let time = 0; time <= 1200; time += 10) {
    if (arrivals.includes(time)) buffer.push(poseAt(time), time)
    const expected = poseAt(Math.max(0, time - 400))
    const actual = buffer.sample(time).pose
    for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(actual[axis] - expected[axis]) < 1e-9)
  }
  assert.deepEqual(buffer.sample(2000), { pose: poseAt(800), done: true })
})

test('an explicitly permitted lower FGF nozzle uses a signed gap without weakening FFF registration', () => {
  const lower = { x: 0, y: 0, z: 0 }
  const point = { x: 295, y: 300, z: 20 }
  for (const gap of [-183.6, 0]) {
    assert.equal(mapLiveCadPose(point, volume, lower, gap), null)
    const pose = mapLiveCadPose(point, volume, lower, gap, undefined, true)
    assert.equal(pose.z, 20 - gap)
    assert.equal(pose.z + gap, 20)
  }
  assert.equal(mapLiveCadPose(point, volume, lower, NaN, undefined, true), null)
  assert.equal(mapLiveCadPose({ ...point, z: 601 }, volume, lower, -183.6, undefined, true), null)
})

test('buffered CAD playback preserves corners and stops rather than overshooting or replaying old motion', () => {
  const buffer = createCadMotionBuffer({ x: 0, y: 0, z: -300 }, 0)
  buffer.push({ x: 20, y: 0, z: -300 }, 200)
  buffer.push({ x: 20, y: 20, z: -300 }, 400)
  assert.deepEqual(buffer.sample(500).pose, { x: 10, y: 0, z: -300 })
  assert.deepEqual(buffer.sample(700).pose, { x: 20, y: 10, z: -300 })
  assert.deepEqual(buffer.sample(900), { pose: { x: 20, y: 20, z: -300 }, done: true })
  buffer.reset({ x: 5, y: 5, z: -350 }, 1000)
  assert.deepEqual(buffer.sample(1100), { pose: { x: 5, y: 5, z: -350 }, done: true })
})

test('source timing removes false stops from repeated positions and uneven gateway delivery', () => {
  const buffer = createCadMotionBuffer({ x: 0, y: 0, z: 0 }, 0)
  buffer.reset({ x: 0, y: 0, z: 0 }, 0, { time: 100000, age: 0 })
  for (let time = 0; time <= 2400; time += 10) {
    if (time > 0 && time % 200 === 0) {
      const sourceTime = Math.floor(time / 250) * 250
      buffer.push({ x: sourceTime / 10, y: 0, z: 0 }, time,
        { time: 100000 + sourceTime, age: time - sourceTime })
    }
    const actual = buffer.sample(time).pose.x
    assert.ok(Math.abs(actual - Math.max(0, time - 400) / 10) < 1e-8, `time ${time}: ${actual}`)
  }
})

test('source timing accounts for an aged first sample and ignores out-of-order copies', () => {
  const buffer = createCadMotionBuffer({ x: 0, y: 0, z: 0 }, 1000)
  buffer.reset({ x: 0, y: 0, z: 0 }, 1000, { time: 5000, age: 200 })
  buffer.push({ x: 25, y: 0, z: 0 }, 1200, { time: 5250, age: 150 })
  buffer.push({ x: -100, y: 0, z: 0 }, 1250, { time: 5000, age: 450 })
  assert.equal(buffer.sample(1400).pose.x, 20)
  assert.deepEqual(buffer.sample(1450), { pose: { x: 25, y: 0, z: 0 }, done: true })
})

test('buffered CAD playback resumes gently after long idle and sleeps for unchanged readings', () => {
  const origin = { x: 0, y: 0, z: -300 }
  const buffer = createCadMotionBuffer(origin, 0)
  buffer.push(origin, 2000)
  assert.deepEqual(buffer.sample(2000), { pose: origin, done: true })
  buffer.push({ ...origin, x: 100 }, 10000)
  assert.deepEqual(buffer.sample(10000).pose, origin)
  assert.equal(buffer.sample(10200).pose.x, 50)
  assert.deepEqual(buffer.sample(10400), { pose: { ...origin, x: 100 }, done: true })
})

test('drag targets move relative to the starting XY and stay inside preview travel', () => {
  const start = { x: 20, y: -50 }
  assert.deepEqual(offsetCadPreviewTarget(start, -35, 75), { x: -15, y: 25 })
  assert.deepEqual(offsetCadPreviewTarget(start, -900, 900), { x: -250, y: 340 })
  assert.deepEqual(offsetCadPreviewTarget(start, 900, -900), { x: 320, y: -250 })
})

test('uses one source-time interval for the nozzle and confirmed file progress, then holds both', () => {
  const a = { x: 10, y: 20, z: -50 }, b = { x: 20, y: 10, z: -50 }
  const buffer = createCadMotionBuffer(a, 1000)
  buffer.reset(a, 1000, { time: 25000, age: 0 }, 3, true)
  buffer.push(b, 1240, { time: 25200, age: 40 }, 3.4, true)
  const middle = buffer.sample(1500)
  assert.deepEqual(middle.pose, { x: 15, y: 15, z: -50 })
  assert.equal(middle.pathTime, 3.2)
  assert.deepEqual(middle.bracket, {startPose:a, endPose:b, startPathTime:3, endPathTime:3.4, fraction:0.5})
  assert.equal(middle.done, false)
  assert.deepEqual(buffer.sample(1650), { pose: b, pathTime: 3.4, done: true })
  assert.deepEqual(buffer.sample(8000), { pose: b, pathTime: 3.4, done: true })
})

test('a return to the same XYZ can advance along the file; an estimate alone cannot certify nozzle motion', () => {
  const p = { x: 0, y: 0, z: 0 }
  const buffer = createCadMotionBuffer(p, 0)
  buffer.reset(p, 0, undefined, 0, true)
  buffer.push(p, 200, undefined, 2, false)
  const mid = buffer.sample(500)
  assert.deepEqual(mid, {pose:p, pathTime:1, done:false})
  // Removing the job on a failed connection clears prior trajectory samples.
  buffer.reset(p, 550)
  assert.deepEqual(buffer.sample(1000), {pose:p, done:true})
  buffer.reset(p, 2000, undefined, 0, true)
  assert.deepEqual(buffer.sample(2000), {pose:p, pathTime:0, done:true})
})

test('five telemetry samples per second support distinct poses on every 60, 120 and 144 Hz frame', () => {
  for (const hz of [60, 120, 144]) {
    const origin = { x: 0, y: 0, z: 0 }
    const buffer = createCadMotionBuffer(origin, 0)
    buffer.reset(origin, 0, undefined, 0, true)
    let received = 0
    let previousX = 0
    for (let frame = 1; frame <= hz; frame++) {
      const now = 400 + frame * 1000 / hz
      while (received < 1000 && received + 200 <= now) {
        received += 200
        buffer.push({ ...origin, x: received / 10 }, received, undefined, received / 1000, true)
      }
      const { pose, pathTime } = buffer.sample(now)
      assert.ok(Math.abs(pose.x - previousX - 100 / hz) < 1e-8)
      assert.ok(Math.abs(pose.x - 100 * pathTime) < 1e-8)
      previousX = pose.x
    }
    assert.deepEqual(buffer.sample(4000), { pose: {x:100, y:0, z:0}, pathTime:1, done:true })
  }
})

test('a staged XY target reverses the live preview mapping without including Z', () => {
  const lower = { x: -10, y: 0, z: -3 }
  const upper = { x: 590, y: 610, z: 602 }
  const pose = mapLiveCadPose({ x: 290, y: 610, z: 20 }, upper, lower, 360)
  assert.deepEqual(estimatePrinterXY(pose, lower, upper), { x: 290, y: 610 })
  assert.deepEqual(estimatePrinterXY({ x: 320, y: -250 }, lower, upper), { x: 590, y: 0 })
  assert.equal(estimatePrinterXY({ ...pose, y: 341 }, lower, upper), null)
  assert.equal(estimatePrinterXY(pose, null, upper), null)
})

test('calibrated jog coordinates and telemetry agree even when an axis is reversed', () => {
  const points = [[-20, -40, 100, 350], [20, 40, 140, 230]]
  const target = { x: 10, y: -20 }
  const machine = mapCalibratedXY(target, points, true)
  assert.deepEqual(machine, { x: 130, y: 320 })
  assert.deepEqual(mapCalibratedXY(machine, points, false), target)
  assert.equal(mapCalibratedXY({ x: 21, y: -20 }, points, true), null)
})
