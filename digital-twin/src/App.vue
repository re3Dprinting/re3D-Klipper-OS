<template>
<div class="shell">
  <main class="main">
    <header class="header">
      <h1>Digital Twin <span>{{ sceneMachine.id }}</span></h1>
      <div class="header-actions">
        <span class="connection-pill" role="status"><span :class="['status-dot', program || offlineSimulation ? 'file-mode' : streaming ? '' : 'bad']"></span>{{ program ? 'FILE SIMULATION' : connectionLabel }}</span>
        <label v-if="offlineSimulation" class="printer-picker">Printer <select v-model="selectedCadModel" @change="useConfiguredModel"><option v-for="(model, key) in printerModels" :key="key" :value="key">{{ model.label }}</option></select></label>
        <input ref="modelInput" type="file" accept=".glb" hidden @change="openPrinterModel">
        <button type="button" class="outline-btn" :disabled="jogInFlight" @click="modelInput.click()">Open printer model</button>
        <input ref="fileInput" type="file" accept=".gcode,.gco,.g,.nc,text/plain" hidden @change="openGcode">
        <button type="button" class="outline-btn" :disabled="jogInFlight" @click="fileInput.click()">Open G-code</button>
        <button class="outline-btn" @click="showSettings=!showSettings">View settings</button>
      </div>
    </header>
    <div class="content">
      <div v-if="showSettings" class="settings"><label><input type="checkbox" v-model="renderEnabled"/> Enable browser 3D rendering</label><label><input type="checkbox" :checked="animateFans ?? !reduceFanMotion" @change="animateFans = $event.target.checked"/> Animate fans</label><label v-if="!offlineSimulation">Printer model <select v-model="selectedCadModel" :disabled="jogInFlight" @change="useConfiguredModel"><option value="auto">Automatic ({{ sceneMachine.name }})</option><option value="configured">{{ configuredCadLabel }}</option><option value="xlt">GB4 XLT</option><option value="terabot">Terabot</option><option v-for="(model, key) in fgfModels" :key="key" :value="key">{{ model.label }}</option></select></label><label v-if="!program && !localCad && !cadUrl"><input type="checkbox" v-model="trailEnabled"/> Show recent motion trail</label><span v-if="sourceDemo && !program">Motion samples: 5 Hz in mock mode</span><button v-if="localCad" class="outline-btn" @click="useConfiguredModel">{{ cadUrl ? 'Restore selected printer model' : 'Close printer model' }}</button></div>
      <div v-if="loadingFile || fileError" class="file-notice" :role="fileError ? 'alert' : 'status'">
        <span>{{ fileError || `Reading ${loadingFile}…` }}</span>
        <button v-if="loadingFile" class="outline-btn" @click="cancelRead">Cancel</button>
        <button v-else class="outline-btn" @click="fileError = ''">Dismiss</button>
      </div>
      <section v-if="!program && !offlineSimulation" class="kpi-grid">
        <div class="kpi"><span class="kpi-label">MACHINE STATUS <span class="kpi-symbol">●</span></span><div class="kpi-value" :class="{green: streaming}">{{ (state.job.state || 'unknown').toUpperCase() }}</div><div class="kpi-foot">Klipper: {{ state.connection.klipper || 'unknown' }}</div></div>
        <div class="kpi"><span class="kpi-label">PRINT PROGRESS <span class="kpi-symbol">◴</span></span><div class="kpi-value">{{ progress }}</div><div class="mini-progress"><div :style="{width: progressWidth}"></div></div></div>
        <div class="kpi"><span class="kpi-label">CURRENT LAYER <span class="kpi-symbol">▤</span></span><div class="kpi-value">{{ jobMetrics.layer ?? '—' }} <small>/ {{ jobMetrics.totalLayers ?? '—' }}</small></div><div class="kpi-foot">{{ jobMetrics.layerEstimated ? 'Toolpath estimate · ' : '' }}{{ reading(state.motion.position?.z, 1, ' mm') }} Z position</div></div>
        <div class="kpi"><span class="kpi-label">EST. REMAINING <span class="kpi-symbol">◷</span></span><div class="kpi-value" :title="jobMetrics.timeBasis">{{formatDuration(jobMetrics.remaining)}}</div><div class="kpi-foot">{{ jobMetrics.timeBasis ? jobMetrics.timeBasis + ' · ' : '' }}Elapsed: {{formatDuration(state.job.elapsed_s)}}</div></div>
      </section>
      <div class="two-col">
        <section class="panel scene-panel">
          <TwinScene v-if="localCad || cadUrl || (!program && !sourceDemo && state.machine.model === 'GB4' && hasPose)"
            :key="localCad ? localCadRevision : (cadUrl || `${sceneMachine.volume.x}/${sceneMachine.volume.y}/${sceneMachine.volume.z}`)"
            :program="program" :simulation-time="playhead" :playback-rate="playing ? speed : 0" :offline-simulation="offlineSimulation"
            :live-job="!program && status === 'live' && realPrintActive" :live-state="state.job.state"
            :live-program="program ? null : liveView.program" :live-sample="program ? null : liveView.sample"
            :live-position="program ? null : livePosition"
            :position="program ? sample?.position : state.motion.position" :volume="sceneMachine.volume" :model-name="sceneMachine.name"
            :motion-sample-time="program ? null : state.motion.sample_time_ms" :motion-sample-age="program ? null : state.motion.sample_age_ms"
            :enabled="renderEnabled" :show-trail="!program && trailEnabled"
            :heaters="program ? emptyReadings : state.heaters" :active-extruder="program ? null : state.motion.active_extruder"
            :fans="program ? emptyReadings : state.fans" :animate-fans="animateFans"
            :part-fan-rated-rpm="program ? playbackProfile.partFanRatedRpm : state.fans.part_cooling?.rated_rpm"
            :hotend-fan-rated-rpm="program ? playbackProfile.hotendFanRatedRpm : state.fans.hotend_cooling?.rated_rpm"
            :motors="program ? emptyReadings : state.motion.motors"
            :drive-sample="driveSample" :drive-mm-per-rev="playbackProfile?.drivePitches ?? liveDrivePitches"
            :telemetry-available="!program && streaming"
            :cad-file="localCad" :cad-url="sceneCadUrl" :cad-label="cadLabel" :cad-telemetry-status="program ? 'simulated' : cadTelemetryStatus"
            :cad-axis-minimum="program ? playbackProfile.minimum : state.motion.axis_minimum"
            :cad-axis-maximum="program ? playbackProfile.maximum : state.motion.axis_maximum"
            :xy-jog="xyJog" :jog-points="fgfSelected || program || localCad || realPrintActive ? null : state.xy_jog_points"
            :jog-commissioning="!fgfSelected && !program && !localCad && !realPrintActive && state.xy_jog_commissioning === true"
            :jog-speed="state.xy_jog_speed_mm_s"
            :emergency-stop="emergencyStop" @playback-ready="playbackReady = $event"/>
          <div v-else-if="program || sourceDemo" class="scene-root text-placeholder" role="status"><p>Open a printer model (.glb).</p></div>
          <div v-else class="scene-root text-placeholder">{{ state.machine.model !== 'GB4' ? 'No model for this machine.' : 'Waiting for a homed XYZ position.' }}</div>
        </section>
        <div v-if="program" class="right-stack">
          <section class="panel playback-panel" aria-labelledby="playback-heading">
            <div class="panel-heading"><h2 id="playback-heading" class="section-title">G-code playback</h2>
              <span class="playback-state" role="status">{{ playing ? 'Playing' : playhead >= program.duration ? 'Complete' : playhead > 0 ? 'Paused' : 'Ready' }}</span>
            </div>
            <div class="playback-body">
              <div class="playback-filename" :title="filename">{{ filename }}</div>
              <div class="playback-time"><span>{{ clock(playhead) }} / {{ clock(program.duration) }}</span><strong>{{ Math.floor(100 * playhead / program.duration) }}%</strong></div>
              <input class="playback-scrub" type="range" aria-label="Simulation time" :aria-valuetext="clock(playhead)" min="0"
                :max="program.duration" step="any" :value="playhead" @input="seek($event.target.valueAsNumber)">
              <div class="playback-controls">
                <button class="outline-btn playback-button" :disabled="!playbackReady" @click="togglePlay">{{ playing ? 'Pause' : playhead >= program.duration ? 'Replay' : 'Play' }}</button>
                <label>Speed <select v-model.number="speed"><option v-for="rate in [0.25, 1, 2, 5, 10, 50, 100]" :key="rate" :value="rate">{{ rate }}×</option></select></label>
              </div>
              <div class="telemetry-title">SIMULATED TOOLHEAD <span>mm</span></div>
              <div class="coords"><div v-for="axis in ['x','y','z']" :key="axis"><span>{{ axis.toUpperCase() }}</span><strong>{{ reading(sample?.position[axis], 1) }}</strong></div></div>
              <div class="misc-stats">
                <div><span>Active tool</span><b>T{{ sample?.tool ?? 0 }}</b></div>
                <div><span>G-code line</span><b>{{ currentMove?.lineNumber ?? '—' }}</b></div>
                <div><span>Move type</span><b>{{ moveType }}</b></div>
              </div>
              <button class="outline-btn" @click="closePlayback">{{ offlineSimulation ? 'Close G-code' : sourceDemo ? 'Return to demo' : 'Return to telemetry' }}</button>
            </div>
          </section>
        </div>
        <div v-else-if="offlineSimulation" class="right-stack">
          <section class="panel">
            <div class="panel-heading"><h2 class="section-title">G-code simulation</h2></div>
            <div class="playback-body"><p>Choose a printer and open a G-code file.</p></div>
          </section>
        </div>
        <div v-else class="right-stack">
          <section class="panel telemetry-panel">
            <div class="panel-heading"><div class="section-title">Telemetry</div><span v-if="streaming" class="stream-indicator">● STREAMING</span></div>
            <div class="telemetry-body">
              <div class="telemetry-title">TOOLHEAD POSITION <span>mm</span></div>
              <div class="coords"><div v-for="axis in ['x','y','z']" :key="axis"><span>{{axis.toUpperCase()}}</span><strong>{{ reading(state.motion.position?.[axis], 1) }}</strong></div></div>
              <div class="telemetry-separator"></div><div class="telemetry-title">THERMAL CONTROL <span>°C</span></div>
              <template v-for="{ key, label, limit, style } in thermals" :key="key">
                <div class="temp-line"><div class="temp-label"><span :class="['temp-dot', style === 'hot' ? 'orange' : 'teal']"></span><span>{{ label }}</span></div><div class="temp-value">{{ reading(state.heaters[key]?.actual, 1) }} <small>/ {{ state.heaters[key]?.target ?? '—' }}</small></div></div>
                <div class="thermal-track"><div :class="style" :style="{width: bar(state.heaters[key]?.actual, limit)}"></div></div>
              </template>
              <div class="telemetry-separator"></div>
              <div class="misc-stats">
                <div><span>Toolhead speed</span><b>{{ reading(state.motion.speed_mm_s, 0, ' mm/s') }}</b></div>
                <div><span>Homed axes</span><b>{{ typeof state.motion.homed_axes === 'string' ? state.motion.homed_axes.toUpperCase() || 'None' : '—' }}</b></div>
                <div><span>Extruding</span><b>{{ state.motion.extruding === true ? 'YES' : state.motion.extruding === false ? 'NO' : '—' }}</b></div>
              </div>
            </div>
          </section>
          <section class="panel current-job">
            <div class="panel-heading"><div class="section-title">Current production job</div><span v-if="['printing','paused'].includes(state.job.state)" class="tag-blue">ACTIVE JOB</span></div>
            <div class="job-body"><div class="job-illustration">▧</div><div><div class="job-name" :title="state.job.file || 'No job reported'">{{ state.job.file || 'No job reported' }}</div><div class="job-muted">G-code · {{state.machine.name}} · {{state.machine.id}}</div><div class="job-progress"><div :style="{width: progressWidth}"></div></div></div><span class="job-percent">{{ progress }}</span></div>
            <div v-if="livePathStatus" class="live-path-status" role="status">
              <span>{{ livePathStatus }}</span>
              <button v-if="liveView.status === 'error'" class="outline-btn" @click="liveTracker.retry()">Retry</button>
            </div>
          </section>
        </div>
      </div>
      <div v-if="sourceDemo && !program" class="bottom-grid"><section class="panel events"><div class="panel-heading"><div class="section-title">Recent events</div><span class="tag-muted">LAST 24H</span></div><div class="events-body"><div><span class="event-point success"></span><span>Printer ready</span><time>09:12</time></div><div><span class="event-point success"></span><span>Print started</span><time>09:18</time></div><div><span class="event-point"></span><span>Target temperature reached</span><time>09:23</time></div></div></section></div>
    </div>
  </main>
