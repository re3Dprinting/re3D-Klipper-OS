import { Box3, BufferAttribute, BufferGeometry, Group, Mesh, Vector3 } from 'three'

// Complete [10708] assemblies: machined cup and ACME nut, not the leadscrew.
// Vertex ranges remain stable when the front crossbar's indices are extracted.
const layouts = {
  regular: { meshes: [[331468, 863586], [331468, 829524]], cups: [
    { start: 224764, end: 226314, bounds: [-106.44689, -94.26907, -836.4884, -74.69689, -80.06094, -808.7262] },
    { start: 237506, end: 239056, bounds: [-106.35071, -94.26907, -22.3786, -74.60071, -80.06094, 5.3836] },
  ] },
  xlt: { meshes: [[255084, 668400], [254700, 667344]], cups: [
    { start: 212746, end: 214264, bounds: [255.81071, 377.78128, -984.37736, 287.56071, 391.98941, -956.61516] },
    { start: 19094, end: 20612, bounds: [255.90689, 377.78128, -170.26756, 287.65689, 391.98941, -142.50536] },
  ] },
}

export function createBedNutcups(model) {
  const frame = model?.children.find(node => node.name === 'Frame')
  const bed = model?.children.find(node => node.name === 'Bed')
  const housing = frame?.children.find(node => (node.userData.name ?? node.name) === 'Satin aluminum')
  const source = housing?.geometry
  const layout = layouts[model?.userData.model === 'GB4 XLT' ? 'xlt' : 'regular']
  const untouched = () => ({ group: null, dispose() {} })
  if (!bed || !housing?.material?.isMaterial ||
      !layout.meshes.some(([vertices, indices]) =>
        source?.attributes.position?.count === vertices && source.index?.count === indices) ||
      Object.values(source.attributes).some(attribute => attribute.isInterleavedBufferAttribute)) return untouched()

  const selected = layout.cups.map(() => [])
  const remaining = []
  for (let i = 0; i < source.index.count; i += 3) {
    const triangle = [source.index.getX(i), source.index.getX(i + 1), source.index.getX(i + 2)]
    const cup = layout.cups.findIndex(({ start, end }) => triangle.some(vertex => vertex >= start && vertex < end))
    if (cup < 0) remaining.push(...triangle)
    else {
      const { start, end } = layout.cups[cup]
      if (!triangle.every(vertex => vertex >= start && vertex < end)) return untouched()
      selected[cup].push(...triangle)
    }
  }
  const point = new Vector3()
  for (const [i, cup] of layout.cups.entries()) {
    const bounds = new Box3(
      new Vector3(...cup.bounds.slice(0, 3)).multiplyScalar(0.001),
      new Vector3(...cup.bounds.slice(3)).multiplyScalar(0.001),
    ).expandByScalar(0.000002)
    if (selected[i].length !== 4302 || new Set(selected[i]).size !== cup.end - cup.start) return untouched()
    for (let vertex = cup.start; vertex < cup.end; vertex++) {
      if (!bounds.containsPoint(point.fromBufferAttribute(source.attributes.position, vertex))) return untouched()
    }
  }

  const group = new Group()
  group.name = 'Leadscrew nutcups'
  for (const [i, { start, end }] of layout.cups.entries()) {
    const geometry = new BufferGeometry()
    for (const [name, attribute] of Object.entries(source.attributes)) {
      geometry.setAttribute(name, new BufferAttribute(
        attribute.array.slice(start * attribute.itemSize, end * attribute.itemSize),
        attribute.itemSize, attribute.normalized,
      ))
    }
    geometry.setIndex(selected[i].map(vertex => vertex - start))
    const mesh = new Mesh(geometry, housing.material)
    mesh.name = `${i === 0 ? 'Left' : 'Right'} leadscrew nutcup`
    group.add(mesh)
  }
  const stationary = new BufferGeometry()
  for (const [name, attribute] of Object.entries(source.attributes)) stationary.setAttribute(name, attribute)
  stationary.setIndex(remaining)
  housing.geometry = stationary
  housing.add(group)
  model.updateWorldMatrix(true, true)
  bed.attach(group)
  return {
    group,
    dispose() {
      group.removeFromParent()
      for (const mesh of group.children) mesh.geometry.dispose()
      housing.geometry = source
      stationary.dispose()
    },
  }
}
