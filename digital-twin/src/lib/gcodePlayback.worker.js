import { parseGcode } from './gcodePlayback.js'
import { packPrintProgram, printProgramTransfers } from './printMoveStore.js'

self.onmessage = async ({ data: file }) => {
  try {
    // Keep a leading UTF-8 BOM in the source count for Klipper's byte cursor.
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await file.arrayBuffer())
    const program = parseGcode(text)
    if (!program.spatialMoveCount || !(program.duration > 0)) {
      throw new Error('This file contains no supported XYZ moves to simulate.')
    }
    const packed = packPrintProgram(program)
    self.postMessage({ program: packed }, printProgramTransfers(packed))
  } catch (error) {
    self.postMessage({ error: error.message || 'Could not read the G-code file.' })
  }
}