</div>
</template>
<script setup>
import {computed,ref,shallowRef,watch,onMounted,onBeforeUnmount} from 'vue'
import TwinScene from './components/TwinScene.vue'
import {MockTelemetry,GatewayTelemetry,emptyTelemetry,formatDuration,requestPrinterAction,localViewerGateway,drivePitches,createLiveDriveReader} from './lib/telemetry.js'
import { DRIVE_SAMPLE_HOLD_MS } from './lib/extruderDrive.js'
import {samplePlayback} from './lib/gcodePlayback.js'
import {readPrintMove} from './lib/printMoveStore.js'
import {createLivePrintTracker,liveJobMetrics,measuredPrintPosition} from './lib/livePrintJob.js'
import {printerModels,simulationProfile} from './lib/printerModels.js'
const offlineSimulation = import.meta.env.VITE_OFFLINE_SIMULATOR === 'true'
const configuredGateway = offlineSimulation ? null : import.meta.env.VITE_TELEMETRY_WS_URL
const gateway = offlineSimulation ? null : configuredGateway || localViewerGateway(globalThis.location)
const configuredCadUrl = offlineSimulation ? null : import.meta.env.VITE_GB4_CAD_URL
const configuredCadLabel = !configuredCadUrl || configuredCadUrl === '/cad/gigabot-4-regular.glb' ? 'GB4 Regular' : 'Configured model'
const requestedCadModel = new URLSearchParams(globalThis.location.search).get('model')
const fgfModels = Object.fromEntries(Object.entries(printerModels).filter(([, model]) => model.process === 'fgf'))
const validCadModel = ['auto', 'configured', 'xlt', 'terabot', ...Object.keys(fgfModels)].includes(requestedCadModel)
if (requestedCadModel && !validCadModel) console.warn('Unrecognized printer model in URL; using Automatic.')
const selectedCadModel = ref(validCadModel && (!offlineSimulation || printerModels[requestedCadModel])
  ? requestedCadModel : offlineSimulation ? 'configured' : 'auto')
