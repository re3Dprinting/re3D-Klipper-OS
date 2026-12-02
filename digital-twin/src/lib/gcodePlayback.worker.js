import { parseGcode } from './gcodePlayback.js'

self.onmessage = async ({ data: file }) => {
  try {
    const program = parseGcode(await file.text())
    if (!program.spatialMoveCount || !(program.duration > 0)) {
      throw new Error('This file contains no supported XYZ moves to simulate.')
    }
    self.postMessage({ program })
  } catch (error) {
    self.postMessage({ error: error.message || 'Could not read the G-code file.' })
  }
}
