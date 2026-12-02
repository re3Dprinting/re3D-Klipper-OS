// Adjust the drawing buffer only during sustained animation. Camera projection,
// pointer coordinates, and the printer model stay in CSS pixels / world units.
export function createRenderResolution(maxPixelRatio) {
  const minPixelRatio = Math.min(maxPixelRatio, 0.75)
  let ratio = maxPixelRatio
  let previous = null
  let elapsed = 0
  let frames = 0
  let fastWindows = 0

  function resetWindow() {
    elapsed = 0
    frames = 0
  }

  function observe(timestamp, continuouslyAnimating) {
    const interval = timestamp - previous
    const consecutive = continuouslyAnimating && previous !== null && interval > 0 && interval < 250
    previous = continuouslyAnimating ? timestamp : null
    if (!consecutive) {
      resetWindow()
      fastWindows = 0
      return null
    }
    elapsed += interval
    frames++
    if (elapsed < 1500) return null

    const average = elapsed / frames
    resetWindow()
    // Leave a normal 60 Hz display at its current resolution. A faster display
    // can spend sustained spare frame time restoring detail after a slowdown.
    fastWindows = average < 1000 / 70 ? fastWindows + 1 : 0
    let next = ratio
    if (average > 1000 / 58) next = Math.max(minPixelRatio, ratio - 0.25)
    else if (fastWindows >= 4) next = Math.min(maxPixelRatio, ratio + 0.25)
    if (next === ratio) return null
    fastWindows = 0
    ratio = next
    return ratio
  }

  return { observe }
}
