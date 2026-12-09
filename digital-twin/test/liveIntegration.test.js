import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGcode } from '../src/lib/gcodePlayback.js'
import { createLivePrintTracker, readActiveGcode } from '../src/lib/livePrintJob.js'
import { createPrintToolpath } from '../src/lib/twinToolpath.js'
import { hostedViewerGateway } from '../src/lib/telemetry.js'

test('the OS viewer uses a same-origin WebSocket with the printer interface port', () => {
  assert.equal(hostedViewerGateway(new URL('http://printer.local:8080/digital-twin/?model=xlt')),
    'ws://printer.local:8080/digital-twin/telemetry')
  assert.equal(hostedViewerGateway(new URL('https://printer.local/digital-twin/')),
    'wss://printer.local/digital-twin/telemetry')
})

test('a live job joins mid-print, pauses, and deposits on the selected tool as byte updates arrive', async () => {
  const lines = ['; pièce', 'G90', 'M83', 'G0 X100 Y100 Z0.4 F6000',
    'G1 X140 E2', 'T1', 'G0 Y140', 'G1 X100 E2']
  const source = lines.join('\r\n') + '\r\n'
  const bytes = new TextEncoder().encode(source)
  const cursor = count => Buffer.byteLength(lines.slice(0, count).join('\r\n') + '\r\n')
  const endpoint = 'ws://127.0.0.1:8765/telemetry'
  const job = { file: 'calibration/pièce.gcode', id: 'test-print-1', file_size: bytes.length }
  const requests = []
  class FileStream {
    constructor(url) {
      requests.push(url)
      queueMicrotask(() => {
        this.onopen()
        this.onmessage({data: JSON.stringify({type:'start', id:job.id, file:job.file, size:bytes.length})})
        // Split within the UTF-8 comment to exercise binary transport and byte offsets.
        this.onmessage({data: bytes.slice(0, 5).buffer})
        this.onmessage({data: bytes.slice(5).buffer})
        this.onmessage({data: JSON.stringify({type:'end', id:job.id, bytes:bytes.length})})
      })
    }
    close() {}
  }
  let view
  let reportReady
  const ready = new Promise((resolve, reject) => {
    reportReady = next => {
      if (next.status === 'ready') resolve()
      if (next.status === 'error') reject(new Error(next.error))
    }
  })
  const tracker = createLivePrintTracker({
    loadFile: (url, file, signal) => readActiveGcode(url, file, signal, FileStream),
    parseFile: async blob => parseGcode(await blob.text()),
    onChange(next) {
      view = next
      reportReady(next)
    },
  })
  const update = (state, lineCount, x, y, extruder) => tracker.update(endpoint, {
    source:'moonraker', connection:{moonraker:'connected', klipper:'ready'},
    motion:{print_position:{x, y, z:0.4}, position_source:'motion_report', homed_axes:'xyz',
      sample_age_ms:5, active_extruder:extruder},
    job:{...job, state, file_position:cursor(lineCount)},
  })

  update('printing', 5, 120, 100, 'extruder')
  await ready
  const path = createPrintToolpath(view.program)
  try {
    const [completed, partial] = path.group.children
    path.reveal(view.sample)
    assert.equal(completed.count, 0)
    assert.equal(partial.count, 1)
    assert.equal(view.sample.progress, 0.5)
    const firstTime = view.sample.time
    update('paused', 5, 120, 100, 'extruder')
    assert.equal(view.sample.time, firstTime)
    update('printing', 8, 120, 140, 'extruder1')
    path.reveal(view.sample)
    assert.equal(completed.count, 1)
    assert.equal(partial.count, 1)
    assert.equal(view.sample.tool, 1)
    update('complete', 8, 100, 140, 'extruder1')
    path.reveal(view.sample)
    assert.equal(completed.count, 2)
    assert.equal(partial.count, 0)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].pathname, '/active-gcode')
    assert.equal(requests[0].searchParams.get('job'), job.id)
  } finally {
    tracker.clear()
    path.dispose()
  }
  assert.equal(view.status, 'idle')
})