watch(selectedCadModel, model => {
  const url = new URL(globalThis.location.href)
  if (model === 'auto') url.searchParams.delete('model')
  else url.searchParams.set('model', model)
  globalThis.history.replaceState(globalThis.history.state, '', url)
})
const activeCadModel = computed(() => selectedCadModel.value === 'auto'
  ? offlineSimulation ? 'configured' : ['xlt', 'terabot'].includes(sceneMachine.value.variant)
    ? sceneMachine.value.variant : 'configured' : selectedCadModel.value)
const fgfSelected = computed(() => Boolean(fgfModels[activeCadModel.value]))
const cadUrl = computed(() => fgfModels[activeCadModel.value]?.url ?? (activeCadModel.value === 'terabot' ? '/cad/terabot.glb'
  : activeCadModel.value === 'xlt' ? '/cad/gigabot-4-xlt.glb' : configuredCadUrl ?? '/cad/gigabot-4-regular.glb'))
const cadLabel = computed(() => fgfModels[activeCadModel.value]?.label.toUpperCase() ?? (activeCadModel.value === 'terabot' ? 'TERABOT'
  : activeCadModel.value === 'xlt' ? 'GIGABOT 4 XLT' : configuredCadLabel.toUpperCase()))
const approximateLiveCad = import.meta.env.VITE_GB4_APPROXIMATE_LIVE === 'true'
const sourceDemo = !offlineSimulation && !gateway
const state = ref(emptyTelemetry())
const fileInput = ref(null)
const modelInput = ref(null)
const localCad = shallowRef(null)
const localCadRevision = ref(0)
const filename = ref('')
const loadingFile = ref('')
const fileError = ref('')
const jogInFlight = ref(false)
const program = shallowRef(null)
const playbackProfile = shallowRef(null)
const playbackReady = ref(false)
const driveSample = shallowRef(null)
const readLiveDrive = createLiveDriveReader()
const liveDrivePitches = computed(previous => {
  const pitches = drivePitches(state.value)
  return previous && pitches.every((pitch, i) => pitch === previous[i]) ? previous : pitches
})
let receivedAt = 0
let driveExpiry
const sceneCadUrl = computed(() => localCad.value ? '' : cadUrl.value)
const sceneMachine = computed(() => playbackProfile.value?.machine ??
  (offlineSimulation ? simulationProfile(activeCadModel.value).machine : state.value.machine))
