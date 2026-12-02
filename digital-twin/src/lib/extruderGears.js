import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three'

// The shipped GB4 export batches solids by finish. Each range in the carriage
// aluminum mesh contains one hobbed drive roller and its two radial set screws.
// Coordinates are in the GLB's local meters. The filament contacts opposite
// sides of the two rollers, so positive feed rotates them in opposite directions.
const drives = [
  { indexStart: 76038, vertexStart: 24911, z: -0.465309725, feedSign: -1 },
  { indexStart: 93978, vertexStart: 31199, z: -0.423907725, feedSign: 1 },
]
const indexCount = 7272, vertexCount = 2656
const centerX = -0.13809842, centerY = 0.429321155

function matchesDrive(geometry, { indexStart, vertexStart, z }) {
  const position = geometry.attributes.position
  for (let i = vertexStart; i < vertexStart + vertexCount; i++) {
    if (Math.abs(position.getX(i) - centerX) > 0.00763 ||
        Math.hypot(position.getY(i) - centerY, position.getZ(i) - z) > 0.0075) return false
  }
  for (let i = indexStart; i < indexStart + indexCount; i++) {
    const vertex = geometry.index.getX(i)
    if (vertex < vertexStart || vertex >= vertexStart + vertexCount) return false
  }
  return true
}

function driveMesh(source, material, drive, tool) {
  const { indexStart, vertexStart, z } = drive
  const geometry = new BufferGeometry()
  for (const [name, attr] of Object.entries(source.attributes)) {
    const start = vertexStart * attr.itemSize
    const values = attr.array.slice(start, start + vertexCount * attr.itemSize)
    geometry.setAttribute(name, new BufferAttribute(values, attr.itemSize, attr.normalized))
  }
  const indices = new Uint16Array(indexCount)
  for (let i = 0; i < indexCount; i++) indices[i] = source.index.getX(indexStart + i) - vertexStart
  geometry.setIndex(new BufferAttribute(indices, 1))
  const pivot = new Vector3(centerX, centerY, z)
  geometry.translate(-pivot.x, -pivot.y, -pivot.z)
  const mesh = new Mesh(geometry, material)
  mesh.name = `T${tool} drive gear`
  mesh.position.copy(pivot)
  return mesh
}

export function createExtruderGears(carriage) {
  const housing = carriage?.children.find(node => (node.userData.name ?? node.name) === 'Satin aluminum')
  const source = housing?.geometry
  // A custom/re-exported model may have a different topology. Leave every
  // triangle in place unless the source layout and both physical shafts match.
  if (source?.index?.count !== 196152 || source.attributes.position?.count !== 66357 ||
      Object.values(source.attributes).some(attr => attr.isInterleavedBufferAttribute) ||
      !drives.every(drive => matchesDrive(source, drive))) {
    return { setAngles() {}, dispose() {} }
  }
  const gears = drives.map((drive, tool) => driveMesh(source, housing.material, drive, tool))
  const stationary = new BufferGeometry()
  for (const [name, attr] of Object.entries(source.attributes)) stationary.setAttribute(name, attr)
  const indices = source.index.array
  const rest = new indices.constructor(indices.length - drives.length * indexCount)
  let read = 0, written = 0
  for (const drive of drives) {
    rest.set(indices.subarray(read, drive.indexStart), written)
    written += drive.indexStart - read
    read = drive.indexStart + indexCount
  }
  rest.set(indices.subarray(read), written)
  stationary.setIndex(new BufferAttribute(rest, 1))
  housing.geometry = stationary
  housing.add(...gears)
  return {
    setAngles(leftRadians, rightRadians) {
      if (Number.isFinite(leftRadians)) gears[0].rotation.x = drives[0].feedSign * leftRadians
      if (Number.isFinite(rightRadians)) gears[1].rotation.x = drives[1].feedSign * rightRadians
    },
    dispose() {
      housing.remove(...gears)
      housing.geometry = source
      stationary.dispose()
      for (const gear of gears) gear.geometry.dispose()
    },
  }
}
