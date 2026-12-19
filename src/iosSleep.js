// Letting an iPhone put PearList to sleep. When the app leaves the screen,
// bare-kit asks iOS for background time (about 30 s) and gives it back once this
// worklet has nothing left to do. The swarm's connections and our timers never go
// quiet, so it was never given back and iOS KILLED the app (0x2182BAD2, seen 2026-12-19): every
// return was a cold start. So the connections are closed a little after leaving,
// late enough to send a last edit, the worklet idles (which also holds the timers),
// and the connections open again on return.
//
// iPhone only. Android keeps syncing in the background, and doing this there made
// it slower (PR #271).
const CLOSE_AFTER_MS = 10000

function sleepWithApp (bare, getSwarm, { closeAfterMs = CLOSE_AFTER_MS, log = () => {} } = {}) {
  let timer = null
  let away = false
  // Chained, so a quick return lets the close finish before opening again.
  let last = Promise.resolve()
  const step = (name) => {
    last = last.then(async () => {
      const swarm = getSwarm()
      if (!swarm) return
      try { await swarm[name](); log('swarm:' + name) } catch (e) { log('swarm:' + name + ':failed', { err: e && e.message }) }
    })
  }
  bare.on('suspend', () => {
    away = true
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      step('suspend')
      last = last.then(() => { if (away) { log('idle'); bare.idle() } })
    }, closeAfterMs)
  })
  bare.on('resume', () => {
    away = false
    if (timer) { clearTimeout(timer); timer = null } else step('resume')
  })
}

module.exports = { sleepWithApp }
