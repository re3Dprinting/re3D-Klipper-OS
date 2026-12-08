<template>
  <div class="twin-scene">
  <div ref="root" class="scene-root" @pointerdown.capture="startTargetDrag"
    @pointermove.capture="onScenePointerMove" @pointerup.capture="endTargetDrag"
    @pointerleave="clearThermalHover"
    @pointercancel.capture="cancelTargetDrag" @lostpointercapture.capture="cancelTargetDrag"
    @keydown="onTargetKey">
    <div class="scene-label top-left">{{ cadFile ? cadFile.name : cadUrl ? cadLabel : 'ILLUSTRATIVE MODEL' }} <span v-if="!isCad" class="muted">/ {{ modelName }}</span>
      <span v-if="enabled && !webglUnavailable" class="scene-frame-rate" title="Rendered frames per second">{{ frameRate ?? '—' }} FPS</span>
    </div>
    <div v-if="!isCad" class="scene-label top-right">{{ volume.x }} × {{ volume.y }} × {{ volume.z }} mm</div>
    <div v-if="!isCad" class="scene-label bottom-left"><span class="label-heading">X</span> {{ position.x.toFixed(1) }} <span class="label-heading">Y</span> {{ position.y.toFixed(1) }} <span class="label-heading">Z</span> {{ position.z.toFixed(1) }} <span class="muted">mm</span></div>
    <div v-if="!program && hasCadMotion && (isLiveJob || (cadUrl && followTelemetry)) && !telemetryPose" class="scene-label cad-follow-status" role="status">{{ cadFollowMessage }}</div>
    <div v-if="!program && enabled && !webglUnavailable" class="thermal-overlays">
      <svg class="thermal-leaders" width="100%" height="100%" aria-hidden="true">
        <g v-for="card in thermalCards" :key="card.id" :class="{ 'tool-active': card.active }">
          <path :d="`M ${card.anchorX} ${card.anchorY} L ${card.endX} ${card.endY}`"/>
          <circle :cx="card.anchorX" :cy="card.anchorY" r="4"/>
        </g>
      </svg>
      <div v-for="card in thermalCards" :key="card.id" class="thermal-callout" :class="{ 'tool-active': card.active }"
        :style="{ left: `${card.x}px`, top: `${card.y}px`, width: `${card.width}px` }"
        role="group" :aria-label="`${card.label}: ${card.actual === null ? 'unavailable' : card.actual.toFixed(1) + ' degrees Celsius'}, ${card.status}`">
        <div class="thermal-callout-label">{{ card.label }} <span v-if="card.active" class="active-tool-dot"></span></div>
        <div class="thermal-callout-value">{{ card.actual === null ? '—' : card.actual.toFixed(1) }}<small> °C <span>/ {{ card.target === null ? '—' : card.target.toFixed(0) }}°</span></small></div>
        <div class="thermal-callout-status">{{ card.status }}</div>
        <div class="callout-fans">
          <div v-for="fan in fanStates" :key="fan.id">
            <span class="callout-fan-label">
              <span class="fan-indicator" :class="{ running: fan.running, unknown: fan.speed === null && fan.rpm === null,
                'motion-on': animateFans === true, 'motion-off': animateFans === false }"
                role="img" :aria-label="`${fan.label}: ${fan.detail}`">
                <svg viewBox="0 0 24 24" aria-hidden="true"><g class="fan-rotor"
                  @vue:mounted="syncFanIcon($event.el, fan.period)" @vue:updated="syncFanIcon($event.el, fan.period)">
                  <path v-for="angle in [0,120,240]" :key="angle" :transform="`rotate(${angle} 12 12)`"
                    d="M12 10 C8 7 9 2 13 3 C18 4 17 9 13 11 Z"/>
                  <circle cx="12" cy="12" r="2"/>
                </g></svg>
              </span>
              {{ fan.label }}
            </span>
            <b :title="fan.detail">{{ fan.display }}</b>
          </div>
        </div>
      </div>
    </div>
    <div v-if="!webglUnavailable && (!isCad || cadReady)" class="view-controls">
      <button v-for="view in cameraViews" :key="view" :class="{active: viewMode === view}" :aria-pressed="viewMode === view" @click="setView(view)">{{ view }}</button>
      <button v-if="!isCad" :class="{active: showPanels}" :aria-pressed="showPanels" @click="showPanels = !showPanels">PANELS</button>
    </div>
    <div v-if="webglUnavailable" class="scene-disabled" role="status">WebGL unavailable. {{ program ? 'Use the time slider to inspect simulation coordinates.' : 'Telemetry is still shown.' }}</div>
    <div v-else-if="isCad && !cadReady" class="scene-disabled" role="status">{{ cadError || 'Loading CAD...' }}</div>
    <div v-else-if="!enabled" class="scene-disabled">3D visualization paused to conserve resources</div>
  </div>
    <div v-if="printLegend.length && cadReady && !playbackModelError" class="print-legend" role="group"
      aria-label="Print layer colors" title="Earlier layers are gray. The current layer is red.">
      <span class="print-legend-title">Print layers</span>
      <span v-for="feature in printLegend" :key="feature.id" class="print-legend-item">
        <i :style="{ backgroundColor: feature.color }" aria-hidden="true"></i>{{ feature.label }}
      </span>
    </div>
    <p v-if="printProgram && cadReady && playbackModelError" class="cad-motion" role="status">{{ playbackModelError }}</p>
    <p v-if="cadReady && fgfPreview" class="cad-motion" role="status">Approximate FGF preview · Z 0–{{ Math.floor(fgfMaxHeight) }} mm</p>
    <div v-if="!offlineSimulation && !program && !isLiveJob && hasCadMotion && cadUrl" class="cad-motion" role="group" aria-label="CAD motion source">
      <label class="cad-follow"><input v-model="followTelemetry" type="checkbox" :disabled="Boolean(previewReturnPose)"> Follow telemetry</label>
      <p v-if="(followTelemetry || previewReturnPose) && cadMotionError" role="status">{{ cadMotionError }}</p>
    </div>
    <div v-if="!program && hasCadMotion && cadUrl" class="cad-motion" role="group" :aria-label="xyControlsEnabled && !isLiveJob ? 'XY drag preview' : 'Printer motion'">
      <button v-if="xyControlsEnabled && !isLiveJob" class="outline-btn" type="button" :disabled="!enabled || (jogPending && !previewTarget)" :aria-pressed="Boolean(previewTarget)"
        @click="togglePreviewTarget">{{ jogPoints ? (previewTarget ? 'Disable drag-to-move' : 'Enable drag-to-move') : (previewTarget ? 'Clear XY target' : 'Preview XY target') }}</button>
      <button v-if="(xyControlsEnabled && emergencyStop) || jogPending" class="outline-btn emergency-stop" type="button" @click="stopPrinter">Emergency stop printer</button>
      <p v-if="stopStatus" role="alert">{{ stopStatus }}</p>
      <p v-if="jogStatus" role="status">{{ jogStatus }}</p>
      <details class="motion-details">
      <summary>Motion details</summary>
      <p>Motors: {{ motorStates.map(motor => `${motor.axis.toUpperCase()}: ${motor.label}`).join('; ') }}</p>
      <p v-if="fgfPreview">Heat bands (bottom to top): {{ heaterBandStates.map(heater => `${heater.id}: ${heater.display}`).join('; ') }}</p>
      <p v-if="xyControlsEnabled && jogCommissioning && !isLiveJob">Two-point commissioning: mapping has not been independently verified. No per-move distance cap; XY travel limits still apply. Speed {{ jogSpeed }} mm/s. Stay at the printer with the physical stop accessible.</p>
      <p v-if="previewReturnPose && followTelemetry">Live model tracking paused during XY preview. Telemetry readings remain live.</p>
      <p v-else-if="isLiveJob || (followTelemetry && telemetryPose)">{{ cadFollowMessage }}</p>
      <template v-if="xyControlsEnabled">
      <p v-if="previewTarget && jogPending" role="status">XY move in progress. Dragging is locked until completion. Disabling drag-to-move does not stop the current move; use emergency stop if needed.</p>
      <p v-else-if="previewTarget && jogPoints" role="status">Physical drag-to-move armed at {{ jogSpeed }} mm/s: releasing the dragged target requests an XY move immediately. It stays armed after successful moves until you disable it. Verify clearance before dragging. Arrow keys then Enter also request movement.</p>
      <p v-else-if="previewTarget">Model preview only. Drag, or use arrow keys and Enter.</p>
      <p v-if="previewTarget" aria-live="off">Preview offsets: X {{ previewTarget.x.toFixed(1) }}, Y {{ previewTarget.y.toFixed(1) }} mm. Z unchanged.</p>
      <p v-if="previewReturnPose" role="status">Model at X {{ cadPose.x.toFixed(1) }}, Y {{ cadPose.y.toFixed(1) }} mm. Clear the target to {{ followTelemetry ? 'resume live tracking' : 'restore the manual pose' }}.</p>
      <p v-if="estimatedPrinterXY">Estimated printer target: X {{ estimatedPrinterXY.x.toFixed(1) }}, Y {{ estimatedPrinterXY.y.toFixed(1) }} mm. Not calibrated or sent.</p>
      <p v-else-if="previewTarget">Printer target unavailable. CAD offsets only.</p>
      <template v-if="jogPoints && previewReturnPose">
        <p v-if="confirmedTarget">{{ jogCommissioning ? 'Two-point estimated destination' : 'Calibrated destination' }}: X {{ confirmedTarget.x.toFixed(2) }}, Y {{ confirmedTarget.y.toFixed(2) }} mm. Verify the path is clear. Z will not move.</p>
        <p v-else>Target is outside the calibrated XY area.</p>
      </template>
      </template>
      </details>
    </div>
    <div v-if="xyControlsEnabled && !program && !isLiveJob && hasCadMotion && !followTelemetry && !previewReturnPose" class="cad-motion" role="group" aria-label="Manual CAD motion">
      <label v-for="axis in manualCadAxes" :key="axis.key">
        <span>{{ axis.label }}: {{ Number(cadPose[axis.key].toFixed(1)) }} mm</span>
        <input v-model.number="cadPose[axis.key]" type="range" :aria-label="axis.label"
          :min="axis.min" :max="axis.max" step="1" :disabled="!enabled">
      </label>
      <button class="outline-btn" type="button" :disabled="!enabled" @click="cadPose = zeroCadPose()">Reset pose</button>
      <p v-if="cadMotionError" role="status">{{ cadMotionError }}</p>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createGigabot4, mapGigabot4Position } from '../lib/gigabot4.js'
