import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGcode, sampleHotendCooling, samplePartCooling, samplePlayback } from '../src/lib/gcodePlayback.js'

test('previews beyond one million moves retain their complete timeline and byte cursor', () => {
  const count = 1_000_001
  const text = 'G4 S1\n'.repeat(count - 1) + 'G1 X10 E1 F600\n'
  const program = parseGcode(text)
  assert.equal(program.moves.length, count)
  assert.equal(program.duration, count)
  assert.equal(program.sourceByteLength, Buffer.byteLength(text))
  assert.equal(program.moves.at(-1).sourceEndByte, program.sourceByteLength)
  assert.equal(program.filamentTravel.length, 2 * (count + 1))
  assert.deepEqual(samplePlayback(program, count).position, { x: 10, y: 0, z: 0 })
})

test('arcs beyond the five-million-move budget are rejected before expansion', () => {
  assert.throws(() => parseGcode('G2 X0 Y0 I1000000000000 J0 F600'),
    /Arc exceeds the preview limit on line 1/)
})

test('retains the slicer normal-mode estimate and counts deposited layers', () => {
  const code = ';LAYER:0\nG1 X10 E1\n;LAYER:1\nG1 X20 E2'
  const program = parseGcode(`${code}\n; estimated printing time (normal mode) = 1d 2h 3m 4s\n; estimated printing time (silent mode) = 3d`)
  assert.equal(program.estimatedDuration, 93784)
  assert.equal(program.layerCount, 2)
  assert.equal(parseGcode(code).estimatedDuration, null)
  assert.equal(parseGcode('; estimated printing time (normal mode) = unknown').estimatedDuration, null)
  assert.equal(parseGcode('G1 X10').layerCount, 0)
})

test('offline part fans track primary fan output and retain their phase across pauses and seeks', () => {
  const program = parseGcode('G4 S1\nM106 S64\nM106 S127.5\nG4 S2\nM106 P2 S255\nM107 P2\nG4 S1\nM107\nG4 S2\nM106\nG4 S1')
  assert.equal(program.partCooling.length, 3)
  assert.deepEqual(samplePartCooling(program, 0), {speed:0, dutySeconds:0})
  assert.deepEqual(samplePartCooling(program, 3), {speed:0.5, dutySeconds:1})
  assert.deepEqual(samplePartCooling(program, 5), {speed:0, dutySeconds:1.5})
  assert.deepEqual(samplePartCooling(program, 20), {speed:1, dutySeconds:2.5})
  assert.deepEqual(samplePartCooling(program, 2), {speed:0.5, dutySeconds:0.5})
  assert.deepEqual(samplePartCooling({}, 0), {speed:0, dutySeconds:0})
})

test('hotend pair responds to either heater independently of the part fan, remembering both tools through cooldown', () => {
  const program = parseGcode([
    'G4 S1', 'M104 T1 S220', 'M106 S255', 'G4 S1', 'M109 S210 T0', 'M107', 'G4 S1',
    'T1', 'M104 S0', 'M109 T0 S0', 'G4 S1', 'TEMPERATURE_WAIT SENSOR=extruder MAXIMUM=44',
    'G4 S1', "N80 TEMPERATURE_WAIT MAXIMUM=50 SENSOR='extruder1' *27", 'G4 S1',
  ].join('\n'))
  assert.deepEqual(program.hotendCooling.map(({time, speed}) => [time, speed]), [[1, 1], [5, 0]])
  assert.deepEqual(sampleHotendCooling(program, 9), { speed: 0, dutySeconds: 4 })
  assert.deepEqual(sampleHotendCooling(program, 3.5), { speed: 1, dutySeconds: 2.5 })
  assert.deepEqual(samplePartCooling(program, 3.5), { speed: 0, dutySeconds: 1 })
  assert.deepEqual(sampleHotendCooling(program, -1), { speed: 0, dutySeconds: 0 })
  assert.deepEqual(sampleHotendCooling({}, 1), { speed: 0, dutySeconds: 0 })
})

