import test from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { printerModels, simulationProfile } from '../src/lib/printerModels.js'

test('every selectable offline printer has bundled CAD and independent playback dimensions', async () => {
  for (const [key, printer] of Object.entries(printerModels)) {
    await access(fileURLToPath(new URL(`../public${printer.url}`, import.meta.url)))
    const profile = simulationProfile(key)
    assert.equal(profile.machine.name, printer.label)
    assert.deepEqual(profile.minimum, { x: 0, y: 0, z: 0 })
    assert.deepEqual(profile.maximum, profile.machine.volume)
    assert.ok(profile.maximum.x > 0 && profile.maximum.y > 0 && profile.maximum.z > 0)
    const other = simulationProfile(key)
    profile.maximum.x = -1
    profile.machine.volume.x = -1
    assert.ok(other.maximum.x > 0 && other.machine.volume.x > 0)
    assert.equal(other.drivePitches.every(Number.isFinite), printer.process === 'fff')
  }
  assert.throws(() => simulationProfile('unknown'), /Unknown simulation printer/)
})