import { createCadCableChain } from '../lib/cadCableChain.js'
import { cadAxes, createCadMotionBuffer, estimatePrinterXY, mapCadPose, mapCalibratedXY, mapLiveCadPose, offsetCadPreviewTarget } from '../lib/cadMotion.js'
import { cadHeaterBandAnchors, cadHotendAnchors, createHeaterBandLabels, fanReadings, heaterBandReadings, hoveredThermalPart, layoutThermalCallouts, thermalReadings } from '../lib/thermalOverlays.js'
import { createCadFans } from '../lib/fanRotations.js'
import { createExtruderGears } from '../lib/extruderGears.js'
import { createFrontBarFade } from '../lib/frontBarFade.js'
import { createBedNutcups } from '../lib/bedNutcups.js'
import { createOverheadFade } from '../lib/overheadFade.js'
import { createLiveExtruderDrive, playbackDriveAngles } from '../lib/extruderDrive.js'
import { sampleHotendCooling, samplePartCooling, samplePlayback } from '../lib/gcodePlayback.js'
import { createRenderResolution } from '../lib/renderResolution.js'
import { createFrameRateMeter } from '../lib/frameRate.js'
import { cadPrintPose, cadPrintProgramError, createPlateFrame, createPrintToolpath, printLayerColors } from '../lib/twinToolpath.js'
import { cadMotorAnchors, createMotorIndicators, motorReadings } from '../lib/motorOverlays.js'

const emit = defineEmits(['playback-ready'])
const props = defineProps({
  position: { type: Object, default: null },
  program: { type: Object, default: null },
  simulationTime: { type: Number, default: 0 },
  playbackRate: { type: Number, default: 0 },
  liveJob: { type: Boolean, default: false },
  liveState: { type: String, default: 'printing' },
  liveProgram: { type: Object, default: null },
  liveSample: { type: Object, default: null },
  livePosition: { type: Object, default: null },
  motionSampleTime: { type: Number, default: null },
  motionSampleAge: { type: Number, default: null },
  volume: { type: Object, required: true },
  modelName: { type: String, default: 'Gigabot 4' },
  enabled: { type: Boolean, default: true },
  showTrail: { type: Boolean, default: true },
  heaters: { type: Object, default: () => ({}) },
  fans: { type: Object, default: () => ({}) },
  partFanRatedRpm: { type: Number, default: null },
  hotendFanRatedRpm: { type: Number, default: null },
  animateFans: { type: Boolean, default: null },
  driveSample: { type: Object, default: null },
  driveMmPerRev: { type: Array, default: () => [] },
  motors: { type: Object, default: () => ({}) },
  activeExtruder: { type: String, default: null },
  telemetryAvailable: { type: Boolean, default: false },
  offlineSimulation: { type: Boolean, default: false },
  cadFile: { type: File, default: null },
  cadUrl: { type: String, default: '' },
  cadLabel: { type: String, default: 'GIGABOT 4 REGULAR' },
  cadTelemetryStatus: { type: String, default: 'waiting' },
  cadAxisMinimum: { type: Object, default: null },
  cadAxisMaximum: { type: Object, default: null },
  xyControlsEnabled: { type: Boolean, default: false },
  xyJog: { type: Function, default: null },
  jogPoints: { type: Array, default: null },
  jogCommissioning: { type: Boolean, default: false },
  jogSpeed: { type: Number, default: 3 },
  emergencyStop: { type: Function, default: null },
})
const isCad = computed(() => Boolean(props.cadFile || props.cadUrl))
const isLiveJob = computed(() => !props.program && Boolean(props.liveJob || props.liveProgram))
const root = ref(null)
const frameRate = ref(null)
const frameMeter = createFrameRateMeter(value => { frameRate.value = value })
const viewMode = ref('ISO')
const showPanels = ref(true)
const webglUnavailable = ref(false)
const cadReady = ref(false)
const cadError = ref('')
const playbackModelError = ref('')
const thermalLayout = ref([])
const motorStates = computed(() => motorReadings(props.motors, props.telemetryAvailable))
let motorIndicators
const heaterBandStates = computed(() => heaterBandReadings(props.heaters, props.telemetryAvailable && !props.program))
let heaterBandLabels
const fanStates = computed(() => fanReadings(props.fans, props.telemetryAvailable, props.heaters))
const fanIconPeriods = new WeakMap()
function syncFanIcon(element, period) {
  if (fanIconPeriods.get(element) === period) return
  const spin = element.getAnimations?.()[0]
  // Retiming the existing CSS animation keeps its phase when output changes.
  if (spin?.updatePlaybackRate) {
    spin.updatePlaybackRate(1 / parseFloat(period))
    fanIconPeriods.set(element, period)
  }
}
const thermalCards = computed(() => {
  if (fgfPreview.value) return []
  const readings = thermalReadings(props.heaters, props.activeExtruder, props.telemetryAvailable)
  return thermalLayout.value.map((card) => ({ ...card, ...readings.find((reading) => reading.id === card.id) }))
})
let thermalAnchors = []
let thermalModel, hoverPointer, hoverFrame = null
const hoverRay = new THREE.Raycaster()
const hasCadMotion = ref(false)
const cadMotionError = ref('')
const previewTarget = ref(null)
const previewReturnPose = ref(null)
const jogPending = ref(false)
const jogStatus = ref('')
const stopStatus = ref('')
const importedGap = ref(null)
const fgfPreview = ref(false)
const cadPreviewAxes = ref(cadAxes)
const fgfMaxHeight = computed(() => importedGap.value + cadPreviewAxes.value[2].max)
const manualCadAxes = computed(() => importedGap.value === null ? cadPreviewAxes.value : cadPreviewAxes.value.map((axis) =>
  axis.key === 'z' ? { ...axis, min: Math.ceil(-importedGap.value) } : axis))
const zeroCadPose = () => ({ x: 0, y: 0,
  z: fgfPreview.value && importedGap.value !== null ? Math.max(0, Math.ceil(-importedGap.value) + 20) : 0 })
const cadPose = ref(zeroCadPose())
const confirmedTarget = computed(() => previewReturnPose.value
  ? mapCalibratedXY(cadPose.value, props.jogPoints, true) : null)
const followTelemetry = ref(Boolean(props.cadUrl) && !props.offlineSimulation)
const estimatedPrinterXY = computed(() => previewTarget.value && props.cadTelemetryStatus === 'approximate-live'
  ? estimatePrinterXY(previewTarget.value, props.cadAxisMinimum, props.cadAxisMaximum, cadPreviewAxes.value) : null)
