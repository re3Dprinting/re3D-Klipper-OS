const VALUES_PER_MOVE = 10
const FIELDS_PER_MOVE = 4
const MOVES_PER_BLOCK = 65536

export function readPrintMove(moves, index) {
  if (Array.isArray(moves)) return moves[index]
  if (!moves || !Number.isInteger(index) || index < 0 || index >= moves.length) return undefined
  const block = moves.blocks[Math.floor(index / MOVES_PER_BLOCK)]
  const local = index % MOVES_PER_BLOCK
  const v = local * VALUES_PER_MOVE, f = local * FIELDS_PER_MOVE
  const values = block.values, fields = block.fields, flags = fields[f + 1]
  return {
    start: { x: values[v], y: values[v + 1], z: values[v + 2] },
    end: { x: values[v + 3], y: values[v + 4], z: values[v + 5] },
    startTime: values[v + 6], endTime: values[v + 7],
    width: Number.isNaN(values[v + 8]) ? null : values[v + 8],
    height: Number.isNaN(values[v + 9]) ? null : values[v + 9],
    layer: fields[f] - 1, extruding: Boolean(flags & 1), tool: (flags >>> 1) & 255,
    feature: moves.features[flags >>> 9], lineNumber: fields[f + 2], sourceEndByte: fields[f + 3],
  }
}

export function indexPrintMoves(moves) {
  const deposited = new Uint32Array(moves.length + 1)
  let total = 0
  for (let i = 0; i < moves.length; i++) {
    if (readPrintMove(moves, i).extruding) total++
    deposited[i + 1] = total
  }
  const chunkSize = total > 32768 ? 4096 : Math.max(total, 1)
  const moveIndices = new Uint32Array(total), chunks = [], layers = new Map()
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < moves.length; i++) {
    const move = readPrintMove(moves, i)
    if (!move.extruding) continue
    const index = deposited[i], layer = move.layer ?? 0
    moveIndices[index] = i
    if (!layers.has(layer)) layers.set(layer, { start: index, end: index })
    layers.get(layer).end = index + 1
    let chunk = chunks.at(-1)
    if (!chunk || chunk.capacity === chunkSize || (total > 32768 && chunk.layer !== layer)) {
      chunk = { offset: index, capacity: 0, layer }
      chunks.push(chunk)
    }
    chunk.capacity++
    const halfHeight = (move.height || 0.3) / 2
    for (const point of [move.start, move.end]) {
      min[0] = Math.min(min[0], point.x)
      min[1] = Math.min(min[1], point.z - halfHeight)
      min[2] = Math.min(min[2], -point.y)
      max[0] = Math.max(max[0], point.x)
      max[1] = Math.max(max[1], point.z - halfHeight)
      max[2] = Math.max(max[2], -point.y)
    }
  }
  if (!chunks.length) chunks.push({ offset: 0, capacity: 0, layer: -1 })
  return { deposited, moveIndices, chunks, layers, min, max }
}

export function packPrintProgram(program) {
  const { moves } = program
  const blocks = [], features = [], tools = new Set()
  const featureIds = new Map()
  for (let offset = 0; offset < moves.length; offset += MOVES_PER_BLOCK) {
    const count = Math.min(MOVES_PER_BLOCK, moves.length - offset)
    const values = new Float64Array(count * VALUES_PER_MOVE)
    const fields = new Uint32Array(count * FIELDS_PER_MOVE)
    for (let i = 0; i < count; i++) {
      const move = moves[offset + i]
      if (!featureIds.has(move.feature)) {
        featureIds.set(move.feature, features.length)
        features.push(move.feature)
      }
      if (!Number.isInteger(move.tool) || move.tool < 0 || move.tool > 254 ||
          !Number.isInteger(move.layer) || move.layer < -1 || move.layer >= 0xffffffff ||
          !Number.isSafeInteger(move.lineNumber) || move.lineNumber < 0 || move.lineNumber > 0xffffffff ||
          !Number.isSafeInteger(move.sourceEndByte) || move.sourceEndByte < 0 || move.sourceEndByte > 0xffffffff ||
          features.length > 0x800000) throw new Error('Parsed move exceeds the compact print format.')
      tools.add(move.tool)
      values.set([move.start.x, move.start.y, move.start.z, move.end.x, move.end.y, move.end.z,
        move.startTime, move.endTime, move.width ?? NaN, move.height ?? NaN], i * VALUES_PER_MOVE)
      fields.set([move.layer + 1, (featureIds.get(move.feature) << 9) | (move.tool << 1) | Number(move.extruding),
        move.lineNumber, move.sourceEndByte], i * FIELDS_PER_MOVE)
    }
    blocks.push({ values, fields })
  }
  return { ...program, moves: { length: moves.length, blocks, features }, tools: [...tools],
    toolpathIndex: indexPrintMoves(moves) }
}

export function printProgramTransfers(program) {
  return [program.filamentTravel.buffer, program.toolpathIndex.deposited.buffer,
    program.toolpathIndex.moveIndices.buffer,
    ...program.moves.blocks.flatMap(block => [block.values.buffer, block.fields.buffer])]
}