const emptyReadings = Object.freeze({})
const playhead = ref(0)
const playing = ref(false)
const speed = ref(1)
const sample = computed(() => program.value ? samplePlayback(program.value, playhead.value) : null)
const currentMove = computed(() => readPrintMove(program.value?.moves, sample.value?.moveIndex))
const moveType = computed(() => {
  const move = currentMove.value
  if (!move) return '—'
  if (move.extruding) return 'Depositing'
  const { start, end } = move
  return start.x === end.x && start.y === end.y && start.z === end.z ? 'Stationary' : 'Travel'
})
let localRead = null
let animation = null
let previousFrame = 0

function openPrinterModel(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || jogInFlight.value) return
  if (!/\.glb$/i.test(file.name) || file.size > 64 * 1024 ** 2) {
    fileError.value = 'Choose a .glb printer model no larger than 64 MB.'
    return
  }
  pause()
  playbackReady.value = false
  fileError.value = ''
  localCad.value = file
  localCadRevision.value++
}

function useConfiguredModel() {
  pause()
  playbackReady.value = false
  localCad.value = null
  if (offlineSimulation && program.value) playbackProfile.value = simulationProfile(activeCadModel.value)
}

function cancelRead() {
  localRead?.abort()
  localRead = null
  loadingFile.value = ''
}