const telemetryPose = computed(() => {
  if (fgfPreview.value && (props.activeExtruder === 'extruder1' || playbackModelError.value)) return null
  if (isLiveJob.value) {
    const position = props.livePosition
    const tool = { extruder: 0, extruder1: 1 }[props.activeExtruder]
    if (!props.telemetryAvailable || !cadReady.value || !cadPrintNozzles || !Number.isInteger(tool) ||
        !position || ![position.x, position.y, position.z].every(Number.isFinite)) return null
    if (fgfPreview.value && !cadPrintNozzles[tool]) return null
    const pose = cadPrintPose(position, tool, cadPrintOrigin, cadPrintNozzles)
    return fgfPoseAllowed(pose) ? pose : null
  }
  if (props.cadTelemetryStatus === 'simulated') return fgfPreview.value ? liveCadPose(props.position)
    : mapCadPose(props.position, props.volume, undefined, cadPreviewAxes.value)
  if (props.cadTelemetryStatus === 'approximate-live') return liveCadPose(props.position)
  return null
})
function liveCadPose(position) {
  const pose = mapLiveCadPose(position, props.cadAxisMaximum, props.cadAxisMinimum, importedGap.value, cadPreviewAxes.value, fgfPreview.value)
  if (!pose || !fgfPoseAllowed(pose)) return null
  const xy = fgfPreview.value ? null : mapCalibratedXY(position, props.jogPoints, false)
  return xy ? { ...pose, ...xy } : pose
}
function fgfPoseAllowed(pose) {
  return !fgfPreview.value || (pose && Number.isFinite(importedGap.value) &&
    Number.isFinite(pose.z) && pose.z + importedGap.value >= -0.0001 &&
    pose.z <= cadPreviewAxes.value[2].max + 0.0001)
}
const cadFollowMessage = computed(() => {
  if (fgfPreview.value && !telemetryPose.value) return `Preview held: T0 + live position within Z 0–${Math.floor(fgfMaxHeight.value)} mm required.`
  if (isLiveJob.value) return telemetryPose.value
    ? 'The active nozzle follows the reported printer position.'
    : 'Waiting for current, homed toolhead and active extruder readings. Holding pose.'
  if (props.cadTelemetryStatus === 'uncalibrated') return 'Live CAD motion needs calibration. Holding pose.'
  const live = props.cadTelemetryStatus === 'approximate-live'
  if (!live && props.cadTelemetryStatus !== 'simulated') return 'Waiting for homed, current telemetry. Holding pose.'
  if (live && importedGap.value === null) return 'Cannot find the CAD nozzle-to-bed gap. Holding pose.'
  if (!telemetryPose.value) return 'Travel limits unavailable or position out of range. Holding pose.'
  const { x, y, z } = cadPose.value
  return live
    ? `${mapCalibratedXY(props.position, props.jogPoints, false) ? (props.jogCommissioning ? 'Two-point live XY' : 'Calibrated live XY') : 'Approximate live preview'}: X offset ${x.toFixed(1)}, Y offset ${y.toFixed(1)}, nozzle-to-bed gap ${(z + importedGap.value).toFixed(1)} mm`
    : `Scaled simulation offsets: X ${x.toFixed(1)}, Y ${y.toFixed(1)}, Z ${z.toFixed(1)} mm`
})
let cadMotion
let cadLoad
let disposed = false
let cadBounds
let targetMarker, targetOrigin, targetDrag
let targetEdited = false
const targetRadius = 27
const targetPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0))
const targetRay = new THREE.Raycaster()
const maxTrailPoints = 95
const trail = new Float32Array(maxTrailPoints * 3)
let renderer, scene, camera, controls, machine, observer, trailLine, trailAttribute
let frame = null
let fanAnimation, extruderGears
let frontBarFade, frontBarFading = false
let bedNutcups
let overheadFade, overheadFading = false
let fansTurning = false, gearsTurning = false, reducedMotion, renderResolution
const driveMotion = createLiveExtruderDrive()
let cadFrame = null, cadAnimating = false, redrawRequested = false, drawingCad = false
let cadTarget = null, liveTarget = null
const cadPlayback = createCadMotionBuffer(zeroCadPose(), performance.now())
let lastFrame = 0
let trailCount = 0
let target, display
let plateFrame, cadPrintOrigin, cadPrintNozzles, toolpath
let toolpathProgram, revealedSample, toolpathBuilding = false
let simulationAdvancedAt = -Infinity
let printFocusY = null
let toolFocus, toolFocusWorld
const nextToolFocus = new THREE.Vector3()
const printProgram = computed(() => props.program ?? props.liveProgram)
const printLegend = computed(() => printProgram.value ? printLayerColors : [])
const printSample = computed(() => props.program ? samplePlayback(props.program, props.simulationTime) : props.liveSample)
const cameraViews = computed(() => ['ISO', 'FRONT', 'TOP', ...(printProgram.value ? ['PRINT'] : []),
  ...(hasCadMotion.value ? ['TOOLHEAD'] : [])])

function createScene() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  } catch (error) {
    console.warn('Digital twin could not initialize WebGL:', error)
    webglUnavailable.value = true
    return
  }
  scene = new THREE.Scene()
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion.addEventListener('change', syncFanAnimation)
  reducedMotion.addEventListener('change', syncCadPreview)
  document.addEventListener('visibilitychange', syncFanAnimation)
  document.addEventListener('visibilitychange', resumePrint)
  scene.background = new THREE.Color('#14171b')
  camera = new THREE.PerspectiveCamera(38, 1, 1, 12000)
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5)
  renderer.setPixelRatio(pixelRatio)
  renderResolution = createRenderResolution(pixelRatio)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.25
  root.value.prepend(renderer.domElement)
  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.minDistance = 5
  controls.maxDistance = 5500
  controls.maxPolarAngle = Math.PI * 0.75
  controls.addEventListener('change', syncCameraClipping)

  scene.add(new THREE.HemisphereLight('#e5f2ff', '#586376', 2.2))
  const key = new THREE.DirectionalLight('#fff4e3', 2.7)
  key.position.set(-500, 1400, 900)
  const grid = new THREE.GridHelper(3000, 32, '#494d54', '#23272c')
  scene.add(key, grid)

  if (isCad.value) {
    const fill = new THREE.DirectionalLight('#e4eeff', 1.3)
    fill.position.set(600, 450, -400)
    scene.add(fill)
    resize()
    observer = new ResizeObserver(resize)
    observer.observe(root.value)
    controls.addEventListener('change', redrawCad)
    document.addEventListener('visibilitychange', syncCadPreview)
    loadCad(grid)
    return
  }

  machine = createGigabot4(props.volume)
  thermalModel = machine.model
  thermalAnchors = [
    { id: 'left', object: machine.carriage, local: new THREE.Vector3(0, machine.nozzleHeight, 0) },
    { id: 'right', object: machine.carriage, local: new THREE.Vector3(54, machine.nozzleHeight, 0) },
  ]
  scene.add(machine.model)
  machine.enclosure.visible = showPanels.value
  target = mapGigabot4Position(props.position, props.volume, machine.nozzleHeight)
  display = { ...target }
  updateMotion()

  const geometry = new THREE.BufferGeometry()
  trailAttribute = new THREE.BufferAttribute(trail, 3).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('position', trailAttribute)
  geometry.setDrawRange(0, 0)
  trailLine = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color: '#ffd400', transparent: true, opacity: 0.65,
  }))
  trailLine.frustumCulled = false
  machine.bed.add(trailLine)
  loadPrintProgram()
  resize()
  setView(viewMode.value)
  observer = new ResizeObserver(resize)
  observer.observe(root.value)
  document.addEventListener('visibilitychange', syncAnimation)
  syncAnimation()
}

