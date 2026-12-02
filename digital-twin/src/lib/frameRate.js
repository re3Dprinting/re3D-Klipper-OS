// Observe completed scene draws. The idle timeout only clears the label and
// never requests a frame from the renderer.
export function createFrameRateMeter(onRate) {
  let start = null, lastDraw = null, intervals = 0
  let shown = null, expiry = null

  function reset() {
    clearTimeout(expiry)
    expiry = start = lastDraw = null
    intervals = 0
    if (shown !== null) { shown = null; onRate(null) }
  }

  function drawn(time) {
    if (!Number.isFinite(time) || time === lastDraw) return
    if (lastDraw !== null && (time < lastDraw || time - lastDraw > 2000)) reset()
    lastDraw = time
    if (start === null) { start = time; return }
    intervals++
    const elapsed = time - start
    if (elapsed < 1000) return
    const rate = Math.round(1000 * intervals / elapsed)
    if (rate !== shown) { shown = rate; onRate(rate) }
    intervals = 0
    start = time
    clearTimeout(expiry)
    expiry = setTimeout(reset, 2000)
  }
  return { drawn, reset }
}
