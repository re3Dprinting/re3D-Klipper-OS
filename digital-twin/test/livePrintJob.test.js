import test from 'node:test'
import assert from 'node:assert/strict'
import { createLivePrintTracker, liveJobMetrics, measuredPrintPosition, readActiveGcode } from '../src/lib/livePrintJob.js'

test('job metrics prefer reported values and estimate layers and remaining motion without byte-progress extrapolation', () => {
  const program = { moves: [{ layer: 0 }, { layer: 1 }], layerCount: 2, duration: 100, estimatedDuration: 120 }
  const sample = { moveIndex: 1, progress: 0.5, time: 25 }
  const job = { state: 'printing', layer: null, total_layers: null, remaining_s: null }
  assert.deepEqual(liveJobMetrics(job, program, sample), {
    layer: 2, totalLayers: 2, remaining: 90, timeBasis: 'Slicer estimate', layerEstimated: true,
  })
  assert.deepEqual(liveJobMetrics({ ...job, layer: 3, total_layers: 4, remaining_s: 0 }, program, sample), {
    layer: 3, totalLayers: 4, remaining: 0, timeBasis: null, layerEstimated: false,
  })
  assert.equal(liveJobMetrics(job, program, { ...sample, progress: 0 }).layer, 1)
  assert.equal(liveJobMetrics(job, program, { ...sample, moveIndex: 0, progress: 0 }).layer, null)
  assert.equal(liveJobMetrics({ ...job, state: 'paused' }, program, sample).remaining, 90)
  assert.equal(liveJobMetrics({ ...job, state: 'complete' }, program, sample).remaining, 0)
  assert.equal(liveJobMetrics(job, { ...program, estimatedDuration: null }, sample).remaining, 75)
  assert.equal(liveJobMetrics(job, { ...program, estimatedDuration: null }, sample).timeBasis, 'Commanded-motion estimate')
  assert.equal(liveJobMetrics(job, null, null).remaining, null)
  assert.equal(liveJobMetrics(job, program, null).layer, null)
  assert.equal(liveJobMetrics({ ...job, state: 'standby' }, program, sample).totalLayers, null)
})

const gateway = 'ws://localhost:8765/telemetry'
const job = id => ({ id, file: 'nested/test.gcode', state: 'printing', file_position: 18 })
const packet = id => ({
  source: 'moonraker', connection: { moonraker: 'connected', klipper: 'ready' }, job: job(id),
  motion: { position_source: 'motion_report', homed_axes: 'xyz', sample_age_ms: 50, print_position: { x: 8, y: 10, z: 1 } },
})
const nextTurn = () => new Promise(resolve => setImmediate(resolve))

test('downloader rejects interrupted, mismatched and incomplete file streams', async () => {
  let socket
  class Socket {
    constructor(url) { this.url = url; socket = this }
    close() { this.closed = true }
    message(obj) { this.onmessage({ data: JSON.stringify(obj) }) }
  }
  for (const mode of ['interrupted', 'size', 'id', 'name', 'late-data']) {
    const pending = readActiveGcode(gateway, job('print-1'), new AbortController().signal, Socket)
    assert.equal(socket.url.pathname, '/active-gcode')
    assert.equal(socket.url.searchParams.get('job'), 'print-1')
    if (mode === 'late-data') socket.onmessage({ data: new ArrayBuffer(12) })
    else {
      socket.message({ type: 'start', file: mode === 'name' ? 'other.gcode' : 'nested/test.gcode', id: 'print-1', size: 12 })
      if (mode === 'interrupted') socket.onclose()
      if (mode === 'size' || mode === 'id') socket.message({ type: 'end', id: mode === 'id' ? 'print-2' : 'print-1', bytes: 0 })
    }
    await assert.rejects(pending)
    assert.ok(socket.closed)
  }
})

test('changing jobs cancels earlier work and rejects late results even for the same filename', async () => {
  const reads = new Map(), parses = new Map()
  let result
  const tracker = createLivePrintTracker({
    loadFile: (url, activeJob, signal) => new Promise(resolve => reads.set(activeJob.id, { signal, resolve })),
    parseFile: (file, signal) => new Promise(resolve => parses.set(file, { signal, resolve })),
    sample: (program, { filePosition }) => ({ filePosition }),
    onChange: view => { result = view },
  })
  tracker.update(gateway, packet('first'))
  tracker.update(gateway, packet('second'))
  assert.ok(reads.get('first').signal.aborted)
  reads.get('first').resolve('first')
  reads.get('second').resolve('second')
  await nextTurn()
  assert.ok(!parses.has('first'))
  tracker.update(gateway, packet('third'))
  assert.ok(parses.get('second').signal.aborted)
  parses.get('second').resolve({ name: 'obsolete' })
  reads.get('third').resolve('third')
  await nextTurn()
  const latest = packet('third')
  latest.job.file_position = 90
  tracker.update(gateway, latest)
  parses.get('third').resolve({ name: 'right model job' })
  await nextTurn()
  assert.equal(result.status, 'ready')
  assert.equal(result.program.name, 'right model job')
  assert.equal(result.sample.filePosition, 90)
  tracker.clear()
  assert.equal(result.status, 'idle')
  assert.equal(result.program, null)
})

test('parser errors leave telemetry usable and retry only on request', async () => {
  let attempts = 0, result
  const tracker = createLivePrintTracker({
    loadFile: async () => ++attempts,
    parseFile: async () => { throw new Error('Unsupported arc at line 12.') },
    onChange: view => { result = view },
  })
  tracker.update(gateway, packet('first'))
  await nextTurn()
  assert.equal(result.error, 'Unsupported arc at line 12.')
  tracker.update(gateway, packet('first'))
  assert.equal(attempts, 1)
  tracker.retry()
  await nextTurn()
  assert.equal(attempts, 2)
  tracker.update(gateway, { ...packet('first'), source: 'simulated-moonraker' })
  assert.equal(result.status, 'idle')
})

test('only fresh, homed, connected motion-report coordinates refine the print path', () => {
  const snapshot = packet('active')
  assert.equal(measuredPrintPosition(snapshot), snapshot.motion.print_position)
  for (const change of [{ sample_age_ms: 2001 }, { homed_axes: 'xy' }, { position_source: 'toolhead' }, { print_position: null }]) {
    assert.equal(measuredPrintPosition({ ...snapshot, motion: { ...snapshot.motion, ...change } }), null)
  }
  assert.equal(measuredPrintPosition({ ...snapshot, connection: { moonraker: 'disconnected' } }), null)
})

test('identical printer progress is published once across unrelated telemetry updates', async () => {
  const views = []
  const tracker = createLivePrintTracker({
    loadFile: async () => new Blob(), parseFile: async () => ({ moves: [] }),
    sample: (_, state) => ({ moveIndex: 0, progress: state.position.x / 10, filePosition: state.filePosition, source: 'position' }),
    onChange: view => views.push(view),
  })
  const initial = packet('active')
  tracker.update(gateway, initial)
  await nextTurn()
  const first = views.at(-1)
  for (let i = 0; i < 10; i++) {
    tracker.update(gateway, { ...packet('active'), heaters: { nozzle: { actual: 200 + i } } })
  }
  assert.equal(views.length, 2) // loading, then the first actual position
  assert.equal(views.at(-1), first)
  const next = packet('active')
  next.motion.print_position.x = 9
  tracker.update(gateway, next)
  assert.equal(views.at(-1).sample.progress, 0.9)
  next.job.file_position++
  tracker.update(gateway, next)
  assert.equal(views.at(-1).sample.filePosition, 19)
  assert.equal(views.length, 4)
})
