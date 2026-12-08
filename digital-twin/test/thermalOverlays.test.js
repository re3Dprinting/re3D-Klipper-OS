import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { cadHeaterBandAnchors, cadHotendAnchors, fanReadings, heaterBandReadings, hoveredThermalPart, layoutThermalCallouts, thermalReadings } from '../src/lib/thermalOverlays.js'

test('FGF band temperatures map bottom to top without confusing heater zones with active tools', () => {
  const heaters = { extruder: { actual: 241.25 }, extruder1: { actual: 220.5 }, extruder2: { actual: 0 },
    nozzle: { actual: 999 }, nozzle_right: { actual: 998 }, bed: { actual: 65 } }
  const readings = heaterBandReadings(heaters, true)
  assert.deepEqual(readings.map(({ id, actual }) => [id, actual]),
    [['extruder', 241.25], ['extruder1', 220.5], ['extruder2', 0]])
  assert.deepEqual(readings.map(({ display }) => display), ['241.3\u00b0C', '220.5\u00b0C', '0.0\u00b0C'])
  const legacy = heaterBandReadings({ nozzle: { actual: 210 }, nozzle_right: { actual: 200 }, bed: { actual: 65 } }, true)
  assert.deepEqual(legacy.map(({ actual }) => actual), [210, 200, null])
  assert.equal(legacy[2].status, 'Unavailable')
})

test('FGF band labels clear disconnected readings and never replace missing channels with zero', () => {
  const heaters = { extruder: { actual: 240 }, extruder1: { actual: 230 }, extruder2: { actual: 220 } }
  assert.ok(heaterBandReadings(heaters, false).every(item =>
    item.actual === null && item.status === 'Offline' && item.display === '\u2014\u00b0C'))
  for (const actual of [undefined, null, NaN, Infinity, '240', true]) {
    const reading = heaterBandReadings({ extruder2: { actual } }, true)[2]
    assert.equal(reading.actual, null)
    assert.equal(reading.status, 'Unavailable')
  }
  const explicitMissing = heaterBandReadings({ extruder: { actual: null }, nozzle: { actual: 240 } }, true)
  assert.equal(explicitMissing[0].actual, null, 'an unavailable named channel overrides a legacy alias')
})

test('FGF band registration rejects missing or merged bands instead of inventing label locations', () => {
  const carriage = new Group()
  assert.deepEqual(cadHeaterBandAnchors(carriage), [])
  carriage.userData.process = 'fgf'
  assert.throws(() => cadHeaterBandAnchors(carriage), /one heater-cuff mesh/)
  const head = new Group()
  head.name = 'GBXToolhead'
  carriage.add(head)
  const cuffs = new Mesh(new BoxGeometry(0.04, 0.04, 0.04))
  cuffs.userData.name = 'Heater cuffs'
  head.add(cuffs)
  assert.throws(() => cadHeaterBandAnchors(carriage), /three separate, finite heater bands/)
})

test('the shared front fans can use either hotend even with an empty gateway fan alias', () => {
  const channels = {
    hotend_cooling: { speed: null, rpm: null, rated_rpm: 13000, source: 'heater_fan heatbreak_fan' },
    part_cooling: { speed: 0 },
  }
  const heaters = { nozzle: { actual: 265.11, target: 265 }, nozzle_right: { actual: 71.55, target: 0 } }
  const [front, parts] = fanReadings(channels, true, heaters)
  assert.equal(front.estimatedRpm, 13000)
  assert.match(front.detail, /hotend control/)
  assert.equal(parts.running, false)
  heaters.nozzle = { actual: 24, target: 0 }
  assert.equal(fanReadings(channels, true, heaters)[0].speed, 1)
  heaters.nozzle_right.actual = 50
  channels.part_cooling.speed = 0.4
  assert.deepEqual(fanReadings(channels, true, heaters).map(f => f.speed), [0, 0.4])
  heaters.nozzle_right.target = 210
  assert.equal(fanReadings(channels, true, heaters)[0].speed, 1)
  assert.equal(fanReadings(channels, false, heaters)[0].speed, null)
  assert.equal(fanReadings(channels, true, { nozzle: heaters.nozzle })[0].speed, null)
  channels.hotend_cooling.rpm = 0
  const stalled = fanReadings(channels, true, heaters)[0]
  assert.equal(stalled.speed, 1)
  assert.equal(stalled.running, false)
})

test('thermal callouts identify the selected tool without inferring it from temperature', () => {
  const heaters = { nozzle: { actual: 220, target: 220 }, nozzle_right: { actual: 28, target: 0 }, bed: { actual: 60, target: 65 } }
  const readings = thermalReadings(heaters, 'extruder1', true)
  assert.equal(readings[0].active, false)
  assert.equal(readings[1].active, true)
  assert.equal(readings[1].actual, 28)
  assert.deepEqual(readings.map(({ id }) => id), ['left', 'right'])
  assert.equal(thermalReadings(heaters, null, true)[0].status, 'Tool unknown')
  assert.ok(thermalReadings(heaters, 'extruder1', false).every((item) => item.actual === null && !item.active && item.status === 'Offline'))
  assert.equal(thermalReadings({}, 'extruder', true)[1].status, 'Unavailable')
})

test('CAD hotend anchors use separate nozzle tips and follow carriage transforms', () => {
  const carriage = new Group()
  for (const z of [-0.027, 0.027]) {
    const tip = new Mesh(new BoxGeometry(0.005, 0.008, 0.005))
    tip.position.set(0, 0.004, z)
    carriage.add(tip)
  }
  carriage.position.set(0.2, 0.7, 0.1)
  carriage.updateMatrixWorld(true)
  const anchors = cadHotendAnchors(carriage)
  assert.equal(anchors.length, 2)
  assert.ok(Math.abs(anchors[0].z + 0.027) < 1e-6)
  assert.ok(Math.abs(anchors[1].z - 0.027) < 1e-6)
  const old = carriage.localToWorld(anchors[0].clone())
  carriage.position.z += 0.1
  assert.ok(Math.abs(carriage.localToWorld(anchors[0].clone()).z - old.z - 0.1) < 1e-6)
})

