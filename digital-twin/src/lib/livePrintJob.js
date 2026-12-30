import { sampleLivePrint } from './livePrintProgress.js'
import { readPrintMove } from './printMoveStore.js'

const trackedStates = ['printing', 'paused', 'complete']
const idle = () => ({ status: 'idle', program: null, sample: null, error: '' })

export function liveJobMetrics(job, program, sample) {
  const positive = value => Number.isInteger(value) && value > 0
  const validTime = value => Number.isFinite(value) && value >= 0
  const active = trackedStates.includes(job.state)
  const moveIndex = sample && sample.progress === 0 ? sample.moveIndex - 1 : sample?.moveIndex
  const parsedLayer = active ? readPrintMove(program?.moves, moveIndex)?.layer : null
  const layer = positive(job.layer) ? job.layer
    : Number.isInteger(parsedLayer) && parsedLayer >= 0 ? parsedLayer + 1 : null
  const totalLayers = positive(job.total_layers) ? job.total_layers
    : active && positive(program?.layerCount) ? program.layerCount : null
  let remaining = validTime(job.remaining_s) ? job.remaining_s : null
  let timeBasis = null
  if (remaining === null && active) {
    if (job.state === 'complete') remaining = 0
    else if (validTime(sample?.time) && program?.duration > 0) {
      const duration = program.estimatedDuration > 0 ? program.estimatedDuration : program.duration
      remaining = duration * (1 - Math.min(1, sample.time / program.duration))
      timeBasis = program.estimatedDuration > 0 ? 'Slicer estimate' : 'Commanded-motion estimate'
    }
  }
  return { layer, totalLayers, remaining, timeBasis,
    layerEstimated: layer !== null && !positive(job.layer) }
}

// Klipper can report a queued destination or a stale pose after a disconnect.
// Only a recent measured position can refine the byte cursor or drive the head.
export function measuredPrintPosition(packet) {
  const { motion, connection } = packet
  if (connection?.moonraker !== 'connected' || connection?.klipper !== 'ready'
      || motion?.position_source !== 'motion_report' || !Number.isFinite(motion.sample_age_ms)
      || motion.sample_age_ms < 0 || motion.sample_age_ms > 2000
      || !['x', 'y', 'z'].every(axis => motion.homed_axes?.includes(axis) && Number.isFinite(motion.print_position?.[axis]))) return null
  return motion.print_position
}

export function readActiveGcode(gateway, job, signal, Socket = WebSocket) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const url = new URL(gateway, globalThis.location?.href)
    url.pathname = url.pathname.replace(/[^/]*$/, 'active-gcode')
    url.search = ''
    url.searchParams.set('job', job.id)
    const socket = new Socket(url)
    socket.binaryType = 'arraybuffer'
    const chunks = []
    let expectedSize = null, bytes = 0, started = false, timer
    const stop = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
    }
    const fail = error => { stop(); reject(error) }
    const abort = () => fail(signal.reason)
    const armTimeout = () => {
      clearTimeout(timer)
      timer = setTimeout(() => fail(new Error('The gateway stopped sending the print file.')), 30000)
    }
    signal.addEventListener('abort', abort, { once: true })
    socket.onclose = () => fail(new Error('The print file download was interrupted.'))
    socket.onerror = () => fail(new Error('Could not connect to the gateway to read the print file.'))
    socket.onopen = armTimeout
    socket.onmessage = ({ data }) => {
      armTimeout()
      try {
        if (data instanceof ArrayBuffer) {
          if (!started) throw new Error('The gateway sent file data before identifying the print.')
          bytes += data.byteLength
          if (expectedSize !== null && bytes > expectedSize) throw new Error('The print file size changed during download.')
          chunks.push(data)
          return
        }
        const message = JSON.parse(data)
        if (message.type === 'error') throw new Error(message.message || 'The gateway could not read the active print file.')
        if (message.id !== job.id) throw new Error('The printer changed jobs during download.')
        if (message.type === 'start' && !started && message.file === job.file) {
          if (message.size != null && (!Number.isSafeInteger(message.size) || message.size < 0)) throw new Error('The gateway reported an invalid file size.')
          expectedSize = message.size ?? null
          started = true
        } else if (message.type === 'end' && started && message.bytes === bytes && (expectedSize === null || bytes === expectedSize)) {
          const file = new Blob(chunks, { type: 'application/octet-stream' })
          stop()
          resolve(file)
        } else throw new Error('The gateway returned an incomplete or different print file.')
      } catch (error) { fail(error) }
    }
    armTimeout()
  })
}

// One parsed file per active job. Telemetry continues to update while downloads
// and parsing are in flight, so a viewer joining mid-print uses the newest cursor.
export function createLivePrintTracker({ loadFile = readActiveGcode, parseFile, sample = sampleLivePrint, onChange }) {
  let view = idle(), packet = null, endpoint = null, id = null, active = null
  let retryAt = 0, retryDelay = 2000
  function publish(next) { view = next; onChange(next) }
  function clear() {
    active?.abort()
    active = packet = endpoint = id = null
    retryAt = 0
    retryDelay = 2000
    if (view.status !== 'idle') publish(idle())
  }
  function publishProgress(program) {
    const { job, motion } = packet
    const tool = motion.active_extruder === 'extruder' ? 0 : motion.active_extruder === 'extruder1' ? 1 : null
    const progress = sample(program, {
      state: job.state, filePosition: job.file_position, position: measuredPrintPosition(packet), tool,
    }, view.sample)
    // Position and time are fixed by the move and fraction within this program.
    // Heater updates and gateway heartbeats must not wake the 3D path renderer.
    const last = view.sample
    if (view.program === program && (last === progress || (last && progress
      && last.moveIndex === progress.moveIndex && last.progress === progress.progress
      && last.filePosition === progress.filePosition && last.source === progress.source))) return
    publish({ status: 'ready', program, sample: progress, error: '' })
  }
  async function load() {
    const request = new AbortController()
    active = request
    retryAt = 0
    publish({ status: 'loading', program: null, sample: null, error: '' })
    let downloading = true
    try {
      const file = await loadFile(endpoint, packet.job, request.signal)
      if (active !== request) return
      downloading = false
      const program = await parseFile(file, request.signal)
      if (active === request) publishProgress(program)
    } catch (error) {
      if (active !== request || request.signal.aborted) return
      if (downloading) {
        retryAt = Date.now() + retryDelay
        retryDelay = Math.min(60000, retryDelay * 2)
      }
      publish({ status: 'error', program: null, sample: null, error: error.message || 'Could not load the active print file.' })
    } finally {
      if (active === request) active = null
    }
  }
  function update(gateway, snapshot) {
    const { job, connection, source } = snapshot
    if (!gateway || source !== 'moonraker' || connection?.moonraker !== 'connected' || connection.klipper !== 'ready'
        || !job?.id || !job.file || !trackedStates.includes(job.state)) {
      clear()
      return
    }
    if (gateway !== endpoint || job.id !== id || job.file !== packet?.job.file) {
      clear()
      endpoint = gateway
      id = job.id
      packet = snapshot
      void load()
      return
    }
    packet = snapshot
    if (view.status === 'ready') publishProgress(view.program)
    else if (retryAt && Date.now() >= retryAt) void load()
  }
  function retry() { if (packet && view.status === 'error') void load() }
  return { update, clear, retry }
}
