<template>
<div class="shell">
  <aside class="sidebar">
    <div class="brand"><div class="brand-mark">re<span>:</span>3D</div><span class="brand-sub">OPERATING SYSTEM</span></div>
    <div class="side-label">WORKSPACE</div>
    <nav>
      <div class="nav-item"><span class="nav-icon">▦</span> Overview</div>
      <div class="nav-item selected"><span class="nav-icon">⬡</span> Digital twin <span class="selected-dot"></span></div>
      <div class="nav-item"><span class="nav-icon">⌁</span> Telemetry</div>
      <div class="nav-item"><span class="nav-icon">◷</span> Event history</div>
      <div class="nav-item"><span class="nav-icon">⚙</span> Machine settings</div>
    </nav>
    <div class="side-spacer"></div>
    <div class="sidebar-bottom"><div class="tiny">Digital Twin Prototype · v0.1</div><div class="tiny">Remote browser visualization</div></div>
  </aside>
  <main class="main">
    <header class="header"><div class="crumb">MACHINES <span>/</span> {{ state.machine.id }} <span>/</span> <b>DIGITAL TWIN</b></div><div class="header-right"><span class="header-clock">{{ clock }}</span><div class="avatar">R</div></div></header>
    <div class="content">
      <div class="heading-row"><div><div class="eyebrow"><span class="cyan-dot"></span> MACHINE MONITORING</div><h1>Digital Twin <span class="h1-version">/ {{ state.machine.name }}</span></h1><p>Real-time spatial telemetry, rendered entirely in your browser.</p></div><div class="heading-actions"><span class="connection-pill" role="status"><span :class="['status-dot', streaming ? '' : 'bad']"></span> {{ connectionLabel }}</span><button class="outline-btn" @click="showSettings=!showSettings">⚙ &nbsp; View settings</button></div></div>
      <section class="kpi-grid">
        <div class="kpi"><span class="kpi-label">MACHINE STATUS <span class="kpi-symbol">●</span></span><div class="kpi-value" :class="{green: streaming}">{{ (state.job.state || 'unknown').toUpperCase() }}</div><div class="kpi-foot">Klipper: {{ state.connection.klipper || 'unknown' }}</div></div>
        <div class="kpi"><span class="kpi-label">PRINT PROGRESS <span class="kpi-symbol">◴</span></span><div class="kpi-value">{{ progress }}</div><div class="mini-progress"><div :style="{width: progressWidth}"></div></div></div>
        <div class="kpi"><span class="kpi-label">CURRENT LAYER <span class="kpi-symbol">▤</span></span><div class="kpi-value">{{ state.job.layer ?? '—' }} <small>/ {{ state.job.total_layers ?? '—' }}</small></div><div class="kpi-foot">{{ reading(state.motion.position?.z, 1, ' mm') }} Z position</div></div>
        <div class="kpi"><span class="kpi-label">EST. REMAINING <span class="kpi-symbol">◷</span></span><div class="kpi-value">{{formatDuration(state.job.remaining_s)}}</div><div class="kpi-foot">Elapsed: {{formatDuration(state.job.elapsed_s)}}</div></div>
      </section>
      <div v-if="showSettings" class="settings"><label><input type="checkbox" v-model="renderEnabled"/> Enable browser 3D rendering</label><label><input type="checkbox" v-model="trailEnabled"/> Show recent motion trail</label><span>Motion samples: 5 Hz in mock mode</span></div>
      <div class="two-col">
        <section class="panel scene-panel">
          <div class="panel-heading">
            <div><div class="section-title">Machine visualization</div><div class="section-sub">{{ cadFile ? 'Local CAD · manual preview' : cadUrl ? `Gigabot 4 Regular · ${xyJog ? 'XY jog available' : 'read-only'}` : 'Gigabot 4 prototype · read-only' }}</div></div>
            <button v-if="cadFile" class="outline-btn" @click="cadFile = null">Return to twin</button>
            <label v-else class="outline-btn cad-picker">Open local GLB<input type="file" accept=".glb" @change="selectCad"></label>
          </div>
          <TwinScene v-if="cadFile || cadUrl || (state.machine.model === 'GB4' && hasPose)"
            :key="cadFile ? 'local-cad' : cadUrl || `${state.machine.volume.x}/${state.machine.volume.y}/${state.machine.volume.z}`"
            :position="state.motion.position" :volume="state.machine.volume" :model-name="state.machine.name"
            :enabled="renderEnabled" :show-trail="trailEnabled" :cad-file="cadFile"
            :cad-url="cadFile ? '' : cadUrl" :cad-telemetry-status="cadTelemetryStatus"
            :cad-axis-minimum="state.motion.axis_minimum" :cad-axis-maximum="state.motion.axis_maximum"
            :xy-jog="cadFile ? null : xyJog" :jog-points="state.xy_jog_points"
            :jog-commissioning="state.xy_jog_commissioning === true"
            :jog-speed="state.xy_jog_speed_mm_s"
            :emergency-stop="cadFile ? null : emergencyStop"/>
          <div v-else class="scene-root text-placeholder">{{ state.machine.model !== 'GB4' ? 'No model for this machine.' : 'Waiting for a homed XYZ position.' }}</div>
          <div class="scene-footer"><span><span class="footer-indicator"></span> <strong>{{ cadFile ? 'LOCAL CAD PREVIEW' : cadUrl ? 'GB4 REGULAR CAD' : `POSITION SOURCE: ${positionSource}` }}</strong></span><span>CLIENT-SIDE WEBGL &nbsp;·&nbsp; NO PI GPU LOAD</span></div>
        </section>
        <div class="right-stack">
          <section class="panel telemetry-panel">
            <div class="panel-heading"><div><div class="section-title">Telemetry</div><div class="section-sub">Reported machine state</div></div><span v-if="streaming" class="stream-indicator">● STREAMING</span></div>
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
          <section class="panel machine-panel"><div class="panel-heading"><div><div class="section-title">Host health</div><div class="section-sub">{{ sourceDemo ? 'Simulated Raspberry Pi diagnostics' : 'Not collected by the gateway yet' }}</div></div></div>
            <div v-if="sourceDemo" class="host-stats"><div v-for="[key, label, unit] in hostMetrics" :key="key"><span>{{ label }}</span><strong>{{ reading(state.system[key], 0, unit) }}</strong><div class="host-track"><i :style="{width: bar(state.system[key], 100)}"></i></div></div></div>
          </section>
        </div>
      </div>
      <div class="bottom-grid"><section class="panel current-job"><div class="panel-heading"><div><div class="section-title">Current production job</div><div class="section-sub">Print information</div></div><span v-if="['printing','paused'].includes(state.job.state)" class="tag-blue">ACTIVE JOB</span></div><div class="job-body"><div class="job-illustration">▧</div><div><div class="job-name">{{ state.job.file || 'No job reported' }}</div><div class="job-muted">G-code · {{state.machine.name}} · {{state.machine.id}}</div><div class="job-progress"><div :style="{width: progressWidth}"></div></div></div><span class="job-percent">{{ progress }}</span></div></section><section v-if="sourceDemo" class="panel events"><div class="panel-heading"><div><div class="section-title">Recent events</div><div class="section-sub">Demo event timeline</div></div><span class="tag-muted">LAST 24H</span></div><div class="events-body"><div><span class="event-point success"></span><span>Printer ready</span><time>09:12</time></div><div><span class="event-point success"></span><span>Print started</span><time>09:18</time></div><div><span class="event-point"></span><span>Target temperature reached</span><time>09:23</time></div></div></section></div>
      <footer>re:3D DIGITAL TWIN &nbsp; / &nbsp; DEVELOPMENT PREVIEW <span>{{ sourceDemo || state.source === 'simulated-moonraker' ? 'Not connected to physical hardware.' : emergencyStop ? 'Physical XY jog enabled; releasing a dragged target requests movement.' : 'Read-only telemetry; no printer controls.' }}</span></footer>
    </div>
  </main>
