import { classifyPrintFeature } from './printFeatures.js'
import { readPrintMove } from './printMoveStore.js'

// Printer-space positions (mm) and nominal commanded time (seconds). Preview only.
const AXES = ['x', 'y', 'z']
const ORIGIN = { x: 0, y: 0, z: 0 }
const TURN = 2 * Math.PI
const EPS = 1e-9
const MAX_MOVES = 5_000_000
const HOTEND_FAN_THRESHOLD = 50 // GB4 fff_heaters.cfg
const LAYER_TAG = /^[ \t]*;[ \t]*(?:LAYER_CHANGE\b|CHANGE_LAYER\b|BEFORE_LAYER_CHANGE\b|LAYER(?:_NUM)?[ \t]*:[ \t]*-?\d+\b)/im

function setFanOutput(events, time, speed) {
  const last = events.at(-1)
  if (speed === (last?.speed ?? 0)) return
  if (last?.time === time) {
    if (speed === (events.at(-2)?.speed ?? 0)) events.pop()
    else last.speed = speed
    return
  }
  const dutySeconds = last ? last.dutySeconds + last.speed * (time - last.time) : 0
  events.push({ time, speed, dutySeconds })
}

function interpolate(start, end, t) {
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
    z: start.z + (end.z - start.z) * t,
  }
}

function signedSweep(a, b, clockwise) {
  const sweep = clockwise ? -((a - b + TURN) % TURN) : (b - a + TURN) % TURN
  return Math.abs(sweep) < EPS ? (clockwise ? -TURN : TURN) : sweep
}

// I/J are offsets from the start. A negative R chooses the longer of two arcs.
function xyArc(start, end, params, scale, clockwise) {
  let cx, cy
  const dx = end.x - start.x, dy = end.y - start.y
  if ('i' in params || 'j' in params) {
    cx = start.x + (params.i ?? 0) * scale
    cy = start.y + (params.j ?? 0) * scale
  } else if ('r' in params) {
    const chord = Math.hypot(dx, dy)
    const radius = Math.abs(params.r * scale)
    if (chord <= EPS || chord > 2 * radius + EPS) return null
    const side = (clockwise ? -1 : 1) * (params.r < 0 ? -1 : 1)
    const offset = side * Math.sqrt(Math.max(0, radius ** 2 - chord ** 2 / 4)) / chord
    cx = (start.x + end.x) / 2 - dy * offset
    cy = (start.y + end.y) / 2 + dx * offset
  } else return null
  const radius = Math.hypot(start.x - cx, start.y - cy)
  if (radius <= EPS) return null
  const angle = Math.atan2(start.y - cy, start.x - cx)
  const sweep = signedSweep(angle, Math.atan2(end.y - cy, end.x - cx), clockwise)
  // 0.05 mm maximum nominal chord error; at least one segment per 15 degrees.
  const angleStep = Math.min(Math.PI / 12, 2 * Math.acos(Math.max(-1, 1 - 0.05 / radius)))
  return { cx, cy, radius, angle, sweep, count: Math.ceil(Math.abs(sweep) / angleStep) }
}