function parsePrintFile(file, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const reader = new Worker(new URL('./lib/gcodePlayback.worker.js', import.meta.url), { type: 'module' })
    const finish = () => { signal.removeEventListener('abort', abort); reader.terminate() }
    const abort = () => { finish(); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    reader.onmessage = ({ data }) => {
      finish()
      if (data.error) reject(new Error(data.error))
      else resolve(data.program)
    }
    reader.onerror = () => { finish(); reject(new Error('Could not read the G-code file.')) }
    reader.onmessageerror = () => { finish(); reject(new Error('Could not receive the parsed G-code file.')) }
    try { reader.postMessage(file) } catch (error) { finish(); reject(error) }
  })
}

async function openGcode(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || jogInFlight.value) return
  cancelRead()
  pause()
  fileError.value = ''
  loadingFile.value = file.name
  const { machine, motion } = state.value
  const profile = offlineSimulation ? simulationProfile(activeCadModel.value) : playbackProfile.value ?? { machine, minimum: motion.axis_minimum, maximum: motion.axis_maximum,
    drivePitches: liveDrivePitches.value, partFanRatedRpm: state.value.fans.part_cooling?.rated_rpm ?? null,
    hotendFanRatedRpm: state.value.fans.hotend_cooling?.rated_rpm ?? null }
  const request = new AbortController()
  localRead = request
  try {
    const parsed = await parsePrintFile(file, request.signal)
    if (localRead !== request) return
    pause()
    playbackProfile.value = offlineSimulation ? simulationProfile(activeCadModel.value) : profile
    program.value = parsed
    filename.value = file.name
    playbackReady.value = false
    playhead.value = 0
  } catch (error) {
    if (localRead === request) fileError.value = error.message || 'Could not read the G-code file.'
  } finally {
    if (localRead === request) { localRead = null; loadingFile.value = '' }
  }
}

function pause() {
  playing.value = false
  if (animation !== null) cancelAnimationFrame(animation)
  animation = null
}

function advance(now) {
  if (!playing.value || !program.value) return
  playhead.value = Math.min(program.value.duration, playhead.value + (now - previousFrame) / 1000 * speed.value)
  previousFrame = now
  if (playhead.value >= program.value.duration) pause()
  else animation = requestAnimationFrame(advance)
}

