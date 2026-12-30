import test from 'node:test'
import assert from 'node:assert/strict'
import { createRenderResolution } from '../src/lib/renderResolution.js'

test('adjusts only during sustained animation and keeps 60 Hz full resolution', () => {
  const resolution = createRenderResolution(1.5)
  let time = 0
  function draw(count, fps, animate = true) {
    const changes = []
    for (let i = 0; i < count; i++) {
      time += 1000 / fps
      const change = resolution.observe(time, animate)
      if (change !== null) changes.push(change)
    }
    return changes
  }
  assert.deepEqual(draw(200, 60), [])
  assert.deepEqual(draw(20, 5, false), [])
  assert.deepEqual(draw(20, 30), [])
  assert.deepEqual(draw(1, 1, false), [])
  assert.deepEqual(draw(200, 30), [1.25, 1, 0.75])
  assert.deepEqual(draw(240, 60), [])
  assert.deepEqual(draw(2500, 120), [1, 1.25, 1.5])
})

test('never increases the native pixel ratio on a low-resolution screen', () => {
  const resolution = createRenderResolution(0.65)
  for (let i = 0; i < 400; i++) assert.equal(resolution.observe(i * 35, true), null)
})

test('print inspection supersamples thin beads, keeps its quality floor under load, and restores overview resolution', () => {
  const resolution = createRenderResolution(1)
  let time = 0
  assert.equal(resolution.observe(time, false, true), 2, 'paused prints also get the inspection quality')
  const changes = []
  for (let i = 0; i < 400; i++) {
    time += 1000 / 30
    const ratio = resolution.observe(time, true, true)
    if (ratio !== null) changes.push(ratio)
  }
  assert.deepEqual(changes, [1.75, 1.5])
  assert.equal(resolution.observe(time + 1, false, false), 1)
  assert.equal(resolution.observe(time + 2, false, false), null)
  assert.equal(resolution.observe(time + 3, false, true), 2)
})
