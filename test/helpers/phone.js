// One phone in a process of its own, with a clock that can be wrong.
// test/clocks.test.js starts it.
//   PHONE_DIR    where it stores
//   PHONE_NET    the test network
//   PHONE_SHIFT  how far its clock is off, in ms
//   PHONE_SRC    the src folder to run, for another version of the app

const RealDate = Date
let shift = Number(process.env.PHONE_SHIFT) || 0
const now = () => RealDate.now() + shift
globalThis.Date = new Proxy(RealDate, {
  construct: (T, args) => (args.length ? new T(...args) : new T(now())),
  apply: () => new RealDate(now()).toString(),
  get: (T, k) => (k === 'now' ? now : T[k]),
})

const path = require('node:path')
const EventEmitter = require('node:events')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const load = (name) => require(path.join(process.env.PHONE_SRC || path.join(__dirname, '../../src'), name))

const read = new EventEmitter()
const engine = createGroupEngine({
  appId: 'pearlist',
  corestore: new Corestore(process.env.PHONE_DIR),
  createSwarm: ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: JSON.parse(process.env.PHONE_NET) }),
  applyOps: load('listWire').applyListOp,
  methods: load('listMethods'),
  ...load('revocation'),
})
engine.start({
  read,
  write: (buf) => {
    const m = JSON.parse(String(buf))
    if (m.id != null) process.send({ id: m.id, result: m.result, error: m.error })
  },
})

process.on('message', async (m) => {
  if (m.method === 'clock') { shift = m.args.shift; return process.send({ id: m.id }) }
  if (m.method === 'writable') return process.send({ id: m.id, result: !!engine.bases.get(m.args.groupId)?.writable })
  read.emit('data', Buffer.from(JSON.stringify(m) + '\n'))
})
process.on('disconnect', () => process.exit(0))