async function loadCad(grid) {
  let model
  try {
    const [{ GLTFLoader }, data] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'), readCad(),
    ])
    if (disposed) return
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((url) => {
      if (!/^(blob|data):/.test(url)) throw new Error('External GLB resources are not supported.')
      return url
    })
    const gltf = await new GLTFLoader(manager).parseAsync(data, '')
    model = gltf.scene
    if (disposed) {
      disposeScene(model)
      return
    }
    if (!['Frame', 'Gantry', 'Bed'].every((name) => model.children.some((node) => node.name === name))) {
      throw new Error('Expected a printer CAD export with Frame, Gantry, and Bed groups.')
    }
    const gantry = model.children.find((node) => node.name === 'Gantry')
    const bed = model.children.find((node) => node.name === 'Bed')
    const carriage = gantry.children.find((node) => node.name === 'Carriage')
    fgfPreview.value = model.userData.process === 'fgf'
    if (fgfPreview.value && carriage?.userData.process !== 'fgf') throw new Error('FGF model requires an FGF carriage.')
    if (model.userData.manualAxes !== undefined) {
      const axes = model.userData.manualAxes
      if (!Array.isArray(axes) || axes.length !== 3 || axes.some((axis, i) =>
        axis?.key !== cadAxes[i].key || typeof axis.label !== 'string' ||
        !Number.isFinite(axis.min) || !Number.isFinite(axis.max) || axis.min >= axis.max)) {
        throw new Error('Invalid manual preview axis limits.')
      }
      cadPreviewAxes.value = axes
    }
    model.updateMatrixWorld(true)
    if (carriage) {
      thermalAnchors = cadHotendAnchors(carriage).map((local, i) =>
        ({ id: i === 0 ? 'left' : 'right', object: carriage, local }))
    }
    if (carriage) {
      const frame = model.children.find((node) => node.name === 'Frame')
      const chainNames = ['ChainX', 'ChainY', 'ChainZ']
      const chains = chainNames.map((name, i) =>
        (i === 0 ? gantry : frame).children.find((node) => node.name === name))
      const expectedChains = model.userData.cableChains ?? chainNames
      if (!Array.isArray(expectedChains) || expectedChains.some(name => !chainNames.includes(name)) ||
          (chains.some(Boolean) || model.userData.cableChains !== undefined) &&
          chains.some((chain, i) => Boolean(chain) !== expectedChains.includes(chainNames[i]))) {
        throw new Error('Incomplete cable chain groups.')
      }
      model.updateMatrixWorld(true)
      if (props.cadUrl) {
        const surface = bed.children.find((node) => (node.userData.name ?? node.name) === 'Build surface')
        if (surface) {
          const nozzleHeight = fgfPreview.value ? carriage.localToWorld(thermalAnchors[0].local.clone()).y
            : new THREE.Box3().setFromObject(carriage, true).min.y
          const surfaceHeight = new THREE.Box3().setFromObject(surface, true).max.y
          const gap = (nozzleHeight - surfaceHeight) * 1000
          if (Number.isFinite(gap) && (gap > 0 || fgfPreview.value)) importedGap.value = gap
        }
      }
      const moveChains = chains.some(Boolean) ? chains.map(chain => chain ? createCadCableChain(chain) : null) : null
      cadMotion = { gantry, bed, carriage, moveChains, origin: {
        gantry: gantry.position.x, bed: bed.position.y, carriage: carriage.position.z,
      } }
    }
    model.rotation.y = Math.PI / 2
    model.scale.setScalar(1000)
    model.updateMatrixWorld(true)
    cadBounds = new THREE.Box3().setFromObject(model)
    if (cadBounds.isEmpty() || !Number.isFinite(cadBounds.getSize(new THREE.Vector3()).length())) {
      throw new Error('The CAD export has invalid geometry bounds.')
    }
    grid.position.copy(cadBounds.getCenter(new THREE.Vector3()))
    grid.position.y = cadBounds.min.y - 1
    scene.add(model)
    const surface = bed.children.find(node => (node.userData.name ?? node.name) === 'Build surface')
    const bounds = surface ? new THREE.Box3().setFromObject(surface, true) : null
    if (!carriage) playbackModelError.value = 'G-code playback requires a Carriage group inside Gantry in this CAD export.'
    else if (!bounds || bounds.isEmpty()) playbackModelError.value = 'G-code playback requires a Build surface mesh in the Bed group of this CAD export.'
    else if (thermalAnchors.length !== (fgfPreview.value ? 1 : 2)) playbackModelError.value = 'G-code playback requires the matching nozzle tips in the Carriage group.'
    else {
      const center = bounds.getCenter(new THREE.Vector3())
      // The usable XY rectangle is centered on the physical build surface.
      // Store the neutral tip positions before telemetry articulates the model.
      cadPrintOrigin = new THREE.Vector3(center.x - props.volume.x / 2, bounds.max.y, center.z + props.volume.y / 2)
      const nozzleHeight = new THREE.Box3().setFromObject(carriage, true).min.y
      cadPrintNozzles = thermalAnchors.map(({ object, local }) => {
        const point = object.localToWorld(local.clone())
        return fgfPreview.value ? point : point.setY(nozzleHeight)
      })
      plateFrame = createPlateFrame(bed, cadPrintOrigin)
    }
    thermalModel = model
    frontBarFade = createFrontBarFade(model)
    bedNutcups = createBedNutcups(model)
    motorIndicators = createMotorIndicators(props.cadUrl ? cadMotorAnchors(model) : [])
    scene.add(motorIndicators.group)
    syncMotorIndicators()
    if (fgfPreview.value) {
      heaterBandLabels = createHeaterBandLabels(cadHeaterBandAnchors(carriage))
      scene.add(heaterBandLabels.group)
      syncHeaterBandLabels()
    }
    fanAnimation = createCadFans(cadMotion?.carriage)
    extruderGears = createExtruderGears(cadMotion?.carriage)
    overheadFade = createOverheadFade(gantry, surface)
    if (carriage) {
      const focusBounds = new THREE.Box3()
      for (const { mount } of fanAnimation.rotors) focusBounds.expandByPoint(mount.getWorldPosition(nextToolFocus))
      for (const { object, local } of thermalAnchors) focusBounds.expandByPoint(object.localToWorld(nextToolFocus.copy(local)))
      for (const name of ['T0 drive gear', 'T1 drive gear']) {
        const gear = carriage.getObjectByName(name)
        if (gear) focusBounds.expandByPoint(gear.getWorldPosition(nextToolFocus))
      }
      if (fgfPreview.value) focusBounds.setFromObject(carriage.getObjectByName('GBXToolhead') ?? carriage)
      else if (focusBounds.isEmpty()) focusBounds.setFromObject(carriage)
      toolFocus = focusBounds.getBoundingSphere(new THREE.Sphere())
      carriage.worldToLocal(toolFocus.center)
    }
    syncFanAnimation()
    if (fgfPreview.value) {
      cadPose.value = zeroCadPose()
      applyCadPose(cadPose.value)
    }
    hasCadMotion.value = Boolean(cadMotion)
    cadReady.value = true
    setView(viewMode.value)
    loadPrintProgram()
  } catch (error) {
    if (model) { model.removeFromParent(); disposeScene(model) }
    if (!disposed) cadError.value = `Unable to open CAD: ${error.message}`
  }
}

async function readCad() {
  const maxBytes = 64 * 1024 ** 2
  const file = props.cadFile
  if (file) {
    if (!/\.glb$/i.test(file.name) || file.size > maxBytes) {
      throw new Error('Choose a .glb export no larger than 64 MB.')
    }
    return file.arrayBuffer()
  }
  cadLoad = new AbortController()
  const response = await fetch(props.cadUrl, { mode: 'same-origin', redirect: 'error', signal: cadLoad.signal })
  if (!response.ok) throw new Error(`Printer model request failed (HTTP ${response.status}).`)
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Printer CAD exceeds 64 MB.')
  const data = await response.arrayBuffer()
  if (data.byteLength > maxBytes) throw new Error('Printer CAD exceeds 64 MB.')
  return data
}

watch([cadReady, followTelemetry, telemetryPose, previewReturnPose, isLiveJob,
  () => props.liveSample, () => props.liveState, () => props.motionSampleTime,
  () => Boolean(jogPending.value || (props.jogPoints && previewTarget.value))], syncCadMotion)

function stopCadFrames() {
  cadAnimating = false
}

function setCadPose(pose) {
  const current = cadPose.value
  if (current.x !== pose.x || current.y !== pose.y || current.z !== pose.z) cadPose.value = { ...pose }
}

