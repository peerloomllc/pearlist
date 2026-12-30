// One PearList "phone" in its own node process: the engine with the method table,
// driven over stdin and stdout as JSON lines, like the BareKit IPC. A process of its
// own because device-link is one instance per worklet (src/deviceLink.js).
//
// env: LIST_DIR (storage folder), LIST_BOOTSTRAP (JSON list of { host, port })

const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp } = require('../../src/listWire')
const { authorizeRevoke, admitWriter } = require('../../src/revocation')
const methods = require('../../src/listMethods')

const engine = createGroupEngine({
  appId: 'pearlist',
  corestore: new Corestore(process.env.LIST_DIR),
  createSwarm: ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: JSON.parse(process.env.LIST_BOOTSTRAP) }),
  applyOps: applyListOp, methods, authorizeRevoke, admitWriter,
})
engine.start({ read: process.stdin, write: (buf) => process.stdout.write(buf) })

async function shutdown () {
  try { await engine.close() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.stdin.on('end', shutdown)
