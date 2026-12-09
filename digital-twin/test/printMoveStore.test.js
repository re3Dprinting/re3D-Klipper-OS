import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGcode, samplePlayback } from '../src/lib/gcodePlayback.js'
import { indexPrintMoves, packPrintProgram, printProgramTransfers, readPrintMove } from '../src/lib/printMoveStore.js'
import { sampleLivePrint } from '../src/lib/livePrintProgress.js'
import { liveJobMetrics } from '../src/lib/livePrintJob.js'
import { cadPrintProgramError, createPrintToolpath } from '../src/lib/twinToolpath.js'

test('transferred compact moves preserve exact playback, live matching, layers and bead geometry', () => {
  const program = parseGcode('G21\nG90\nM83\nG0 Z0.2 F1234\n;TYPE:Outer wall\n' +
    'G1 X10.1234567890123 E1\nG4 P17\nG28 X\n;HEIGHT:0.2\n;WIDTH:0.45\n' +
    'T1\nG1 X20 Y7 E1\n;LAYER_CHANGE\nG0 Z0.4\n;TYPE:Sparse infill\nG1 X30 E1\n')
  const expectedTravel = program.filamentTravel.slice()
  const packed = packPrintProgram(program)
  const buffers = printProgramTransfers(packed)
  const restored = structuredClone(packed, { transfer: buffers })
  assert.ok(buffers.every(buffer => buffer.byteLength === 0), 'all bulk data transfers without cloning')
  assert.deepEqual(restored.filamentTravel, expectedTravel)
  assert.deepEqual(restored.toolpathIndex, indexPrintMoves(program.moves))
  for (let i = 0; i < program.moves.length; i++) {
    assert.deepEqual(readPrintMove(restored.moves, i), program.moves[i])
    const move = program.moves[i], time = (move.startTime + move.endTime) / 2
    const expected = samplePlayback(program, time), actual = samplePlayback(restored, time)
    assert.deepEqual(actual, expected)
    const observation = { state: 'printing', filePosition: move.sourceEndByte,
      position: expected.position, tool: move.tool }
    const live = sampleLivePrint(program, observation)
    assert.deepEqual(sampleLivePrint(restored, observation), live)
    assert.deepEqual(liveJobMetrics({ state: 'printing' }, restored, live),
      liveJobMetrics({ state: 'printing' }, program, live))
  }
  assert.equal(cadPrintProgramError(restored, 2, 1), '')
  assert.match(cadPrintProgramError(restored, 1, 1), /unsupported tool/)
  const expectedPath = createPrintToolpath(program), actualPath = createPrintToolpath(restored)
  try {
    assert.deepEqual(actualPath.bounds, expectedPath.bounds)
    for (const fraction of [0.8, 1, 0.1]) {
      const sample = samplePlayback(restored, program.duration * fraction)
      expectedPath.reveal(sample)
      actualPath.reveal(sample)
      for (let i = 0; i < actualPath.group.children.length; i++) {
        const actual = actualPath.group.children[i], expected = expectedPath.group.children[i]
        assert.equal(actual.count, expected.count)
        assert.equal(actual.visible, expected.visible)
        assert.deepEqual(actual.instanceMatrix.array, expected.instanceMatrix.array)
        assert.deepEqual(actual.instanceColor?.array, expected.instanceColor?.array)
      }
    }
  } finally {
    expectedPath.dispose()
    actualPath.dispose()
  }
})

test('compact move blocks retain random access and lazy large-print rendering across block boundaries', () => {
  const program = parseGcode('M83\nG0 Z0.2 F600\n' + 'G91\nG1 X0.01 E0.001\n'.repeat(65538))
  const packed = packPrintProgram(program)
  assert.equal(packed.moves.blocks.length, 2)
  const bytes = packed.moves.blocks.reduce((sum, block) => sum + block.values.byteLength + block.fields.byteLength, 0)
  assert.equal(bytes, program.moves.length * 96, 'fixed compact storage, without millions of move objects')
  for (const i of [0, 1, 65535, 65536, 65537, program.moves.length - 1]) {
    assert.deepEqual(readPrintMove(packed.moves, i), program.moves[i])
    assert.deepEqual(samplePlayback(packed, program.moves[i].startTime), samplePlayback(program, program.moves[i].startTime))
  }
  assert.equal(readPrintMove(packed.moves, -1), undefined)
  assert.equal(readPrintMove(packed.moves, packed.moves.length), undefined)
  const path = createPrintToolpath(packed)
  try {
    assert.equal(path.group.children.length, 1, 'no eager bead geometry for future moves')
    assert.equal(packed.toolpathIndex.moveIndices.length, program.extrusionMoveCount)
  } finally {
    path.dispose()
  }
})
