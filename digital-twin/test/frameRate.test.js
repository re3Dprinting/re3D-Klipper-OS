import assert from 'node:assert/strict'
import test from 'node:test'
import { createFrameRateMeter } from '../src/lib/frameRate.js'

test('frame rate reports actual drawn frames at most once per second with no refresh-rate cap', () => {
  const reports = []
  const meter = createFrameRateMeter(rate => reports.push(rate))
  for (let i = 0; i <= 240; i++) {
    meter.drawn(i * 1000 / 120)
    meter.drawn(i * 1000 / 120)
  }
  assert.deepEqual(reports, [120])
  for (let i = 1; i <= 30; i++) meter.drawn(2000 + i * 1000 / 30)
  assert.deepEqual(reports, [120, 30])
  meter.reset()
  assert.deepEqual(reports, [120, 30, null])
})

test('an idle gap and a paused scene cannot reuse old animation frames', () => {
  const reports = []
  const meter = createFrameRateMeter(rate => reports.push(rate))
  for (let i = 0; i <= 50; i++) meter.drawn(i * 20)
  meter.drawn(8000)
  assert.deepEqual(reports, [50, null])
  meter.drawn(8500)
  meter.reset()
  meter.drawn(10000)
  assert.deepEqual(reports, [50, null])
})
