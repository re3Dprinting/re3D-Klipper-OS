export const printFeatures = [
  { id: 'wall', label: 'Walls', color: '#c2641f',
    aliases: ['Wall', 'Walls', 'Outer wall', 'External wall', 'External perimeter', 'Outer perimeter', 'WALL-OUTER',
      'Inner wall', 'Inner perimeter', 'Internal perimeter', 'Perimeter', 'WALL-INNER', 'Overhang perimeter', 'Overhang wall'] },
  { id: 'infill', label: 'Infill', color: '#236b9d',
    aliases: ['Sparse infill', 'Internal infill', 'Infill', 'FILL', 'Internal solid infill', 'Solid infill', 'Gap infill', 'Gap fill'] },
  { id: 'shell', label: 'Shells', color: '#697783',
    aliases: ['Shell', 'Shells', 'Top surface', 'Bottom surface', 'Top solid infill', 'Bottom solid infill', 'SKIN',
      'Top skin', 'Bottom skin', 'Ironing', 'Bridge', 'Bridge infill', 'Internal bridge', 'Internal bridge infill'] },
  { id: 'adhesion', label: 'Skirt/brim/raft', color: '#b04432',
    aliases: ['Skirt', 'Brim', 'Skirt/Brim', 'Raft', 'Raft base', 'Raft interface'] },
  { id: 'support', label: 'Support', color: '#6e8126',
    aliases: ['Support', 'Support material', 'Support transition', 'Support interface', 'Support material interface', 'Support roof', 'Support floor'] },
  { id: 'unknown', label: 'Unclassified', color: '#626b78', aliases: [] },
]

const normalize = label => label.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
const aliases = new Map(printFeatures.flatMap(feature => feature.aliases.map(alias => [normalize(alias), feature.id])))

export function classifyPrintFeature(label) {
  return aliases.get(normalize(label)) ?? 'unknown'
}