function syncCadMotion() {
  const pose = telemetryPose.value
  if (props.program || !cadReady.value || (!isLiveJob.value && !followTelemetry.value) || previewReturnPose.value || !props.enabled || document.hidden) {
    stopCadFrames()
    liveTarget = null
    cadTarget = null
    return
  }
  const now = performance.now()
  let timing = { time: props.motionSampleTime, age: props.motionSampleAge }
  const sample = isLiveJob.value ? props.liveSample : null
  const previous = liveTarget
  const tool = props.activeExtruder === 'extruder' ? 0 : props.activeExtruder === 'extruder1' ? 1 : null
  liveTarget = isLiveJob.value ? {
    program: props.liveProgram, state: props.liveState, tool, sample, stamp: timing.time,
  } : null
  if (!pose) {
    stopCadFrames()
    cadTarget = null
    if (isLiveJob.value) revealPrintSample(sample)
    return
  }
  const samePose = cadTarget && cadTarget.x === pose.x && cadTarget.y === pose.y && cadTarget.z === pose.z
  const sameSample = previous?.sample?.time === sample?.time && previous?.sample?.source === sample?.source
  if (previous && liveTarget && props.liveState !== 'printing' && previous.program === liveTarget.program &&
      previous.state === liveTarget.state && previous.tool === tool && samePose && sameSample) return
  const resetLive = liveTarget && (!previous || previous.program !== liveTarget.program ||
    previous.state !== liveTarget.state || previous.tool !== tool || props.liveState !== 'printing' ||
    Boolean(previous.sample) !== Boolean(sample) || sample?.time < previous.sample?.time ||
    sample?.filePosition < previous.sample?.filePosition ||
    (Number.isFinite(timing.time) && Number.isFinite(previous.stamp) && timing.time < previous.stamp))
  const immediate = resetLive || (!liveTarget && previous) || !cadTarget || reducedMotion.matches || jogPending.value ||
    (props.jogPoints && previewTarget.value)
  const matched = sample?.source === 'position' && sample.tool === tool
  if (sample?.source === 'file' && previous?.stamp === timing.time && previous?.sample?.time !== sample.time) {
    // A dispatched file cursor can advance between two motion reports.
    timing = undefined
  }
  cadTarget = pose
  if (immediate) {
    stopCadFrames()
    cadPlayback.reset(pose, now, timing, sample?.time, matched)
    setCadPose(pose)
    if (isLiveJob.value) revealPrintSample(sample)
    return
  }
  cadPlayback.push(pose, now, timing, sample?.time, matched)
  if (!cadAnimating && samePose && sameSample) return
  cadAnimating = true
  scheduleCadFrame()
}

function stepCadMotion(now) {
  const next = cadPlayback.sample(now)
  let pose = next.pose
  const program = liveTarget?.program
  if (program && Number.isFinite(next.pathTime)) {
    const sample = next.pathTime === liveTarget.sample?.time
      ? liveTarget.sample : samplePlayback(program, next.pathTime)
    revealPrintSample(sample)
    // A pair of matched XYZ reports can span a corner. Follow the G-code
    // between those measurements while preserving their real endpoint errors.
    const bracket = next.bracket
    if (bracket && sample?.tool === liveTarget.tool) {
      const start = samplePlayback(program, bracket.startPathTime)
      const end = samplePlayback(program, bracket.endPathTime)
      if (start?.tool === sample.tool && end?.tool === sample.tool) {
        pose = { ...pose }
        for (const axis of ['x', 'y', 'z']) {
          const line = start.position[axis] + (end.position[axis] - start.position[axis]) * bracket.fraction
          pose[axis] += sample.position[axis] - line
        }
      }
    }
  }
  cadAnimating = !next.done
  setCadPose(pose)
}

function syncCadPreview() {
  if (document.hidden || !props.enabled) frameMeter.reset()
  syncCadMotion()
  redrawCad()
}

function applyDrive(now) {
  const { angles, moving } = driveMotion.sample(now)
  extruderGears?.setAngles(...angles)
  gearsTurning = moving
}

function syncFanAnimation() {
  if (!fanAnimation) return
  const now = performance.now()
  const visible = !disposed && props.enabled && !document.hidden
  const live = visible && !props.program
  const animate = visible && fanMotionEnabled()
  fansTurning = animate && !props.program && fanAnimation.rotors.length > 0 && fanStates.value.some(({ running }) => running)
  if (!fansTurning && !(animate && props.program && props.playbackRate > 0)) {
    fanAnimation.stop()
  }
  const drive = live && !reducedMotion.matches && props.telemetryAvailable ? props.driveSample : null
  if (drive) {
    const tool = { extruder: 0, extruder1: 1 }[drive.tool]
    const extraAge = Number.isFinite(drive.receivedAt) ? Math.max(0, now - drive.receivedAt) : 0
    driveMotion.observe({ tool, velocity: drive.velocityMmS, mmPerRev: drive.mmPerRev,
      positionMm: drive.positionMm, positionTimeMs: drive.positionTimeMs,
      positionAgeMs: Number.isFinite(drive.positionAgeMs) ? drive.positionAgeMs + extraAge : null,
      sampleTime: drive.timeMs, sampleAge: drive.ageMs + extraAge }, now)
  } else driveMotion.stop(now)
  if (!props.program) applyDrive(now)
  else {
    gearsTurning = false
    applyPlaybackRotations(printSample.value)
  }
  if (isCad.value) redrawCad()
}

function applyPlaybackRotations(sample) {
  if (!props.program || !props.enabled || document.hidden) return
  const part = samplePartCooling(props.program, props.simulationTime)
  const hotend = sampleHotendCooling(props.program, props.simulationTime)
  if (fanMotionEnabled()) {
    fanAnimation?.setPlayback(part.dutySeconds, props.partFanRatedRpm, hotend.dutySeconds, props.hotendFanRatedRpm,
      part.speed, hotend.speed, props.playbackRate)
  }
  extruderGears?.setAngles(...playbackDriveAngles(props.program, sample, props.driveMmPerRev))
}

function fanMotionEnabled() {
  return props.animateFans ?? !reducedMotion.matches
}

watch([fanStates, () => props.driveSample, () => props.driveMmPerRev, () => props.program, () => props.playbackRate, () => props.enabled,
  () => props.animateFans], syncFanAnimation)

function togglePreviewTarget() {
  if (!props.xyControlsEnabled && !previewTarget.value) return
  const canvas = renderer.domElement
  targetEdited = false
  if (previewTarget.value) {
    cancelTargetDrag()
    targetMarker.visible = false
    previewTarget.value = null
    if (previewReturnPose.value) {
      cadPose.value = previewReturnPose.value
      previewReturnPose.value = null
    }
    canvas.removeAttribute('tabindex')
    canvas.removeAttribute('aria-label')
    redrawCad()
    return
  }
  const { x, y } = cadPose.value
  cadMotion.carriage.updateWorldMatrix(true, true)
  targetOrigin = new THREE.Box3().setFromObject(cadMotion.carriage).getCenter(new THREE.Vector3())
  targetOrigin.x -= x
  targetOrigin.z += y
  targetPlane.constant = -targetOrigin.y
  if (!targetMarker) {
    targetMarker = new THREE.Mesh(new THREE.RingGeometry(targetRadius * 0.65, targetRadius, 32),
      new THREE.MeshBasicMaterial({ color: '#ffd400', side: THREE.DoubleSide, depthTest: false, depthWrite: false }))
    targetMarker.rotation.x = -Math.PI / 2
    targetMarker.renderOrder = 1
    scene.add(targetMarker)
  }
  targetMarker.visible = true
  setTargetPreview({ x, y })
  setView('TOP')
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'XY drag preview canvas')
  canvas.focus({ preventScroll: true })
}

function setTargetPreview(pose) {
  previewTarget.value = pose
  targetMarker.position.set(targetOrigin.x + pose.x, targetOrigin.y, targetOrigin.z - pose.y)
  redrawCad()
}

function intersectTargetPlane(event) {
  const { left, top, width, height } = renderer.domElement.getBoundingClientRect()
  targetRay.setFromCamera(new THREE.Vector2(
    2 * (event.clientX - left) / width - 1, 1 - 2 * (event.clientY - top) / height,
  ), camera)
  return targetRay.ray.intersectPlane(targetPlane, new THREE.Vector3())
}

function startTargetDrag(event) {
  clearThermalHover()
  if (!props.xyControlsEnabled || props.program || isLiveJob.value || !previewTarget.value || !props.enabled || jogPending.value || targetDrag ||
      event.target !== renderer.domElement || event.button !== 0 || !event.isPrimary) return
  const start = intersectTargetPlane(event)
  if (!start || start.distanceTo(targetMarker.position) > targetRadius) return
  event.stopPropagation()
  const canvas = renderer.domElement
  canvas.setPointerCapture(event.pointerId)
  canvas.focus({ preventScroll: true })
  controls.enabled = false
  targetDrag = { id: event.pointerId, start, pose: previewTarget.value }
}

function moveTargetDrag(event) {
  if (!props.xyControlsEnabled || targetDrag?.id !== event.pointerId) return
  event.stopPropagation()
  const point = intersectTargetPlane(event)
  if (point) {
    const { pose, start } = targetDrag
    setTargetPreview(offsetCadPreviewTarget(pose, point.x - start.x, start.z - point.z, cadPreviewAxes.value))
  }
}