test('projected callouts avoid overlap, stay in the viewport, and hide off-screen anchors', () => {
  const camera = new PerspectiveCamera(38, 1, 1, 100)
  camera.position.z = 10
  camera.updateMatrixWorld(true)
  const anchors = ['left', 'right'].map((id) => ({ id, point: new Vector3(0, 0, 0) }))
  for (const width of [374, 1000]) {
    const cards = layoutThermalCallouts(anchors, camera, width, 422)
    assert.equal(cards.length, 2)
    for (const [i, card] of cards.entries()) {
      assert.ok(card.x >= 0 && card.x + card.width <= width)
      assert.ok(card.y >= 88 && card.y + 130 <= 422)
      for (const other of cards.slice(i + 1)) {
        assert.ok(card.x + card.width <= other.x || other.x + other.width <= card.x
          || card.y + 130 <= other.y || other.y + 130 <= card.y)
      }
    }
  }
  assert.deepEqual(layoutThermalCallouts([{ id: 'left', point: new Vector3(0, 0, 20) }], camera, 500, 422), [])
  const first = layoutThermalCallouts(anchors, camera, 500, 422)[0]
  camera.position.x = 1
  camera.updateMatrixWorld(true)
  assert.notEqual(layoutThermalCallouts(anchors, camera, 500, 422)[0].anchorX, first.anchorX)
})

test('FGF anchors require one explicit nozzle and remain carriage-local', () => {
  const carriage = new Group()
  carriage.userData = { process: 'fgf', nozzleTips: [[-0.175, 0.137, -0.445]] }
  carriage.position.set(0.58, 0.42, -0.15)
  carriage.updateMatrixWorld(true)
  const [tip] = cadHotendAnchors(carriage)
  assert.deepEqual(tip.toArray(), carriage.userData.nozzleTips[0])
  assert.ok(carriage.localToWorld(tip.clone()).distanceTo(new Vector3(0.405, 0.557, -0.595)) < 1e-10)
  for (const tips of [undefined, [], [[0, 0, 0], [1, 1, 1]], [[0, NaN, 0]], [[0, 0]]]) {
    carriage.userData.nozzleTips = tips
    assert.throws(() => cadHotendAnchors(carriage), /one explicit, finite nozzle tip/)
  }
})

test('fan animation follows valid output, stops at zero, and never treats missing data as off', () => {
  const on = fanReadings({ part_cooling: { speed: 0.65 }, hotend_cooling: { speed: 0 } }, true)
  assert.equal(on[0].running, false)
  assert.equal(on[0].output, 'Off')
  assert.equal(on[1].running, true)
  assert.equal(on[1].output, '65%')
  const fast = fanReadings({ part_cooling: { speed: 1 } }, true)[1]
  assert.ok(parseFloat(fast.period) < parseFloat(on[1].period))
  for (const speed of [undefined, null, NaN, -0.1, 1.1, true]) {
    const fan = fanReadings({ part_cooling: { speed } }, true)[1]
    assert.equal(fan.running, false)
    assert.equal(fan.output, 'Unknown')
  }
  assert.ok(fanReadings({ part_cooling: { speed: 1 } }, false).every((fan) => !fan.running && fan.output === 'Unknown'))
})

test('fan icons stay readable at high RPM without scaling the reported telemetry', () => {
  const channel = values => fanReadings({ part_cooling: values }, true)[1]
  const readings = [120, 6500, 13000].map(rpm => channel({ rpm }))
  const rates = readings.map(fan => 1 / parseFloat(fan.period))
  assert.ok(rates[0] < rates[1] && rates[1] < rates[2])
  assert.equal(rates[2], 1.5)
  assert.deepEqual(readings.map(fan => fan.rpm), [120, 6500, 13000])
  assert.equal(channel({ rpm: 26000 }).period, readings[2].period)
  assert.equal(channel({ speed: 0.5, rated_rpm: 13000 }).period, readings[1].period)
  assert.equal(channel({ speed: 0.5 }).period, readings[1].period)
})

test('hover identifies individual hotends, but not the bed, frame or empty space', () => {
  const model = new Group(), carriage = new Group()
  model.add(carriage)
  for (const x of [-27, 27]) {
    const hotend = new Mesh(new BoxGeometry(20, 60, 20))
    hotend.position.set(x, 30, 0)
    carriage.add(hotend)
  }
  const bed = new Mesh(new BoxGeometry(200, 8, 200))
  bed.position.y = -100
  model.add(bed)
  const frame = new Mesh(new BoxGeometry(10, 200, 10))
  frame.position.set(80, 0, 0)
  model.add(frame)
  model.updateMatrixWorld(true)
  const anchors = [
    { id: 'left', object: carriage, local: new Vector3(-27, 0, 0) },
    { id: 'right', object: carriage, local: new Vector3(27, 0, 0) },
  ]
  const pick = (x, y) => hoveredThermalPart(
    new Raycaster(new Vector3(x, y, 300), new Vector3(0, 0, -1)), model, anchors)
  assert.equal(pick(-27, 30), 'left')
  assert.equal(pick(27, 30), 'right')
  assert.equal(pick(0, -100), null)
  assert.equal(pick(80, 30), null)
  assert.equal(pick(150, 150), null)
  frame.position.set(-27, 30, 30)
  model.updateMatrixWorld(true)
  assert.equal(pick(-27, 30), null)
})
