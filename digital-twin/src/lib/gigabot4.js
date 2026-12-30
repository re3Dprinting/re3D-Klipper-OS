import * as THREE from 'three'

const material = (color, options = {}) => new THREE.MeshStandardMaterial({
  color, metalness: 0.3, roughness: 0.65, ...options,
})

export function cableLinkPose(distance, fixedX, movingX, straightLength, radius) {
  // The two straight runs trade length as the carriage moves; the bend keeps its radius.
  const bendX = (fixedX + movingX + straightLength) / 2
  const bendStart = bendX - fixedX
  if (distance <= bendStart) return { x: fixedX + distance, y: 0, angle: 0 }

  const bendDistance = distance - bendStart
  if (bendDistance >= Math.PI * radius) {
    return { x: bendX - (bendDistance - Math.PI * radius), y: 2 * radius, angle: Math.PI }
  }
  const angle = bendDistance / radius
  return { x: bendX + radius * Math.sin(angle), y: radius * (1 - Math.cos(angle)), angle }
}

export function createGigabot4(volume) {
  const { x: width, y: depth, z: travel } = volume
  const halfWidth = width / 2 + 88
  const halfDepth = depth / 2 + 65
  const base = 125
  const nozzleHeight = base + travel + 100
  const railHeight = nozzleHeight + 48
  const lowerHeight = railHeight - base
  const extrusion = 30
  const model = new THREE.Group()
  const enclosure = new THREE.Group()
  const gantry = new THREE.Group()
  const carriage = new THREE.Group()
  const bed = new THREE.Group()
  model.add(enclosure, gantry, bed)
  gantry.add(carriage)

  const unitBox = new THREE.BoxGeometry(1, 1, 1)
  const aluminum = material('#b5bdc4', { metalness: 0.6 })
  const slot = material('#424951')
  const black = material('#22252a')
  const rail = material('#737d86', { metalness: 0.55 })
  const plate = material('#52606a')
  const glass = material('#a6c1d1', {
    transparent: true, opacity: 0.10, depthWrite: false, side: THREE.DoubleSide,
  })
  const brass = material('#c39459')
  const white = material('#edf0ed', { metalness: 0 })

  function box(parent, mat, w, h, d, x, y, z) {
    const mesh = new THREE.Mesh(unitBox, mat)
    mesh.scale.set(w, h, d)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  function cylinder(parent, mat, radius, length, x, y, z, direction = 'y') {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 12), mat)
    mesh.position.set(x, y, z)
    if (direction === 'x') mesh.rotation.z = Math.PI / 2
    if (direction === 'z') mesh.rotation.x = Math.PI / 2
    parent.add(mesh)
    return mesh
  }

  for (const x of [-halfWidth, halfWidth]) {
    for (const z of [-halfDepth, halfDepth]) {
      box(model, aluminum, extrusion, lowerHeight, extrusion, x, base + lowerHeight / 2, z)
      box(model, slot, 4, lowerHeight, 1, x, base + lowerHeight / 2, z + Math.sign(z) * 15.5)
      box(model, aluminum, 44, 13, 50, x, base - 25, z)
      box(model, rail, 23, 48, 23, x, 80, z)
      cylinder(model, black, 43, 25, x, 43, z, 'x')
      cylinder(model, rail, 20, 27, x, 43, z, 'x')
    }
    for (const y of [base, railHeight]) {
      box(model, aluminum, extrusion, extrusion, 2 * halfDepth, x, y, 0)
    }
    box(model, rail, 13, 12, 2 * halfDepth - 35, x - Math.sign(x) * 29, railHeight + 9, 0)
    cylinder(model, aluminum, 6, travel + 64, x - Math.sign(x) * 69, nozzleHeight - travel / 2 - 22, -28)
    box(model, black, 38, 42, 42, x - Math.sign(x) * 69, nozzleHeight - travel - 80, -28)
    box(enclosure, glass, 1, lowerHeight, 2 * halfDepth, x + Math.sign(x) * 16, base + lowerHeight / 2, 0)
  }
  for (const z of [-halfDepth, halfDepth]) {
    for (const y of [base, railHeight]) {
      box(model, aluminum, 2 * halfWidth, extrusion, extrusion, 0, y, z)
      box(model, slot, 2 * halfWidth - 35, 4, 1, 0, y, z + Math.sign(z) * 15.5)
    }
    box(enclosure, glass, 2 * halfWidth, lowerHeight, 1, 0, base + lowerHeight / 2, z + Math.sign(z) * 16)
  }

  for (const y of [base + (railHeight - base) * 0.36, base + (railHeight - base) * 0.69]) {
    box(model, rail, 2 * halfWidth - 24, 13, 14, 0, y, halfDepth + 4)
  }
  box(model, black, 205, 119, 26, -halfWidth - 56, railHeight - 133, halfDepth + 34)
  box(model, material('#193343'), 181, 94, 2, -halfWidth - 56, railHeight - 133, halfDepth + 48)

  const sign = document.createElement('canvas')
  sign.width = 512
  sign.height = 96
  const ink = sign.getContext('2d')
  ink.fillStyle = '#171a1f'
  ink.fillRect(0, 0, sign.width, sign.height)
  ink.fillStyle = '#f0f3f5'
  ink.font = 'bold 61px monospace'
  ink.textAlign = 'center'
  ink.textBaseline = 'middle'
  ink.fillText('GIGABOT 4', sign.width / 2, sign.height / 2)
  const signTexture = new THREE.CanvasTexture(sign)
  signTexture.colorSpace = THREE.SRGBColorSpace
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(200, 30), new THREE.MeshBasicMaterial({ map: signTexture }))
  badge.position.set(0, railHeight, halfDepth + 17)
  model.add(badge)

  box(gantry, aluminum, 2 * halfWidth - 53, 29, 34, 0, railHeight, -31)
  box(gantry, rail, 2 * halfWidth - 69, 9, 10, 0, railHeight, -12)
  for (const x of [-halfWidth + 31, halfWidth - 31]) {
    box(gantry, black, 35, 30, 78, x, railHeight, 0)
  }

  // Keep the left nozzle at the existing mock position reference.
  const headCenter = 27
  const tubeTop = nozzleHeight + 154
  box(carriage, black, 112, 52, 8, headCenter, nozzleHeight + 57, -9)
  const heatsinkFin = new THREE.CylinderGeometry(11, 11, 1.4, 16)
  const nozzleGeometry = new THREE.ConeGeometry(5, 8, 8)
  for (const side of [-1, 1]) {
    const x = headCenter + side * 27
    box(carriage, black, 36, 36, 26, x, nozzleHeight + 69, -25)
    box(carriage, aluminum, 49, 48, 21, x, nozzleHeight + 67, 5)
    box(carriage, aluminum, 51, 9, 24, x, nozzleHeight + 92, 5)
    box(carriage, aluminum, 51, 12, 25, x, nozzleHeight + 42, 5)
    box(carriage, aluminum, 25, 9, 9, x + side * 22, nozzleHeight + 74, 20)
    cylinder(carriage, black, 9, 4, x + side * 9, nozzleHeight + 73, 23, 'z')
    cylinder(carriage, rail, 5, 2, x + side * 9, nozzleHeight + 73, 26, 'z')
    cylinder(carriage, rail, 9, 6, x - side * 8, nozzleHeight + 73, 21, 'z')
    cylinder(carriage, rail, 6, 8, x, nozzleHeight + 100, 4)
    cylinder(carriage, white, 3, 50, x, tubeTop - 25, 4)
    box(carriage, aluminum, 19, 8, 16, x, nozzleHeight + 12, 0)
    cylinder(carriage, rail, 3, 4, x, nozzleHeight + 18, 0)
    cylinder(carriage, aluminum, 5, 17, x, nozzleHeight + 27.5, 0)
    for (let i = 0; i < 6; i++) {
      const fin = new THREE.Mesh(heatsinkFin, aluminum)
      fin.position.set(x, nozzleHeight + 20 + i * 3, 0)
      carriage.add(fin)
    }
    const nozzle = new THREE.Mesh(nozzleGeometry, brass)
    nozzle.rotation.z = Math.PI
    nozzle.position.set(x, nozzleHeight + 4, 0)
    carriage.add(nozzle)
  }

  const chainRadius = 38
  const chainY = railHeight + 10
  const chainZ = -56
  const fixedX = -halfWidth + 31
  const maxBendX = halfWidth - chainRadius - 16
  const straightLength = 2 * maxBendX - fixedX - (width / 2 + headCenter)
  const chainLength = straightLength + Math.PI * chainRadius
  const linkCount = Math.ceil(chainLength / 13)
  const pitch = chainLength / linkCount
  const links = new THREE.InstancedMesh(unitBox, black, linkCount)
  links.frustumCulled = false
  gantry.add(links)
  box(carriage, black, 16, 10, 34, headCenter, chainY + 2 * chainRadius, chainZ + 13)
  box(carriage, black, 16, 61, 13, headCenter, chainY + 2 * chainRadius - 30, -10)
  const link = new THREE.Object3D()
  link.scale.set(pitch - 1.1, 9, 16)
  let lastChainX
  function updateCableCarrier(carriageX) {
    const movingX = THREE.MathUtils.clamp(carriageX, -width / 2, width / 2) + headCenter
    if (movingX === lastChainX) return
    lastChainX = movingX
    for (let i = 0; i < linkCount; i++) {
      const { x, y, angle } = cableLinkPose((i + 0.5) * pitch, fixedX, movingX, straightLength, chainRadius)
      link.position.set(x, chainY + y, chainZ)
      link.rotation.z = angle
      link.updateMatrix()
      links.setMatrixAt(i, link.matrix)
    }
    links.instanceMatrix.needsUpdate = true
  }
  links.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  updateCableCarrier(0)

  box(bed, plate, width + 22, 8, depth + 22, 0, -4, 0)
  box(bed, black, width + 16, 30, 28, 0, -28, 0)
  for (const x of [-halfWidth + 46, halfWidth - 46]) {
    box(bed, aluminum, 33, 39, depth + 12, x, -29, 0)
  }
  for (const z of [-depth / 2 + 8, depth / 2 - 8]) {
    box(bed, rail, width + 40, 22, 25, 0, -21, z)
  }

  return { model, enclosure, gantry, carriage, bed, nozzleHeight, updateCableCarrier, visualTop: tubeTop,
    outerWidth: 2 * halfWidth + 200, outerDepth: 2 * halfDepth + 50 }
}

export function mapGigabot4Position(position, volume, nozzleHeight) {
  // X moves the carriage, +Y moves the bridge away from the front, +Z lowers the bed.
  return {
    x: position.x - volume.x / 2,
    z: volume.y / 2 - position.y,
    bedY: nozzleHeight - position.z,
  }
}