function clearThermalHover() {
  hoverPointer = null
  thermalLayout.value = []
  if (hoverFrame !== null) cancelAnimationFrame(hoverFrame)
  hoverFrame = null
}

function onScenePointerMove(event) {
  moveTargetDrag(event)
  if (props.program || !props.enabled || event.buttons || event.pointerType === 'touch' ||
      event.target !== renderer?.domElement) {
    clearThermalHover()
    return
  }
  const { left, top, width, height } = root.value.getBoundingClientRect()
  hoverPointer = new THREE.Vector2(
    2 * (event.clientX - left) / width - 1, 1 - 2 * (event.clientY - top) / height,
  )
  if (hoverFrame === null) hoverFrame = requestAnimationFrame(now => {
    hoverFrame = null
    updateThermalOverlays(now, true)
  })
}

function finishTargetDrag() {
  const { id } = targetDrag
  targetDrag = null
  controls.enabled = true
  const canvas = renderer.domElement
  if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
}

function endTargetDrag(event) {
  if (!props.xyControlsEnabled || targetDrag?.id !== event.pointerId) return
  moveTargetDrag(event)
  const changed = previewTarget.value.x !== targetDrag.pose.x || previewTarget.value.y !== targetDrag.pose.y
  finishTargetDrag()
  if (changed) applyTargetPreview()
}

async function submitTargetJog() {
  const request = props.xyJog
  if (!props.xyControlsEnabled || !request || !confirmedTarget.value || jogPending.value) {
    jogStatus.value = 'Jog not sent: physical control is unavailable.'
    if (previewTarget.value) togglePreviewTarget()
    return
  }
  jogPending.value = true
  stopStatus.value = ''
  const target = { x: cadPose.value.x, y: cadPose.value.y }
  previewReturnPose.value = null
  targetEdited = false
  followTelemetry.value = true
  if (telemetryPose.value) cadPose.value = { ...telemetryPose.value }
  jogStatus.value = 'XY jog requested. Waiting for the printer.'
  try {
    const result = await request(target)
    const actualPose = liveCadPose({ x: result.actual[0], y: result.actual[1], z: result.actual[2] })
    if (!actualPose) throw new Error('Jog finished but reported position cannot be displayed. Check the printer before moving again.')
    stopCadFrames()
    cadTarget = actualPose
    cadPlayback.reset(actualPose, performance.now())
    cadPose.value = actualPose
    const targetXY = result.target.map(value => value.toFixed(2)).join(', ')
    const actualXYZ = result.actual.map(value => value.toFixed(2)).join(', ')
    jogStatus.value = `${result.matched ? 'Jog complete' : 'Position did not match; check the printer'}. Requested XY: ${targetXY} mm. Reported XYZ: ${actualXYZ} mm.`
    if (!result.matched && previewTarget.value) togglePreviewTarget()
  } catch (error) {
    jogStatus.value = error.message
    if (previewTarget.value) togglePreviewTarget()
  } finally {
    jogPending.value = false
  }
}

async function stopPrinter() {
  if (props.jogPoints && previewTarget.value) togglePreviewTarget()
  const request = props.emergencyStop
  if (!request) {
    stopStatus.value = 'Stop unavailable. Use the printer’s physical stop immediately.'
    return
  }
  stopStatus.value = 'Emergency stop requested. Use the physical stop if needed.'
  try {
    await request()
    stopStatus.value = 'Moonraker acknowledged the emergency stop.'
  } catch (error) {
    stopStatus.value = error.message
  }
}

function applyTargetPreview() {
  if (!props.xyControlsEnabled || props.program || isLiveJob.value) return
  previewReturnPose.value ??= { ...cadPose.value }
  cadPose.value = { ...cadPose.value, ...previewTarget.value }
  if (props.jogPoints) submitTargetJog()
}

function cancelTargetDrag(event) {
  if (!targetDrag || (event && targetDrag.id !== event.pointerId)) return
  const { pose } = targetDrag
  finishTargetDrag()
  setTargetPreview(pose)
}

function onTargetKey(event) {
  if (!props.xyControlsEnabled || props.program || isLiveJob.value || !previewTarget.value || !props.enabled || jogPending.value || targetDrag || event.target !== renderer.domElement) return
  if (event.key === 'Enter') {
    event.preventDefault()
    applyTargetPreview()
    return
  }
  const deltas = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] }
  const delta = deltas[event.key]
  if (!delta) return
  event.preventDefault()
  targetEdited = true
  setTargetPreview(offsetCadPreviewTarget(previewTarget.value, ...delta, cadPreviewAxes.value))
}

watch(() => props.xyControlsEnabled, (enabled) => {
  if (!enabled && previewTarget.value) togglePreviewTarget()
})

let lastChainUpdate = -Infinity
const chainDisplacement = new THREE.Vector3()
function applyCadPose({ x, y, z }) {
  if (!cadMotion) return
  if (!fgfPoseAllowed({ z })) {
    cadMotionError.value = 'FGF preview pose exceeds the reduced Z clearance. Holding pose.'
    return
  }
  const { gantry, bed, carriage, moveChains, origin } = cadMotion
  // The GLB is in meters: local +Z is screen right, +X is rearward, and -Y lowers the bed.
  carriage.position.z = origin.carriage + x / 1000
  gantry.position.x = origin.gantry + y / 1000
  bed.position.y = origin.bed - z / 1000
  if (viewMode.value === 'TOOLHEAD' && toolFocusWorld) {
    carriage.localToWorld(nextToolFocus.copy(toolFocus.center))
    const delta = toolFocusWorld.sub(nextToolFocus)
    camera.position.sub(delta)
    controls.target.sub(delta)
    toolFocusWorld.copy(nextToolFocus)
  }
  if (viewMode.value === 'PRINT' && printFocusY !== null && plateFrame) {
    plateFrame.updateWorldMatrix(true, false)
    const y = plateFrame.matrixWorld.elements[13]
    camera.position.y += y - printFocusY
    controls.target.y += y - printFocusY
    printFocusY = y
  }
  const now = performance.now()
  if (moveChains && (!isLiveJob.value || !cadAnimating || now - lastChainUpdate >= 50)) {
    lastChainUpdate = now
    try {
      moveChains[0]?.(chainDisplacement.set(0, 0, x / 1000))
      moveChains[1]?.(chainDisplacement.set(y / 1000, 0, 0))
      moveChains[2]?.(chainDisplacement.set(0, -z / 1000, 0))
      cadMotionError.value = ''
    } catch (error) {
      cadMotionError.value = error.message
    }
  }
}
watch(cadPose, (pose) => {
  if (props.program || !cadMotion) return
  applyCadPose(pose)
  if (props.jogPoints && previewTarget.value && !targetDrag && !targetEdited && !previewReturnPose.value) {
    setTargetPreview({ x: pose.x, y: pose.y })
  }
  redrawCad()
}, { deep: true, flush: 'sync' })

watch(() => props.xyJog, (request, previous) => {
  if (!request && previous && previewTarget.value) togglePreviewTarget()
})

function redrawCad() {
  if (drawingCad) return
  redrawRequested = true
  scheduleCadFrame()
}

function scheduleCadFrame() {
  if (cadFrame === null && !disposed && cadReady.value && props.enabled && !document.hidden) {
    cadFrame = requestAnimationFrame(drawCad)
  }
}

function drawCad(now) {
  cadFrame = null
  if (disposed || !cadReady.value || !props.enabled || document.hidden) return
  const moving = cadAnimating
  if (moving || redrawRequested || fansTurning || gearsTurning || frontBarFading || overheadFading || toolpathBuilding) {
    drawingCad = true
    redrawRequested = false
    if (moving) stepCadMotion(now)
    if (fansTurning) fanAnimation.update(fanStates.value, now / 1000)
    if (gearsTurning) applyDrive(now)
    if (motorIndicators?.group.visible) motorIndicators.update(motorStates.value)
    if (heaterBandLabels?.group.visible) heaterBandLabels.update(heaterBandStates.value)
    frontBarFading = frontBarFade.update(camera, controls.target, now, reducedMotion.matches)
    overheadFading = overheadFade.update(camera, controls.target, now, reducedMotion.matches)
    const inspectPrint = viewMode.value === 'PRINT'
    const ratio = renderResolution.observe(now, moving || fansTurning || gearsTurning || Boolean(props.program && now - simulationAdvancedAt < 100), inspectPrint)
    if (ratio !== null) renderer.setPixelRatio(ratio)
    toolpathBuilding = toolpath?.updateView(camera, renderer.domElement.height, inspectPrint) ?? false
    overheadFade.render(renderer, scene, camera)
    frameMeter.drawn(performance.now())
    updateThermalOverlays(now)
    drawingCad = false
  }
  if (cadAnimating || fansTurning || gearsTurning || frontBarFading || overheadFading || toolpathBuilding) scheduleCadFrame()
}

