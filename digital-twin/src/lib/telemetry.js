import { DRIVE_SAMPLE_HOLD_MS, extruderDriveReading } from './extruderDrive.js'

/**
 * Adapter contract for the dashboard.
 * Sample (versioned) normalized state:
 * {type:'telemetry', version:1, timestamp: ISO, machine:{id,name,model,volume:{x,y,z}},
 *  motion:{position:{x,y,z},homed_axes:'xyz',speed_mm_s,extruding,active_extruder,extruder_velocity_mm_s,
 *    extruder_sample_time_ms,extruder_sample_age_ms,extruder_position_mm,extruder_position_time_ms,
 *    extruder_position_age_ms,extruder_drives},
 *  heaters:{nozzle:{actual,target},nozzle_right:{actual,target},bed:{actual,target},
 *    extruder:{actual,target},extruder1:{actual,target},extruder2:{actual,target}},
 *  fans:{part_cooling:{speed,rpm},hotend_cooling:{speed,rpm}},
 *  job:{state,file,progress,elapsed_s,remaining_s,layer,total_layers},
 *  system:{cpu_pct,ram_pct,pi_temp_c},connection:{moonraker:'connected',mcu:'ready'}}
 */
export const MACHINE = { id:'GB4-042', name:'Gigabot 4', model:'GB4', volume:{x:590,y:600,z:600} }
const clamp = (v,min,max) => Math.max(min,Math.min(max,v))
const now = () => new Date().toISOString()
export const emptyTelemetry = () => ({
  machine: { ...MACHINE, id: '—' },
  motion: { position: null, homed_axes: null, speed_mm_s: null, extruding: null },
  heaters: { nozzle: {}, bed: {} },
  fans: {},
  job: {},
  system: {},
  connection: {},
})
const initialState = () => ({
  type:'telemetry', version:1, timestamp:now(), machine:{...MACHINE,volume:{...MACHINE.volume}},
  motion:{position:{x:295,y:300,z:164},homed_axes:'xyz',speed_mm_s:78,extruding:true,active_extruder:'extruder',
    motors:{x:{enabled:true,homed:true},y:{enabled:true,homed:true},z:{enabled:true,homed:true}}},
  heaters:{nozzle:{actual:219.4,target:220},nozzle_right:{actual:34.2,target:0},bed:{actual:64.8,target:65}},
  fans:{part_cooling:{speed:.65},hotend_cooling:{speed:1}},
  job:{state:'printing',file:'production_bracket_v3.gcode',progress:.674,elapsed_s:17520,remaining_s:8470,layer:208,total_layers:312},
  system:{cpu_pct:17,ram_pct:31,pi_temp_c:46.2},connection:{moonraker:'connected',klipper:'ready'}
})
function clone(v) { return JSON.parse(JSON.stringify(v)) }
export class MockTelemetry {
  constructor(){this.state=initialState();this.subscribers=new Set();this.timer=null;this.tick=0}
  connect(onState,onStatus){this.subscribers.add(onState);onStatus?.('demo');onState(clone(this.state));if(!this.timer)this.timer=setInterval(()=>this.update(),200);return ()=>{this.subscribers.delete(onState);if(!this.subscribers.size){clearInterval(this.timer);this.timer=null}}}
  update(){
    this.tick++
    const t=this.tick*.055, s=this.state
    const span=80, x=295+Math.sin(t)*span, y=300+Math.cos(t*.73)*span
    s.motion.position={x,y,z:164+Math.min(1,this.tick/15000)*7}
    s.motion.speed_mm_s=clamp(65+Math.sin(t*.85)*32,0,120)
    s.motion.extruding=Math.sin(t*1.7)>-.15
    s.heaters.nozzle.actual=219.4+Math.sin(t*.21)*.75
    s.heaters.bed.actual=64.8+Math.sin(t*.11)*.22
    s.system.cpu_pct=clamp(17+Math.sin(t*.12)*4,0,100)
    s.system.ram_pct=31
    s.system.pi_temp_c=46.2+Math.sin(t*.09)*.5
    s.job.progress=clamp(s.job.progress+.0000022,0,1)
    s.job.elapsed_s+=.2;s.job.remaining_s=Math.max(0,s.job.remaining_s-.2)
    s.job.layer=Math.min(s.job.total_layers,208+Math.floor((s.job.progress-.674)*312))
    s.timestamp=now()
    for(const fn of this.subscribers)fn(clone(s))
  }
}
/**
 * The browser talks only to the telemetry gateway, never directly to Moonraker.
 * Pass a same-origin, authenticated, access-controlled gateway URL; don't expose API keys in frontend.
 * Reconnect uses an exponential backoff and the API never queues unlimited messages.
 */
