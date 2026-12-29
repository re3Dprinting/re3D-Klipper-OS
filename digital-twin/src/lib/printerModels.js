import { GB4_CAD_MM_PER_REV } from './extruderDrive.js'

export const printerModels = {
  configured: { url: '/cad/gigabot-4-regular.glb', label: 'Gigabot 4 Regular', variant: 'regular', process: 'fff' },
  xlt: { url: '/cad/gigabot-4-xlt.glb', label: 'Gigabot 4 XLT', variant: 'xlt', process: 'fff' },
  terabot: { url: '/cad/terabot.glb', label: 'Terabot', variant: 'terabot', process: 'fff' },
  gbx: { url: '/cad/gigabot-x.glb', label: 'Gigabot X (FGF)', variant: 'regular', process: 'fgf' },
  'gbx-xlt': { url: '/cad/gigabot-x-xlt.glb', label: 'Gigabot X XLT (FGF)', variant: 'xlt', process: 'fgf' },
  'terabot-x': { url: '/cad/terabot-x.glb', label: 'Terabot X (FGF)', variant: 'terabot', process: 'fgf' },
}

export function simulationProfile(model) {
  const printer = printerModels[model]
  if (!printer) throw new Error(`Unknown simulation printer: ${model}`)
  const volume = printer.variant === 'terabot' ? { x: 900, y: 900, z: 900 }
    : printer.variant === 'xlt' ? { x: 605, y: 740, z: 900 } : { x: 590, y: 600, z: 600 }
  return {
    machine: { id: 'Offline', name: printer.label, model: printer.variant === 'terabot' ? 'Terabot' : 'GB4',
      variant: printer.variant, volume },
    minimum: { x: 0, y: 0, z: 0 },
    maximum: { ...volume },
    drivePitches: printer.process === 'fff' ? [GB4_CAD_MM_PER_REV, GB4_CAD_MM_PER_REV] : [null, null],
    partFanRatedRpm: null,
    hotendFanRatedRpm: null,
  }
}