function syncMotorIndicators() {
  if (!motorIndicators) return
  motorIndicators.group.visible = !props.program && props.enabled && !document.hidden
  redrawCad()
}

watch([motorStates, () => props.enabled, () => props.program], syncMotorIndicators)

function syncHeaterBandLabels() {
  if (!heaterBandLabels) return
  heaterBandLabels.group.visible = props.enabled && !document.hidden
  heaterBandLabels.update(heaterBandStates.value)
  redrawCad()
}

watch([heaterBandStates, () => props.enabled, () => props.program], syncHeaterBandLabels)

const hoverCenter = new THREE.Vector3()
let lastThermalPick = -Infinity
function updateThermalOverlays(now = performance.now(), pointerMoved = false) {
  if (fgfPreview.value || !hoverPointer || !thermalModel || !props.enabled || props.program) return
  if ((!pointerMoved || cadAnimating) && now - lastThermalPick < 100) return
  lastThermalPick = now
  hoverRay.setFromCamera(hoverPointer, camera)
  // Reject rays outside the two hotend regions before testing any CAD triangles.
  const nearHotend = thermalAnchors.some(({ object, local }) => {
    object.localToWorld(hoverCenter.copy(local))
    hoverCenter.y += 65
    return hoverRay.ray.distanceSqToPoint(hoverCenter) <= 84 ** 2
  })
  let hovered = null
  if (nearHotend) hovered = hoveredThermalPart(hoverRay, thermalModel, thermalAnchors)
  if (!hovered && thermalLayout.value.length === 0) return
  const next = layoutThermalCallouts(thermalAnchors.filter(({ id }) => id === hovered).map(({ id, object, local }) =>
    ({ id, point: object.localToWorld(local.clone()) })), camera, root.value.clientWidth, root.value.clientHeight)
  const previous = thermalLayout.value
  if (next.length !== previous.length || next.some((card, i) =>
    card.id !== previous[i].id || ['x', 'y', 'anchorX', 'anchorY', 'width', 'endX', 'endY']
      .some((key) => Math.abs(card[key] - previous[i][key]) > 0.25))) thermalLayout.value = next
}

function loadPrintProgram() {
  if (!renderer || disposed) return
  toolpath?.dispose()
  toolpath = null
  toolpathProgram = null
  toolpathBuilding = false
  revealedSample = null
  const activeProgram = printProgram.value
  if (fgfPreview.value && plateFrame) {
    playbackModelError.value = activeProgram
      ? cadPrintProgramError(activeProgram, cadPrintNozzles.length, fgfMaxHeight.value) : ''
  }
  clearTrail()
  if ((props.program || isLiveJob.value) && previewTarget.value) togglePreviewTarget()
  if (props.program) {
    emit('playback-ready', Boolean(plateFrame) && !playbackModelError.value)
    stopCadFrames()
    cadTarget = null
    clearThermalHover()
  } else {
    if (cadMotion) {
      applyCadPose(cadPose.value)
      syncCadPreview()
    } else if (machine && props.position) {
      target = mapGigabot4Position(props.position, props.volume, machine.nozzleHeight)
    }
  }
  if (!activeProgram || !plateFrame || playbackModelError.value) {
    if (viewMode.value === 'PRINT') setView('ISO')
    return
  }
  if (!props.enabled || document.hidden) return
  toolpath = createPrintToolpath(activeProgram)
  toolpathProgram = activeProgram
  // Thermal picking tests the CAD assembly and skips the plate-attached print.
  toolpath.group.traverse(node => { node.raycast = () => {} })
  plateFrame.add(toolpath.group)
  if (props.program) syncPrintSample()
  else revealPrintSample(props.liveSample)
  if (viewMode.value === 'PRINT') setView('PRINT')
}

function revealPrintSample(sample) {
  if (!props.enabled || document.hidden || !toolpath || toolpathProgram !== printProgram.value) return
  if (toolpath.group.visible === Boolean(sample) && revealedSample?.moveIndex === sample?.moveIndex &&
      revealedSample?.progress === sample?.progress) return
  toolpath.group.visible = Boolean(sample)
  if (sample) toolpath.reveal(sample)
  revealedSample = sample
  if (isCad.value) redrawCad()
}

function syncPrintSample() {
  if (!props.program || !toolpath || !props.enabled || document.hidden) return
  const sample = printSample.value
  revealPrintSample(sample)
  applyPlaybackRotations(sample)
  if (sample) applyCadPose(cadPrintPose(sample.position, sample.tool, cadPrintOrigin, cadPrintNozzles))
  simulationAdvancedAt = performance.now()
}
function resumePrint() {
  if (!printProgram.value || !props.enabled || document.hidden) return
  if (!toolpath) loadPrintProgram()
  else if (props.program) syncPrintSample()
  else syncCadMotion()
}
watch([printProgram, isLiveJob], loadPrintProgram)
watch(printSample, syncPrintSample)

function syncCameraClipping() {
  const closeup = viewMode.value === 'PRINT' || viewMode.value === 'TOOLHEAD'
  // Retain overview depth precision while allowing close inspection in every view.
  const near = isCad.value && !closeup ? Math.max(1, Math.min(25, controls.getDistance() / 20)) : 1
  if (camera.near === near) return
  camera.near = near
  camera.updateProjectionMatrix()
}

function setView(mode) {
  if (mode === 'PRINT' && (!toolpath || toolpath.bounds.isEmpty())) mode = 'ISO'
  if (mode === 'TOOLHEAD' && !toolFocus) mode = 'ISO'
  viewMode.value = mode
  if (!camera) return
  const directions = { ISO: [0.52, 0.25, 1], FRONT: [0, 0, 1], TOP: [0, 1, 0.001] }
  syncCameraClipping()
  printFocusY = null
  toolFocusWorld = null
  if (mode === 'TOOLHEAD') {
    toolFocusWorld = cadMotion.carriage.localToWorld(toolFocus.center.clone())
    const angle = THREE.MathUtils.degToRad(camera.fov / 2)
    const halfFov = Math.min(angle, Math.atan(Math.tan(angle) * camera.aspect))
    controls.target.copy(toolFocusWorld)
    // Look over the front crossbar at both drive gears and all four fan faces.
    camera.position.copy(toolFocusWorld).addScaledVector(new THREE.Vector3(0.3, 1, 0.3).normalize(),
      (toolFocus.radius + 20) / Math.sin(halfFov))
    controls.update()
    redrawCad()
    return
  }
  if (mode === 'PRINT') {
    plateFrame.updateWorldMatrix(true, false)
    const sphere = toolpath.bounds.clone().applyMatrix4(plateFrame.matrixWorld).getBoundingSphere(new THREE.Sphere())
    const angle = THREE.MathUtils.degToRad(camera.fov / 2)
    const halfFov = Math.min(angle, Math.atan(Math.tan(angle) * camera.aspect))
    controls.target.copy(sphere.center)
    camera.position.copy(sphere.center).addScaledVector(new THREE.Vector3(0.55, 0.8, 1).normalize(),
      Math.max(35, sphere.radius * 1.15) / Math.sin(halfFov))
    printFocusY = plateFrame.matrixWorld.elements[13]
    controls.update()
    if (isCad.value) redrawCad()
    return
  }
  if (isCad.value) {
    if (!cadBounds) return
    const sphere = cadBounds.getBoundingSphere(new THREE.Sphere())
    const angle = THREE.MathUtils.degToRad(camera.fov) / 2
    const fov = Math.min(angle, Math.atan(Math.tan(angle) * camera.aspect))
    controls.enableDamping = false
    controls.target.copy(sphere.center)
    camera.position.copy(sphere.center).addScaledVector(
      new THREE.Vector3(...directions[mode]).normalize(), sphere.radius / Math.sin(fov),
    )
    camera.lookAt(sphere.center)
    controls.update()
    redrawCad()
    return
  }
  controls.target.set(-35, machine.visualTop / 2, 0)
  camera.position.copy(controls.target).add(new THREE.Vector3(...directions[mode]))
  camera.lookAt(controls.target)

  // Fit the projected bounds, allowing for the side display and toolhead.
  const vertical = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  let distance = 0
  const inverse = camera.quaternion.clone().invert()
  for (const x of [-machine.outerWidth / 2, machine.outerWidth / 2]) {
    for (const y of [-machine.visualTop / 2, machine.visualTop / 2]) {
      for (const z of [-machine.outerDepth / 2, machine.outerDepth / 2]) {
        const corner = new THREE.Vector3(x, y, z).applyQuaternion(inverse)
        distance = Math.max(distance, corner.z + 1.12 * Math.max(
          Math.abs(corner.x) / (vertical * camera.aspect), Math.abs(corner.y) / vertical,
        ))
      }
    }
  }
  camera.position.copy(controls.target).addScaledVector(
    new THREE.Vector3(...directions[mode]).normalize(), distance,
  )
  controls.update()
}