function togglePlay() {
  if (!program.value || !playbackReady.value) return
  if (playing.value) return pause()
  if (playhead.value >= program.value.duration) playhead.value = 0
  previousFrame = performance.now()
  playing.value = true
  animation = requestAnimationFrame(advance)
}

function seek(seconds) {
  if (!program.value || !Number.isFinite(seconds)) return
  pause()
  playhead.value = Math.min(program.value.duration, Math.max(0, seconds))
}

function closePlayback() {
  cancelRead()
  pause()
  program.value = null
  playbackProfile.value = null
  playbackReady.value = false
  filename.value = ''
  fileError.value = ''
  playhead.value = 0
}

function pauseInBackground() {
  if (document.hidden) pause()
}

function clock(seconds) {
  const whole = Math.floor(seconds)
  const minutes = Math.floor(whole / 60)
  const sec = String(whole % 60).padStart(2, '0')
  return minutes < 60 ? `${minutes}:${sec}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${sec}`
}
const status=ref(offlineSimulation ? 'offline' : 'connecting'),showSettings=ref(false),renderEnabled=ref(true),trailEnabled=ref(true)
const animateFans = ref(null)
const fanMotionPreference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
const reduceFanMotion = ref(fanMotionPreference?.matches ?? false)
function updateFanMotionPreference(event) { reduceFanMotion.value = event.matches }
const streaming = computed(() => ['demo', 'live'].includes(status.value))
watch([state, status, program], () => {
  const now = performance.now()
  const packet = status.value === 'live' && !program.value ? state.value : null
  const next = readLiveDrive(packet, receivedAt, now)
  const prev = driveSample.value
  if (prev && next && prev.timeMs === next.timeMs && prev.tool === next.tool && prev.velocityMmS === next.velocityMmS
      && prev.positionTimeMs === next.positionTimeMs && prev.positionMm === next.positionMm
      && prev.mmPerRev === next.mmPerRev && prev.basis === next.basis
      && prev.motorRpm === next.motorRpm) return
  clearTimeout(driveExpiry)
  driveSample.value = next
  if (next) {
    driveExpiry = setTimeout(() => { driveSample.value = null }, DRIVE_SAMPLE_HOLD_MS - next.ageMs - (now - receivedAt))
  }
})
const liveView = shallowRef({ status: 'idle', program: null, sample: null, error: '' })
const jobMetrics = computed(() => liveJobMetrics(state.value.job, liveView.value.program, liveView.value.sample))
const liveTracker = createLivePrintTracker({ parseFile: parsePrintFile, onChange: value => { liveView.value = value } })
const realPrintActive = computed(() => state.value.source === 'moonraker' && ['printing', 'paused'].includes(state.value.job.state))
const livePosition = computed(() => status.value === 'live' ? measuredPrintPosition(state.value) : null)
const livePathStatus = computed(() => {
  const { status: phase, sample: cursor, program: activeProgram, error } = liveView.value
  if (phase === 'loading') return 'Loading the active G-code file…'
  if (phase === 'error') return error
  if (phase === 'ready') {
    if (!cursor) return 'Waiting for the printer’s file position.'
    if (state.value.job.state === 'complete') return 'Print complete.'
    const line = readPrintMove(activeProgram.moves, cursor.moveIndex).lineNumber
    return `Live toolpath · near G-code line ${line.toLocaleString()}`
  }
  return realPrintActive.value && status.value === 'live' && !('id' in state.value.job)
    ? 'This gateway does not report live toolpath data.' : ''
})
watch([state, status, program, loadingFile], () => {
  if (program.value || loadingFile.value || status.value !== 'live') liveTracker.clear()
  else liveTracker.update(gateway, state.value)
})
const connectionLabel = computed(() => offlineSimulation ? 'OFFLINE SIMULATOR' : status.value === 'demo' ? 'SIMULATED DATA'
  : status.value !== 'live' ? status.value.toUpperCase()
    : state.value.source === 'simulated-moonraker' ? 'SIMULATED MOONRAKER' : 'LIVE TELEMETRY')
const hasPose = computed(() => streaming.value && !!state.value.motion.position
  && typeof state.value.motion.homed_axes === 'string'
  && ['x','y','z'].every(axis => state.value.motion.homed_axes.includes(axis)))
