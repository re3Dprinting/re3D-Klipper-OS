import { readPrintMove } from './printMoveStore.js'

// virtual_sdcard.file_position marks dispatched commands. The motion queue may
// still be executing earlier ones. Match fresh XYZ inside a bounded portion of
// that queue; never reveal a move beyond the printer's reported byte cursor.
const MAX_LOOKBACK_MOVES = 512
const LOOKBACK_SECONDS = 8
const MATCH_DISTANCE_MM = 1

function lastDispatchedMove(moves, filePosition) {
  let low = 0, high = moves.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (readPrintMove(moves, mid).sourceEndByte <= filePosition) low = mid + 1
    else high = mid
  }
  return low - 1
}

function sampleMove(moves, moveIndex, progress, filePosition, source) {
  const {start, end, startTime, endTime, tool} = readPrintMove(moves, moveIndex)
  const position = {
    x: start.x + (end.x - start.x) * progress,
    y: start.y + (end.y - start.y) * progress,
    z: start.z + (end.z - start.z) * progress,
  }
  return { moveIndex, progress, position, tool, time: startTime + (endTime - startTime) * progress, filePosition, source }
}

function matchQueuedMove(moves, last, position, tool, previous) {
  const first = Math.max(0, last - MAX_LOOKBACK_MOVES + 1, previous?.moveIndex ?? 0)
  // A long last command may have only just begun; its duration is not queue lag.
  const earliestTime = readPrintMove(moves, last).startTime - LOOKBACK_SECONDS
  let best = null, bestDistance = Infinity
  for (let i = last; i >= first; i--) {
    const move = readPrintMove(moves, i)
    if (move.endTime < earliestTime) break
    if (Number.isInteger(tool) && move.tool !== tool) continue
    const dx = move.end.x - move.start.x, dy = move.end.y - move.start.y, dz = move.end.z - move.start.z
    const lengthSquared = dx * dx + dy * dy + dz * dz
    if (!lengthSquared) continue
    const x = position.x - move.start.x, y = position.y - move.start.y, z = position.z - move.start.z
    const minProgress = i === previous?.moveIndex ? previous.progress : 0
    const progress = Math.max(minProgress, Math.min(1, (x * dx + y * dy + z * dz) / lengthSquared))
    const distance = (x - progress * dx) ** 2 + (y - progress * dy) ** 2 + (z - progress * dz) ** 2
    // On a crossing, prefer continuity with the previous observation. On
    // first attachment the byte cursor is our only clue, so prefer the latest.
    if (distance <= MATCH_DISTANCE_MM ** 2 && (distance < bestDistance || (previous && distance === bestDistance))) {
      best = { moveIndex: i, progress }
      bestDistance = distance
    }
  }
  return best
}

// Keep previous only for the same job and program. "position" samples match
// the reported nozzle; "file" samples estimate dispatched progress alone.
export function sampleLivePrint(program, { filePosition, state, position, tool }, previous = null) {
  const moves = program?.moves
  if (!moves?.length) return null
  if (state === 'complete') return sampleMove(moves, moves.length - 1, 1, program.sourceByteLength, 'file')
  if (state !== 'printing' && state !== 'paused') return previous
  if (!Number.isSafeInteger(filePosition) || filePosition < 0) return previous
  if (previous && filePosition < previous.filePosition) previous = null // SD seek or restart
  if (state === 'paused' && previous) return previous

  const last = lastDispatchedMove(moves, filePosition)
  if (last < 0) return sampleMove(moves, 0, 0, filePosition, 'file')
  const confirmed = previous?.source === 'position' ? previous : null
  if (position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)) {
    // A dispatch estimate is not a lower bound on executed motion.
    const match = matchQueuedMove(moves, last, position, tool, confirmed)
    if (match) return sampleMove(moves, match.moveIndex, match.progress, filePosition, 'position')
    return confirmed
  }
  if (confirmed) return confirmed
  // A macro may park the head off the file path while the source cursor stays put.
  if (previous?.filePosition === filePosition) return previous
  return sampleMove(moves, last, 1, filePosition, 'file')
}