export function parseGcode(text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('Expected G-code text')
  const estimate = /^[ \t]*;[ \t]*estimated printing time \(normal mode\)[ \t]*=[ \t]*([^\r\n]+)/im.exec(text)
  let estimatedDuration = 0
  for (const [, value, unit] of estimate?.[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g) ?? []) {
    estimatedDuration += Number(value) * { d: 86400, h: 3600, m: 60, s: 1 }[unit]
  }
  // Orca may put the filament list in the header or the trailing profile.
  const diameterList = /^[ \t]*;[ \t]*filament_diameter[ \t]*[:=][ \t]*([^\r\n]*)/im.exec(text)
  const diameters = diameterList?.[1].split(/[,;]/).map(Number) ?? []
  const home = { ...ORIGIN, ...options.homePosition }
  let position = { ...home }
  const offset = { ...ORIGIN }
  let tool = 0, e = 0, feed = 3000, speedFactor = 1, scale = 1
  let relative = false, relativeE = false, plane = 17
  let width = null, height = null, duration = 0, spatialMoveCount = 0, extrusionMoveCount = 0
  const retracted = new Map()
  const partCooling = []
  const hotendCooling = []
  const targets = [0, 0], aboveThreshold = [false, false]
  const moves = []
  const taggedLayers = LAYER_TAG.test(text)
  let layer = -1, layerZ = null, pendingLayer = false
  let feature = 'unknown'
  const featureCounts = {}
  // Signed travel at each move boundary. Logical E resets do not turn a drive.
  const filamentTravel = [0, 0]
  let flowFactor = 1
  let bounds = null
  let lineNumber = 0
  let sourceEndByte = 0
  const utf8 = new TextEncoder()

  function selectTool(nextTool) {
    if (nextTool === tool || nextTool >= 255) return
    tool = nextTool
    // Klipper re-zeros the logical E axis when switching active extruders.
    e = 0
  }

  function updateHotendFan() {
    // Both physical hotend fans share one Klipper heater_fan output.
    const running = targets.some((target, i) => target > 0 || aboveThreshold[i])
    setFanOutput(hotendCooling, duration, running ? 1 : 0)
  }

  function setHotendTarget(index, target, waits = false) {
    if ((index !== 0 && index !== 1) || !Number.isFinite(target) || target < 0) return
    targets[index] = target
    // A print-temperature target implies likely retained heat. Klipper's
    // M109 waits for a nonzero target; M109 S0 only disables the heater.
    if (target > HOTEND_FAN_THRESHOLD) aboveThreshold[index] = true
    else if (waits && target > 0) aboveThreshold[index] = false
    updateHotendFan()
  }

  function append(end, seconds, extruding, beadWidth = width, deltaE = 0) {
    if (!(seconds > 0)) return
    if (moves.length >= MAX_MOVES || !Number.isFinite(duration + seconds) || duration + seconds === duration) {
      throw new Error(`G-code exceeds the preview limit at line ${lineNumber.toLocaleString()}`)
    }
    const start = position
    if (extruding) {
      // Only deposition advances a layer; travel Z-hops do not. Untagged
      // planar files use deposition height, and ramps use a nominal layer span.
      const zChanged = layerZ !== null && Math.abs(start.z - layerZ) > 0.0001
      const planar = Math.abs(end.z - start.z) < 0.0001
      const inferredLayer = !taggedLayers && zChanged &&
        (planar || start.z < layerZ || start.z - layerZ >= (height || 0.3) - 0.0001)
      if (layer < 0 || pendingLayer || inferredLayer) {
        layer++
        layerZ = start.z
        pendingLayer = false
      }
    }
    const endTime = duration + seconds
    const last = filamentTravel.length - 2
    filamentTravel.push(filamentTravel[last] + (tool === 0 ? deltaE * flowFactor : 0),
      filamentTravel[last + 1] + (tool === 1 ? deltaE * flowFactor : 0))
    moves.push({ start, end, startTime: duration, endTime, extruding, tool, feature, layer, width: beadWidth, height, lineNumber, sourceEndByte })
    if (start.x !== end.x || start.y !== end.y || start.z !== end.z) {
      spatialMoveCount++
      if (extruding) {
        extrusionMoveCount++
        featureCounts[feature] = (featureCounts[feature] ?? 0) + 1
      }
    }
    if (!bounds) bounds = { min: { ...start }, max: { ...start } }
    for (const axis of AXES) {
      bounds.min[axis] = Math.min(bounds.min[axis], start[axis], end[axis])
      bounds.max[axis] = Math.max(bounds.max[axis], start[axis], end[axis])
    }
    duration = endTime
    position = end
  }

  function segment(end, deltaE, distance) {
    const speed = feed * speedFactor / 60
    const debt = retracted.get(tool) ?? 0
    retracted.set(tool, Math.max(0, debt - deltaE))
    if (distance <= EPS) {
      append(end, Math.abs(deltaE) / speed, false, width, deltaE)
      return
    }
    const seconds = distance / speed
    let beadWidth = width
    const diameter = diameters[tool] ?? (diameters.length === 1 ? diameters[0] : null)
    if (beadWidth === null && height > 0 && Number.isFinite(diameter) && diameter > 0 && deltaE > debt + EPS) {
      // Match the cross section of a flattened bead: a rectangle with two round ends.
      const area = Math.PI * (diameter / 2) ** 2 * deltaE / distance
      const inferred = area / height + height * (1 - Math.PI / 4)
      if (Number.isFinite(inferred)) beadWidth = inferred
    }
    // Some slicers combine un-retraction and a printing move. Material begins
    // only after the retracted filament has been recovered.
    if (debt > EPS && deltaE > debt + EPS) {
      const fraction = debt / deltaE
      append(interpolate(position, end, fraction), seconds * fraction, false, width, deltaE * fraction)
      append(end, seconds * (1 - fraction), true, beadWidth, deltaE * (1 - fraction))
    } else {
      append(end, seconds, deltaE > debt + EPS, beadWidth, deltaE)
    }
  }

  let cursor = 0
  while (cursor < text.length) {
    const newline = text.indexOf('\n', cursor)
    const rawLine = text.slice(cursor, newline === -1 ? text.length : newline)
    // Klipper's virtual SD cursor counts raw UTF-8 bytes, including CR/LF.
    // Ordinary ASCII G-code can use the string length without allocating bytes.
    sourceEndByte += /[^\x00-\x7f]/.test(rawLine) ? utf8.encode(rawLine).length : rawLine.length
    if (newline !== -1) sourceEndByte++
    const line = rawLine.trim()
    cursor = newline === -1 ? text.length : newline + 1
    lineNumber++
    if (line.startsWith(';')) {
      if (LAYER_TAG.test(line)) pendingLayer = true
      const featureTag = /^;\s*(?:TYPE|FEATURE)\s*:\s*(.*)$/i.exec(line)
      if (featureTag) feature = classifyPrintFeature(featureTag[1])
      const tag = /^;\s*(WIDTH|LINE_WIDTH|HEIGHT|LAYER_HEIGHT)\s*:\s*([\d.]+)/i.exec(line)
      if (tag && Number(tag[2]) > 0 && Number.isFinite(Number(tag[2]))) {
        if (tag[1].toUpperCase().endsWith('WIDTH')) width = Number(tag[2])
        else height = Number(tag[2])
      }
      continue
    }
    const code = line.split(/[;*]/, 1)[0].replace(/\([^)]*\)/g, '').trim().replace(/^N\d+\s*/i, '')
    const activate = /^ACTIVATE_EXTRUDER\s+EXTRUDER=extruder(\d*)\s*$/i.exec(code)
    if (activate) {
      selectTool(Number(activate[1]))
      continue
    }
    const head = /^([GMT])\s*(\d+)(?![.\d])/i.exec(code)
    if (!head) {
      // Recognize only literal Klipper commands. Custom firmware macros are
      // never expanded or executed by the preview.
      const command = code.split(/\s/, 1)[0].toUpperCase()
      if (command === 'TURN_OFF_HEATERS') {
        targets.fill(0)
        updateHotendFan()
      } else if (command === 'SET_HEATER_TEMPERATURE' || command === 'TEMPERATURE_WAIT') {
        const args = Object.fromEntries([...code.toLowerCase().matchAll(/\s+(\w+)=([^\s]+)/g)]
          .map(([, name, value]) => [name, value.replace(/^(['"])(.*)\1$/, '$2')]))
        const heater = command === 'TEMPERATURE_WAIT' ? args.sensor : args.heater
        if (heater !== 'extruder' && heater !== 'extruder1') continue
        const index = heater === 'extruder' ? 0 : 1
        if (command === 'SET_HEATER_TEMPERATURE') setHotendTarget(index, Number(args.target ?? 0))
        else {
          const low = args.minimum === undefined ? -Infinity : Number(args.minimum)
          const high = args.maximum === undefined ? Infinity : Number(args.maximum)
          if (!(low < high)) continue
          if (high <= HOTEND_FAN_THRESHOLD) aboveThreshold[index] = false
          else if (low > HOTEND_FAN_THRESHOLD) aboveThreshold[index] = true
          updateHotendFan()
        }
      }
      continue
    }
    const command = head[1].toUpperCase() + Number(head[2])
    const words = code.slice(head[0].length)
    const params = {}
    for (const match of words.matchAll(/([A-Z])\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))/gi)) {
      const value = Number(match[2])
      if (!Number.isFinite(value)) throw new Error(`Invalid number on G-code line ${lineNumber}`)
      params[match[1].toLowerCase()] = value
    }
    switch (command) {
      case 'M104': case 'M109':
        // An unresolved slicer expression does not establish a numeric
        // temperature or identify the tool receiving it.
        if (!/[ST]\s*[\[{]/i.test(words)) setHotendTarget(params.t ?? tool, params.s ?? 0, command === 'M109')
        continue
      case 'M106': case 'M107': {
        // The GB4 part-cooling pair shares Klipper's primary fan output.
        if (params.p !== undefined && params.p !== 0) continue
        const speed = command === 'M107' ? 0 : Math.max(0, Math.min(1, (params.s ?? 255) / 255))
        setFanOutput(partCooling, duration, speed)
        continue
      }
      case 'G90': relative = false; continue
      case 'G91': relative = true; continue
      case 'M82': relativeE = false; continue
      case 'M83': relativeE = true; continue
      case 'G20': scale = 25.4; continue
      case 'G21': scale = 1; continue
      case 'G17': case 'G18': case 'G19': plane = Number(head[2]); continue
      case 'M220': if (params.s > 0) speedFactor = params.s / 100; continue
      case 'M221': if (params.s > 0) flowFactor = params.s / 100; continue
      case 'G4':
        append(position, (params.p ?? 0) / 1000 + (params.s ?? 0), false)
        continue
      case 'G28': {
        // A home command establishes a reference. Its probing sequence and
        // physical travel cannot be reconstructed from the print file.
        const axes = words.match(/[xyz]/gi)?.map(axis => axis.toLowerCase()) ?? AXES
        position = { ...position }
        for (const axis of axes) {
          position[axis] = home[axis]
          offset[axis] = 0
        }
        continue
      }
      case 'G92': {
        const resetAll = Object.keys(params).length === 0
        for (const axis of AXES) {
          if (resetAll || axis in params) offset[axis] = position[axis] - (params[axis] ?? 0) * scale
        }
        if (resetAll || 'e' in params) e = (params.e ?? 0) * scale
        continue
      }
      case 'G0': case 'G1': case 'G2': case 'G3': break
      default:
        if (head[1].toUpperCase() === 'T') selectTool(Number(head[2]))
        continue
    }

    if (params.f > 0) feed = params.f * scale
    const start = position
    const end = { ...start }
    for (const axis of AXES) {
      if (axis in params) end[axis] = params[axis] * scale + (relative ? start[axis] : offset[axis])
    }
    // Klipper's G91 makes E relative too. M83 independently forces relative E.
    const nextE = 'e' in params ? params.e * scale + (relative || relativeE ? e : 0) : e
    const deltaE = nextE - e
    e = nextE

    if (command === 'G0' || command === 'G1') {
      segment(end, deltaE, Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z))
      continue
    }
    if (plane !== 17) throw new Error(`Only XY-plane print arcs are supported (line ${lineNumber})`)
    const arc = xyArc(start, end, params, scale, command === 'G2')
    if (!arc) throw new Error(`Invalid XY arc on G-code line ${lineNumber}`)
    if (arc.count > MAX_MOVES - moves.length) throw new Error(`Arc exceeds the preview limit on line ${lineNumber}`)
    const length = Math.hypot(arc.radius * arc.sweep, end.z - start.z)
    for (let i = 1; i <= arc.count; i++) {
      const fraction = i / arc.count
      const angle = arc.angle + arc.sweep * fraction
      const point = i === arc.count ? end : {
        x: arc.cx + arc.radius * Math.cos(angle),
        y: arc.cy + arc.radius * Math.sin(angle),
        z: start.z + (end.z - start.z) * fraction,
      }
      segment(point, deltaE / arc.count, length / arc.count)
    }
  }
  return { moves, duration, estimatedDuration: estimatedDuration || null, layerCount: layer + 1,
    bounds, spatialMoveCount, extrusionMoveCount, sourceByteLength: sourceEndByte,
    filamentTravel: Float64Array.from(filamentTravel), partCooling, hotendCooling, featureCounts }
}

// Integral of commanded fan duty over the file's timeline. This keeps the
// illustrated rotor phase deterministic when a user pauses or seeks backward.
function sampleFan(events, duration, seconds) {
  const time = Math.max(0, Math.min(duration ?? 0, Number(seconds) || 0))
  let low = 0, high = events?.length ?? 0
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (events[mid].time <= time) low = mid + 1
    else high = mid
  }
  const event = events?.[low - 1]
  return event ? { speed: event.speed, dutySeconds: event.dutySeconds + event.speed * (time - event.time) }
    : { speed: 0, dutySeconds: 0 }
}

export function samplePartCooling(program, seconds) {
  return sampleFan(program?.partCooling, program?.duration, seconds)
}

export function sampleHotendCooling(program, seconds) {
  return sampleFan(program?.hotendCooling, program?.duration, seconds)
}

export function samplePlayback(program, seconds) {
  if (!program?.moves.length) return null
  const time = Math.max(0, Math.min(program.duration, Number(seconds) || 0))
  const { moves } = program
  let low = 0, high = moves.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (readPrintMove(moves, mid).endTime <= time) low = mid + 1
    else high = mid
  }
  const move = readPrintMove(moves, low)
  const progress = (time - move.startTime) / (move.endTime - move.startTime)
  return { position: interpolate(move.start, move.end, progress), moveIndex: low, progress, tool: move.tool }
}