function resize() {
  const { clientWidth: width, clientHeight: height } = root.value
  if (!width || !height) return
  const aspect = width / height
  if (camera.aspect !== aspect) {
    camera.aspect = aspect
    camera.updateProjectionMatrix()
  }
  renderer.setSize(width, height, false)
  renderer.domElement.style.width = `${width}px`
  renderer.domElement.style.height = `${height}px`
  if (isCad.value) redrawCad()
}

function updateMotion() {
  machine.carriage.position.x = display.x
  machine.updateCableCarrier(display.x)
  machine.gantry.position.z = display.z
  machine.bed.position.y = display.bedY
}

function clearTrail() {
  trailCount = 0
  trailLine?.geometry.setDrawRange(0, 0)
}

function syncAnimation() {
  if (props.enabled && !document.hidden && renderer) {
    if (frame === null) frame = requestAnimationFrame(render)
  } else {
    frameMeter.reset()
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    lastFrame = 0
    clearTrail()
  }
}

function render(timestamp) {
  const blend = lastFrame ? 1 - Math.exp(-(timestamp - lastFrame) / 85) : 1
  lastFrame = timestamp
  for (const axis of ['x', 'z', 'bedY']) display[axis] += (target[axis] - display[axis]) * blend
  updateMotion()
  controls.update()
  renderer.render(scene, camera)
  frameMeter.drawn(performance.now())
  updateThermalOverlays(timestamp)
  frame = requestAnimationFrame(render)
}

watch(() => [props.position?.x, props.position?.y, props.position?.z], () => {
  if (props.program || !machine || !props.position) return
  target = mapGigabot4Position(props.position, props.volume, machine.nozzleHeight)
  if (!props.showTrail || frame === null) return
  if (trailCount === maxTrailPoints) {
    trail.copyWithin(0, 3)
    trailCount--
  }
  trail.set([target.x, props.position.z, target.z], trailCount++ * 3)
  trailAttribute.needsUpdate = true
  trailLine.geometry.setDrawRange(0, trailCount)
})
watch(() => props.enabled, (enabled) => {
  if (!enabled) {
    frameMeter.reset()
    clearThermalHover()
    cancelTargetDrag()
    if (props.jogPoints && previewTarget.value) togglePreviewTarget()
  } else resumePrint()
  if (isCad.value) syncCadPreview()
  else syncAnimation()
})
watch(() => props.showTrail, clearTrail)
watch(showPanels, (visible) => { if (machine) machine.enclosure.visible = visible })
onMounted(createScene)
onMounted(() => document.addEventListener('visibilitychange', syncMotorIndicators))
onMounted(() => document.addEventListener('visibilitychange', syncHeaterBandLabels))
function disposeScene(root) {
  const resources = new Set()
  root?.traverse((object) => {
    if (object.isInstancedMesh) resources.add(object)
    const { geometry, material } = object
    if (geometry) resources.add(geometry)
    if (material) resources.add(material)
    if (material?.map) resources.add(material.map)
  })
  for (const resource of resources) resource.dispose()
}

onBeforeUnmount(() => {
  disposed = true
  frameMeter.reset()
  clearThermalHover()
  if (targetDrag) finishTargetDrag()
  cadLoad?.abort()
  if (frame !== null) cancelAnimationFrame(frame)
  if (cadFrame !== null) cancelAnimationFrame(cadFrame)
  reducedMotion?.removeEventListener('change', syncFanAnimation)
  reducedMotion?.removeEventListener('change', syncCadPreview)
  document.removeEventListener('visibilitychange', syncFanAnimation)
  document.removeEventListener('visibilitychange', resumePrint)
  stopCadFrames()
  document.removeEventListener('visibilitychange', syncAnimation)
  document.removeEventListener('visibilitychange', syncCadPreview)
  document.removeEventListener('visibilitychange', syncMotorIndicators)
  document.removeEventListener('visibilitychange', syncHeaterBandLabels)
  observer?.disconnect()
  controls?.dispose()
  overheadFade?.dispose()
  extruderGears?.dispose()
  bedNutcups?.dispose()
  frontBarFade?.dispose()
  toolpath?.dispose()
  disposeScene(scene)
  renderer?.dispose()
  renderer?.domElement.remove()
})
</script>

<style scoped>
.print-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 14px; padding: 10px 16px; border-top: 1px solid var(--border); font-size: 11px; color: var(--muted); }
.print-legend-title { color: var(--fg); font-weight: 600; }
.print-legend-item { display: inline-flex; align-items: center; gap: 6px; }
.print-legend-item i { width: 9px; height: 9px; flex: none; border-radius: 2px; }
.cad-follow-status { top: 45px; left: 20px; max-width: calc(100% - 40px); padding: 6px 8px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface-1); color: var(--fg); font-size: 12px; line-height: 1.4; letter-spacing: normal; }
.fan-indicator { display: inline-flex; color: var(--dim); }
.fan-indicator svg { display: block; width: 14px; height: 14px; fill: currentColor; }
.fan-indicator.running { color: var(--brand); }
.fan-indicator.unknown { opacity: .5; }
.fan-rotor { transform-origin: 12px 12px; animation: fan-spin 1s linear infinite paused; }
.running:not(.motion-off) .fan-rotor { animation-play-state: running; }
@keyframes fan-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .fan-indicator:not(.motion-on) .fan-rotor { animation-play-state: paused; } }
.callout-fans { border-top: 1px solid var(--border); margin-top: 5px; padding-top: 4px; font-size: 9px; color: var(--muted); }
.callout-fans > div { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
.callout-fan-label { display: inline-flex; align-items: center; gap: 4px; }
.callout-fans b { color: var(--fg); font-weight: 400; }
.callout-fans small { font-size: 8px; color: var(--dim); }
.thermal-overlays { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.thermal-leaders { position: absolute; inset: 0; overflow: hidden; }
.thermal-leaders path { fill: none; stroke: var(--muted); stroke-width: 1; opacity: .7; }
.thermal-leaders circle { fill: var(--surface-0); stroke: var(--muted); stroke-width: 1.5; }
.thermal-leaders .tool-active path, .thermal-leaders .tool-active circle { stroke: var(--brand); opacity: 1; }
.thermal-callout { position: absolute; height: 130px; padding: 9px 11px; border: 1px solid var(--border-2); border-radius: var(--radius-sm); background: rgba(24,27,32,.94); box-shadow: var(--shadow-sm); font-variant-numeric: tabular-nums; }
.thermal-callout.tool-active { border-color: var(--brand-700); box-shadow: 0 0 18px rgba(255,212,0,.1); }
.thermal-callout-label { display: flex; align-items: center; justify-content: space-between; font-size: 10px; color: var(--muted); }
.active-tool-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.thermal-callout-value { font-size: 21px; line-height: 1.35; color: var(--fg); white-space: nowrap; }
.thermal-callout-value small { font-size: 10px; color: var(--muted); }
.thermal-callout-value small span { color: var(--dim); }
.thermal-callout-status { font-size: 9px; color: var(--dim); }
.tool-active .thermal-callout-status { color: var(--brand); }
.cad-motion { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 6px 16px; }
.cad-motion p { flex-basis: 100%; }
.motion-details { flex-basis: 100%; color: var(--muted); font-size: 12px; }
.motion-details summary { cursor: pointer; padding: 6px 0; }
.motion-details summary:focus-visible { outline: none; box-shadow: var(--focus-ring); }
.motion-details p + p { margin-top: 6px; }
.cad-motion label { display: grid; flex: 1 1 110px; gap: 5px; font-size: 12px; }
.cad-motion input { width: 100%; accent-color: var(--brand); }
.cad-motion .cad-follow { display: flex; flex: none; align-items: center; }
.cad-motion .cad-follow input { width: auto; }
.cad-motion .emergency-stop { color: var(--fg); border-color: var(--error); background: rgba(239,68,68,.08); }
.cad-motion .emergency-stop:hover { background: rgba(239,68,68,.18); border-color: var(--error); }
</style>
