// Spawn and drive a test/fixtures/listPeer.js process. Returns plain values
// only: method results as JSON, never engine objects.

const { spawn } = require('node:child_process')
const path = require('node:path')

function startPeer (name, env) {
  const child = spawn(process.execPath, ['--max-old-space-size=1024', path.join(__dirname, 'listPeer.js')], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map()
  let id = 1
  let buf = ''
  let errTail = ''
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString()
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
      let m
      try { m = JSON.parse(line) } catch { continue }
      if (m.id != null && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m) }
    }
  })
  // Keep only the last 4 KB of stderr, for a failure message.
  child.stderr.on('data', (c) => { errTail = (errTail + c.toString()).slice(-4096) })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  child.on('exit', () => { for (const p of pending.values()) p({ error: name + ' exited: ' + errTail }); pending.clear() })
  const call = (method, args = {}, ms = 60000) => new Promise((resolve, reject) => {
    const i = id++
    const timer = setTimeout(() => { pending.delete(i); reject(new Error(name + ' ' + method + ' timed out')) }, ms)
    pending.set(i, (m) => { clearTimeout(timer); return m.error ? reject(new Error(m.error)) : resolve(m.result) })
    child.stdin.write(JSON.stringify({ id: i, method, args }) + '\n')
  })
  const stop = async () => {
    if (child.exitCode !== null) return
    child.kill('SIGTERM')
    const t = setTimeout(() => child.kill('SIGKILL'), 10000)
    await exited
    clearTimeout(t)
  }
  return { name, call, stop, stderr: () => errTail }
}

async function waitFor (label, fn, ms = 60000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < ms) {
    try { if (await fn()) return Date.now() - start } catch (e) { last = e }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('timed out waiting for: ' + label + (last ? ' (last error: ' + last.message + ')' : ''))
}

module.exports = { startPeer, waitFor }