test('positive targets run the hotend output even below 50; explicit wait determines retained heat', () => {
  const program = parseGcode([
    'T1', 'M104 S20', 'G4 S1', 'M104 S0', 'G4 S1',
    'SET_HEATER_TEMPERATURE TARGET=220 HEATER=extruder1', 'G4 S1', 'TURN_OFF_HEATERS', 'G4 S1',
    'TEMPERATURE_WAIT SENSOR=extruder1 MINIMUM=25 MAXIMUM=80', 'G4 S1', 'M109 S40', 'M104 S0', 'G4 S1',
    'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=100', 'G4 S1', 'TURN_OFF_HEATERS', 'G4 S1',
    'TEMPERATURE_WAIT SENSOR=extruder MAXIMUM=50', 'G4 S1',
  ].join('\n'))
  assert.deepEqual(program.hotendCooling.map(({time, speed}) => [time, speed]),
    [[0,1], [1,0], [2,1], [5,0], [6,1], [8,0]])
  assert.deepEqual(sampleHotendCooling(program, program.duration), { speed: 0, dutySeconds: 6 })
})

test('unresolved heater templates, other sensors, invalid bounds, and inactive tools do not change fan circuits', () => {
  const program = parseGcode([
    'M104 T2 S225', 'M109 T3 S200', 'M109 S{hotend_temp}', 'M104 T{initial_tool} S195',
    'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=80', 'TEMPERATURE_WAIT SENSOR=heater_bed MINIMUM=75',
    'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=90 MAXIMUM=40', 'G4 S1', 'M104 S20',
    'M104 S{nozzle_temp}', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET={nozzle_temp}', 'G4 S1',
    'TURN_OFF_HEATERS', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=30', 'TURN_OFF_HEATERS', 'G4 S1',
  ].join('\n'))
  assert.deepEqual(program.hotendCooling.map(({time, speed}) => [time, speed]), [[1,1], [2,0]])
  assert.deepEqual(samplePartCooling(program, 2), { speed: 0, dutySeconds: 0 })
})

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`)
}

test('nominal playback interpolates in printer coordinates and seeks safely', () => {
  const program = parseGcode('G1 X30 F600\nG1 Y40 E2 F1200')
  assert.equal(program.duration, 5)
  assert.deepEqual(samplePlayback(program, -2).position, { x: 0, y: 0, z: 0 })
  assert.deepEqual(samplePlayback(program, 3), {
    position: { x: 30, y: 0, z: 0 }, progress: 0, moveIndex: 1, tool: 0,
  })
  assert.deepEqual(samplePlayback(program, 3.5).position, { x: 30, y: 10, z: 0 })
  assert.equal(samplePlayback(program, 100).progress, 1)
  assert.deepEqual(program.bounds, { min: { x: 0, y: 0, z: 0 }, max: { x: 30, y: 40, z: 0 } })
  assert.equal(samplePlayback(parseGcode('; thumbnail begin\nM109 S200'), 0), null)
})

test('G92 changes logical axes while preserving the physical position and deposition', () => {
  const program = parseGcode('G90\nM82\nG1 X100 E20 F600\nG92 X10 E0\nG1 X20 E3\nG91\nG1 X-5 E2\nG90\nG1 X22 E5')
  assert.deepEqual(program.moves.map(m => m.end.x), [100, 110, 105, 112])
  assert.deepEqual(program.moves.map(m => m.extruding), [true, true, true, false])
  assert.equal(program.moves[1].start.x, 100)
})

test('separate travelling, retraction, and mixed recovery leave actual gaps', () => {
  const program = parseGcode('M83\n; LINE_WIDTH: 0.85\n;HEIGHT:0.42\nG1X5E1F600\nG1 E-2\nG0 X10\nG1 X20 E4')
  assert.deepEqual(program.moves.map(m => [m.start.x, m.end.x, m.extruding]), [
    [0, 5, true], [5, 5, false], [5, 10, false], [10, 15, false], [15, 20, true],
  ])
  assert.equal(program.moves[0].width, 0.85)
  assert.equal(program.moves[0].height, 0.42)
  assert.equal(program.moves[4].lineNumber, 7)
  assert.equal(program.spatialMoveCount, 4)
  near(program.duration, 2.2)
})

test('tools switch independently of the coordinates and retain their own retraction debt', () => {
  const program = parseGcode('M82\nG1X4E3\nG1E1\nT1\nG1X8E1\nACTIVATE_EXTRUDER EXTRUDER=extruder\nG1X10E2\nG1X12E3')
  assert.deepEqual(program.moves.map(m => [m.end.x, m.tool, m.extruding]), [
    [4, 0, true], [4, 0, false], [8, 1, true], [10, 0, false], [12, 0, true],
  ])
  assert.equal(samplePlayback(program, program.moves[2].startTime).tool, 1)
})

test('XY arcs follow circular geometry, helical Z, modal extrusion and arc-length timing', () => {
  const program = parseGcode('M83\nG1 X10 F600\nG3 X0 Y10 Z4 I-10 J0 E2')
  const arc = program.moves.slice(1)
  assert.ok(arc.length > 1)
  for (const move of arc) {
    near(Math.hypot(move.end.x, move.end.y), 10)
    assert.equal(move.extruding, true)
  }
  assert.deepEqual(arc.at(-1).end, { x: 0, y: 10, z: 4 })
  near(program.duration, 1 + Math.hypot(5 * Math.PI, 4) / 10)
  const semi = parseGcode('G2 X10 Y0 R5 F600')
  assert.ok(semi.bounds.max.y > 4.9)
  near(semi.duration, Math.PI / 2)
  const long = parseGcode('G3 X10 Y0 R-10 F600')
  near(long.duration, 5 * Math.PI / 3)
  const full = parseGcode('G2 I5 J0 F600')
  near(full.duration, Math.PI)
  assert.deepEqual(full.moves.at(-1).end, { x: 0, y: 0, z: 0 })
})

test('feed-only commands, waits, comments, line numbers, homing, and speed overrides', () => {
  const program = parseGcode([
    'G1 F600', 'N12 G1 X10 Y0 ; G1 X999', 'START_PRINT EXTRUDER=200', 'M220 S50',
    'G4 P500', 'G28 X', 'G1 X5 (discard X999) *123', 'M109 S215',
  ].join('\n'))
  assert.equal(program.duration, 2.5)
  assert.equal(program.moves.length, 3)
  assert.deepEqual(program.moves[1].end, program.moves[1].start)
  assert.equal(program.moves[2].start.x, 0)
  assert.equal(program.moves[2].end.x, 5)
  assert.throws(() => parseGcode('G18\nG2 X10 I5'), /XY-plane.*line 2/)
  assert.throws(() => parseGcode('G3 X80 R1'), /arc.*line 1/)
})
test('bead widths use the active filament diameter when Orca omits an explicit width', () => {
  const { moves } = parseGcode([
    ';HEIGHT:0.3', 'M83', 'G1 X10 E0.25', 'T1', 'G1 X20 E0.25',
    ';WIDTH:0.6', 'G1 X30 E0.25', '; filament_diameter = 1.75,2.85',
  ].join('\n'))
  const roundedEnds = 0.3 * (1 - Math.PI / 4)
  for (const [i, diameter] of [1.75, 2.85].entries()) {
    assert.ok(Math.abs(moves[i].width - (Math.PI * (diameter / 2) ** 2 * 0.025 / 0.3 + roundedEnds)) < 1e-9)
  }
  assert.equal(moves[2].width, 0.6)
  assert.equal(parseGcode('M83\nG1 X10 E1').moves[0].width, null)
})

test('slicer TYPE and FEATURE comments classify deposited paths without guessing untagged moves', () => {
  const tags = [
    ['TYPE:Outer wall', 'wall'], ['TYPE:External perimeter', 'wall'], ['TYPE:WALL-OUTER', 'wall'],
    ['FEATURE: Inner wall', 'wall'], ['TYPE:Perimeter', 'wall'], ['TYPE:WALL-INNER', 'wall'], ['TYPE:Overhang wall', 'wall'],
    ['TYPE:Sparse infill', 'infill'], ['TYPE:Internal infill', 'infill'], ['TYPE:FILL', 'infill'],
    ['TYPE:Internal solid infill', 'infill'], ['TYPE:Gap fill', 'infill'],
    ['FEATURE:Top surface', 'shell'], ['TYPE:Bottom surface', 'shell'], ['TYPE:SKIN', 'shell'],
    ['TYPE:Support material', 'support'], ['feature: SUPPORT_INTERFACE', 'support'],
    ['TYPE:Support roof', 'support'], ['TYPE:Support floor', 'support'],
    ['TYPE:Bridge infill', 'shell'], ['TYPE:Internal bridge', 'shell'],
    ['TYPE:Skirt/Brim', 'adhesion'], ['TYPE:Raft', 'adhesion'], ['TYPE:Custom operation', 'unknown'],
  ]
  const lines = ['M83', 'G1 X1 E0.1 F600']
  tags.forEach(([tag], i) => lines.push(`; ${tag}`, '; WIDTH:0.6', `G1 X${i + 2} E0.1`))
  const program = parseGcode(lines.join('\r\n'))
  assert.deepEqual(program.moves.map(move => move.feature), ['unknown', ...tags.map(([, feature]) => feature)])
  assert.equal(program.featureCounts.unknown, 2)
  assert.equal(program.featureCounts.wall, 7)
  assert.equal(program.featureCounts.infill, 5)
  assert.equal(program.featureCounts.shell, 5)
  assert.equal(program.featureCounts.support, 4)
  assert.equal(program.featureCounts.adhesion, 2)
  assert.equal(Object.values(program.featureCounts).reduce((sum, count) => sum + count, 0), program.extrusionMoveCount)
})

test('feature labels survive arc tessellation and retraction recovery without counting travel as deposited features', () => {
  const program = parseGcode([
    'M83', ';TYPE:Support', 'G1 X5 E1 F600', 'G1 E-2', 'G1 X15 E4',
    ';TYPE:Bridge', 'G3 X25 Y0 I5 J0 E2', ';TYPE:Custom', 'G1 X30 E1',
  ].join('\n'))
  assert.deepEqual(program.moves.slice(0, 4).map(move => [move.feature, move.extruding]),
    [['support', true], ['support', false], ['support', false], ['support', true]])
  const arc = program.moves.slice(4, -1)
  assert.ok(arc.length > 1 && arc.every(move => move.feature === 'shell' && move.extruding))
  assert.equal(program.featureCounts.support, 2)
  assert.equal(program.featureCounts.shell, arc.length)
  assert.equal(program.featureCounts.unknown, 1)
})

test('layer markers advance only when material is deposited, including duplicate marker formats and Z-hops', () => {
  const program = parseGcode([
    'M83', ';LAYER:0', 'G0 Z0.2 F600', 'G1 X10 E1',
    ';LAYER_CHANGE', ';LAYER:1', 'G0 Z0.4', 'G1 X20 E1',
    'G0 Z1.4', 'G0 X25', 'G0 Z0.4', 'T1', 'G1 X30 E1',
    ';CHANGE_LAYER', 'G0 Z0.6', 'G1 X40 E1',
  ].join('\n'))
  assert.deepEqual(program.moves.filter(move => move.extruding).map(move => move.layer), [0, 1, 1, 2])
  assert.equal(program.moves[0].layer, -1, 'pre-print travel has no deposited layer')
  const hop = program.moves.find(move => move.end.z === 1.4)
  assert.equal(hop.layer, 1)
  const transition = program.moves.find(move => !move.extruding && move.end.z === 0.6)
  assert.equal(transition.layer, 1, 'the previous layer stays current until new deposition')
})

test('untagged layers follow extrusion height instead of travel hops or tools', () => {
  const program = parseGcode([
    'M83', 'G0 Z0.2 F600', 'G1 X10 E1',
    'G0 Z1.2', 'G0 X15', 'G0 Z0.2', 'T1', 'G1 X20 E1',
    'G0 Z0.4', 'G1 X30 E1', 'G0 Z0.6', 'G1 X40 E1',
  ].join('\n'))
  assert.deepEqual(program.moves.filter(move => move.extruding).map(move => move.layer), [0, 0, 1, 2])
})