const cadTelemetryStatus = computed(() => {
  if (!streaming.value || !['GB4', 'Terabot'].includes(state.value.machine.model)) return 'waiting'
  if (sourceDemo || state.value.source === 'simulated-moonraker') return hasPose.value ? 'simulated' : 'waiting'
  if ((!approximateLiveCad && !state.value.xy_jog_points) || state.value.source !== 'moonraker') return 'uncalibrated'
  return hasPose.value ? 'approximate-live' : 'waiting'
})
const xyJog = computed(() => state.value.machine.model === 'GB4' && activeCadModel.value === 'configured' && !program.value && !loadingFile.value && sceneCadUrl.value && configuredCadUrl && configuredGateway && cadTelemetryStatus.value === 'approximate-live' &&
  Number.isFinite(state.value.xy_jog_speed_mm_s) && state.value.xy_jog_speed_mm_s >= 3 &&
  state.value.xy_jog_points && ['standby', 'complete', 'cancelled'].includes(state.value.job.state)
  ? async (target) => {
    if (program.value || loadingFile.value || localCad.value || realPrintActive.value || jogInFlight.value) throw new Error('Printer jog unavailable.')
    const [a, b] = state.value.xy_jog_points
    const timeout = 1000 * (15 + Math.hypot(b[2] - a[2], b[3] - a[3]) / state.value.xy_jog_speed_mm_s)
    jogInFlight.value = true
    try {
      return await requestPrinterAction(gateway, '/jog-xy', { x: target.x, y: target.y }, timeout, (sent) =>
        sent ? 'Jog result unknown. Check the printer before trying again.' : 'Could not connect to the jog gateway. No move was sent.')
    } finally {
      jogInFlight.value = false
    }
  }
  : null)
const emergencyStop = computed(() => !fgfSelected.value && !program.value && sceneCadUrl.value && configuredCadUrl && configuredGateway && state.value.source === 'moonraker' && state.value.xy_jog_points
  ? () => requestPrinterAction(gateway, '/emergency-stop', { stop: true }, 6500,
    () => "Stop not confirmed. Use the printer's physical stop immediately.")
  : null)
const reading = (value, digits, unit = '') => Number.isFinite(value) ? value.toFixed(digits) + unit : '—'
const bar = (value, limit) => Number.isFinite(value) ? `${Math.max(0, Math.min(100, value / limit * 100))}%` : '0%'
const progress = computed(() => reading(Number.isFinite(state.value.job.progress) ? 100 * state.value.job.progress : null, 1, '%'))
const progressWidth = computed(() => bar(state.value.job.progress, 1))
const thermals = computed(() => [
  { key: 'nozzle', label: sourceDemo ? 'Extruder' : 'Left extruder', limit: 260, style: 'hot' },
  ...(Number.isFinite(state.value.heaters.nozzle_right?.actual) ? [{ key: 'nozzle_right', label: 'Right extruder', limit: 260, style: 'hot' }] : []),
  { key: 'bed', label: 'Heated bed', limit: 110, style: 'cool' },
])
let disconnect=null
onMounted(() => {
  fanMotionPreference?.addEventListener('change', updateFanMotionPreference)
  if (!offlineSimulation) {
    const source = gateway ? new GatewayTelemetry(gateway) : new MockTelemetry()
    disconnect = source.connect((packet) => { receivedAt = performance.now(); state.value = packet }, (s) => status.value = s)
  }
  document.addEventListener('visibilitychange', pauseInBackground)
})
onBeforeUnmount(() => {
  fanMotionPreference?.removeEventListener('change', updateFanMotionPreference)
  document.removeEventListener('visibilitychange', pauseInBackground)
  pause()
  cancelRead()
  liveTracker.clear()
  clearTimeout(driveExpiry)
  disconnect?.()
})
</script>
<style scoped>
.text-placeholder { display: grid; place-items: center; padding: 1rem; color: var(--muted); text-align: center; }
.printer-picker { display: flex; align-items: center; gap: .5rem; color: var(--muted); }
.live-path-status { display: flex; align-items: center; justify-content: space-between; gap: .75rem; padding: 0 1rem 1rem; color: var(--muted); font-size: .85rem; }
</style>