export function localViewerGateway(location) {
  if (location?.protocol !== 'http:' || location.port !== '4173'
      || !['127.0.0.1', 'localhost'].includes(location.hostname)) return null
  const port = new URLSearchParams(location.search).get('gateway_port')
  if (!port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return null
  return `ws://127.0.0.1:${port}/telemetry`
}

export function hostedViewerGateway(location) {
  const url = new URL('/digital-twin/telemetry', location.origin)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}

export class GatewayTelemetry {
  constructor(url){this.url=url}
  connect(onState,onStatus){
    let closed = false, socket, reconnect, watchdog, attempt = 0
    const open=()=>{
      if(closed)return
      onStatus?.('connecting')
      try {
        socket = new WebSocket(this.url)
      } catch {
        onStatus?.('invalid gateway URL')
        return
      }
      const checkFreshness = () => {
        clearTimeout(watchdog)
        watchdog = setTimeout(() => socket.close(), 8000)
      }
      checkFreshness()
      socket.onmessage = ({ data: raw }) => {
        let data
        try { data = JSON.parse(raw) } catch { socket.close(4000, 'Invalid telemetry'); return }
        if (!validSnapshot(data)) { socket.close(4000, 'Invalid telemetry'); return }
        checkFreshness()
        attempt = 0
        onState(data)
        onStatus?.(data.connection.moonraker !== 'connected' ? 'waiting for Moonraker'
          : data.connection.klipper === 'ready' ? 'live' : 'Klipper ' + data.connection.klipper)
      }
      socket.onclose = () => {
        clearTimeout(watchdog)
        if (closed) return
        onState(emptyTelemetry())
        onStatus?.('gateway disconnected')
        reconnect = setTimeout(open, Math.min(15000, 600 * 2 ** attempt++))
      }
    }
    open()
    return ()=>{closed=true;clearTimeout(reconnect);clearTimeout(watchdog);socket?.close()}
  }
}
function validSnapshot(data) {
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
  const axes = ['x', 'y', 'z']
  return data?.type === 'telemetry' && data.version === 1
    && object(data.machine) && ['id', 'name', 'model'].every((key) => typeof data.machine[key] === 'string')
    && axes.every((axis) => Number.isFinite(data.machine.volume?.[axis]) && data.machine.volume[axis] > 0 && data.machine.volume[axis] <= 3000)
    && object(data.motion) && (data.motion.position === null || axes.every((axis) => Number.isFinite(data.motion.position?.[axis])))
    && object(data.heaters) && object(data.job) && object(data.system) && object(data.connection)
    && typeof data.connection.moonraker === 'string' && typeof data.connection.klipper === 'string'
}
export const formatDuration = (secs) => Number.isFinite(secs)
  ? `${Math.floor(secs/3600)}h ${String(Math.floor(secs%3600/60)).padStart(2,'0')}m` : '—'

const extruderNames = ['extruder', 'extruder1']

export function drivePitches(packet) {
  return extruderNames.map(tool => extruderDriveReading(packet.motion?.extruder_drives?.[tool], null,
    packet.machine?.model === 'GB4').mmPerRev)
}

function driveSample(packet, receivedAt, now, afterTime) {
  const { motion } = packet
  if (!extruderNames.includes(motion?.active_extruder)) return null
  const { active_extruder: tool, extruder_velocity_mm_s: velocityMmS,
    extruder_sample_age_ms: ageMs, extruder_sample_time_ms: timeMs } = motion
  if (![velocityMmS, ageMs, timeMs, receivedAt, now].every(Number.isFinite) || ageMs < 0 || timeMs < 0
      || timeMs <= afterTime || now < receivedAt || ageMs + now - receivedAt >= DRIVE_SAMPLE_HOLD_MS) return null
  const reading = extruderDriveReading(motion.extruder_drives?.[tool], velocityMmS, packet.machine?.model === 'GB4')
  const { extruder_position_mm: position, extruder_position_time_ms: positionTime,
    extruder_position_age_ms: positionAge } = motion
  const freshPosition = [position, positionTime, positionAge].every(Number.isFinite) && positionAge >= 0
    && positionTime >= 0 && positionTime > afterTime && positionAge + now - receivedAt < DRIVE_SAMPLE_HOLD_MS
  return { ...reading, tool, ageMs, timeMs, receivedAt, positionMm: freshPosition ? position : null,
    positionTimeMs: freshPosition ? positionTime : null, positionAgeMs: freshPosition ? positionAge : null }
}

export function createLiveDriveReader() {
  let previous = null, lastTime = -Infinity, afterTime = -Infinity
  return (packet, receivedAt, now) => {
    if (packet?.source !== 'moonraker' || packet.connection?.moonraker !== 'connected' || packet.connection.klipper !== 'ready') {
      previous = null
      lastTime = afterTime = -Infinity
      return null
    }
    // A heater update can repeat a feed reading sampled before a pause, job
    // change or tool swap. A newer E sample can describe manual feed in any state.
    if (previous && (previous.job?.id !== packet.job?.id || previous.job?.state !== packet.job?.state
        || previous.motion?.active_extruder !== packet.motion?.active_extruder)) afterTime = lastTime
    previous = packet
    const time = packet.motion?.extruder_sample_time_ms
    if (Number.isFinite(time)) lastTime = Math.max(lastTime, time)
    return driveSample(packet, receivedAt, now, afterTime)
  }
}

export async function requestPrinterAction(gateway, path, payload, timeout, failureMessage) {
  const url = new URL(gateway, location.href)
  url.pathname = path
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    let submitted = false
    const fail = () => finish(new Error(failureMessage(submitted)))
    const timer = setTimeout(fail, timeout)
    function finish(error, result) {
      clearTimeout(timer)
      socket.onclose = socket.onerror = socket.onmessage = null
      socket.close()
      if (error) reject(error)
      else resolve(result)
    }
    socket.onopen = () => {
      socket.send(JSON.stringify(payload))
      submitted = true
    }
    socket.onerror = socket.onclose = fail
    socket.onmessage = ({ data }) => {
      try {
        const reply = JSON.parse(data)
        if (reply.ok === true) finish(null, reply)
        else if (reply.ok === false && typeof reply.error === 'string') finish(new Error(reply.error))
        else fail()
      } catch {
        fail()
      }
    }
  })
}