</div>
</template>
<script setup>
import {computed,ref,onMounted,onBeforeUnmount} from 'vue'
import TwinScene from './components/TwinScene.vue'
import {MockTelemetry,GatewayTelemetry,emptyTelemetry,formatDuration,requestPrinterAction} from './lib/telemetry.js'
const gateway = import.meta.env.VITE_TELEMETRY_WS_URL
const cadUrl = import.meta.env.VITE_GB4_CAD_URL || ''
const approximateLiveCad = import.meta.env.VITE_GB4_APPROXIMATE_LIVE === 'true'
const sourceDemo = !gateway
const state = ref(emptyTelemetry())
const cadFile = ref(null)
function selectCad(event) {
  const file = event.target.files[0]
  if (file) cadFile.value = file
}
const status=ref('connecting'),showSettings=ref(false),renderEnabled=ref(true),trailEnabled=ref(true),clock=ref('')
const streaming = computed(() => ['demo', 'live'].includes(status.value))
const connectionLabel = computed(() => status.value === 'demo' ? 'SIMULATED DATA'
  : status.value !== 'live' ? status.value.toUpperCase()
    : state.value.source === 'simulated-moonraker' ? 'SIMULATED MOONRAKER' : 'LIVE TELEMETRY')
const hasPose = computed(() => streaming.value && !!state.value.motion.position
  && typeof state.value.motion.homed_axes === 'string'
  && ['x','y','z'].every(axis => state.value.motion.homed_axes.includes(axis)))
const cadTelemetryStatus = computed(() => {
  if (!streaming.value || state.value.machine.model !== 'GB4') return 'waiting'
  if (sourceDemo || state.value.source === 'simulated-moonraker') return hasPose.value ? 'simulated' : 'waiting'
  if ((!approximateLiveCad && !state.value.xy_jog_points) || state.value.source !== 'moonraker') return 'uncalibrated'
  return hasPose.value ? 'approximate-live' : 'waiting'
})
const xyJog = computed(() => cadUrl && gateway && cadTelemetryStatus.value === 'approximate-live' &&
  Number.isFinite(state.value.xy_jog_speed_mm_s) && state.value.xy_jog_speed_mm_s >= 3 &&
  state.value.xy_jog_points && ['standby', 'complete', 'cancelled'].includes(state.value.job.state)
  ? (target) => {
    const [a, b] = state.value.xy_jog_points
    const timeout = 1000 * (15 + Math.hypot(b[2] - a[2], b[3] - a[3]) / state.value.xy_jog_speed_mm_s)
    return requestPrinterAction(gateway, '/jog-xy', { x: target.x, y: target.y }, timeout, (sent) =>
      sent ? 'Jog result unknown. Check the printer before trying again.' : 'Could not connect to the jog gateway. No move was sent.')
  }
  : null)
const emergencyStop = computed(() => cadUrl && gateway && state.value.source === 'moonraker' && state.value.xy_jog_points
  ? () => requestPrinterAction(gateway, '/emergency-stop', { stop: true }, 6500,
    () => "Stop not confirmed. Use the printer's physical stop immediately.")
  : null)
const positionSource = computed(() => sourceDemo ? 'SIMULATED'
  : state.value.motion.position_source === 'motion_report' ? 'KLIPPER MOTION ESTIMATE'
    : state.value.motion.position_source === 'toolhead' ? 'KLIPPER COMMANDED POSITION' : 'UNAVAILABLE')
const reading = (value, digits, unit = '') => Number.isFinite(value) ? value.toFixed(digits) + unit : '—'
const bar = (value, limit) => Number.isFinite(value) ? `${Math.max(0, Math.min(100, value / limit * 100))}%` : '0%'
const progress = computed(() => reading(Number.isFinite(state.value.job.progress) ? 100 * state.value.job.progress : null, 1, '%'))
const progressWidth = computed(() => bar(state.value.job.progress, 1))
const thermals = computed(() => [
  { key: 'nozzle', label: sourceDemo ? 'Extruder' : 'Left extruder', limit: 260, style: 'hot' },
  ...(Number.isFinite(state.value.heaters.nozzle_right?.actual) ? [{ key: 'nozzle_right', label: 'Right extruder', limit: 260, style: 'hot' }] : []),
  { key: 'bed', label: 'Heated bed', limit: 110, style: 'cool' },
])
const hostMetrics = [['cpu_pct', 'CPU LOAD', '%'], ['ram_pct', 'MEMORY', '%'], ['pi_temp_c', 'PI TEMP', '°C']]
let disconnect=null,clockTimer=null
function updateClock(){clock.value=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})}
onMounted(()=>{updateClock();clockTimer=setInterval(updateClock,15000);const source=gateway?new GatewayTelemetry(gateway):new MockTelemetry();disconnect=source.connect((packet)=>{state.value=packet},(s)=>status.value=s)})
onBeforeUnmount(()=>{disconnect?.();clearInterval(clockTimer)})
</script>
<style scoped>
.text-placeholder { display: grid; place-items: center; padding: 1rem; color: #a3c0cf; text-align: center; }
.cad-picker { position: relative; cursor: pointer; }
.cad-picker:focus-within { outline: 2px solid #56d7d3; outline-offset: 3px; }
.cad-picker input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
</style>
