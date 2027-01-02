// One PearList "phone" in its own node process: the engine with the method table,
// driven over stdin and stdout as JSON lines, like the BareKit IPC. A process of its
// own because device-link is one instance per worklet (src/deviceLink.js).
//
// env: LIST_DIR (storage folder), LIST_BOOTSTRAP (JSON list of { host, port })

const b4a = require('b4a')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp } = require('../../src/listWire')
const { authorizeRevoke, admitWriter } = require('../../src/revocation')
const methods = require('../../src/listMethods')
const seeders = require('../../src/seeders')
const { getDeviceLink, currentDeviceLink, SPACE_RECORD_KEY } = require('../../src/deviceLink')

let seedingStarted = false
function personalInfo (dl) {
  if (!dl || !dl.personalBase) return null
  return {
    personalBaseKey: b4a.toString(dl.personalBase.key, 'hex'),
    isEncrypted: !!dl.isEncrypted,
    localKey: b4a.toString(dl.personalBase.local.key, 'hex'),
    localLength: dl.personalBase.local.length,
    writerKeys: [...dl.personalBase.activeWriters].map((w) => b4a.toString(w.core.key, 'hex')),
  }
}

const testMethods = {
  'test:seedingStart': async (_args, ctx) => {
    seeders.getSeeding(ctx.engine).start()
    seedingStarted = true
    return { ok: true }
  },
  'test:dlStart': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    return personalInfo(dl)
  },
  'test:personalInfo': async () => personalInfo(currentDeviceLink()),
  'test:putSpace': async ({ groupId }, ctx) => {
    const dl = await getDeviceLink(ctx)
    const row = (await ctx.localDb.get('groups:joined:' + groupId))?.value
    if (!row) throw new Error('no joined row for ' + groupId)
    const ok = await dl.putRecord('space', SPACE_RECORD_KEY(groupId), {
      groupId: row.groupId,
      groupKey: row.groupKey,
      encryptionKey: row.encryptionKey,
      bootstrap: row.bootstrap,
      name: row.name || '',
    })
    return { ok, groupKey: row.groupKey, encryptionKey: row.encryptionKey, name: row.name || '' }
  },
  'test:rotatePersonalBase': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    const res = await dl.rotatePersonalBase()
    return { ...res, personalBaseKey: dl.personalBase ? b4a.toString(dl.personalBase.key, 'hex') : null }
  },
}

const engine = createGroupEngine({
  appId: 'pearlist',
  corestore: new Corestore(process.env.LIST_DIR),
  createSwarm: ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: JSON.parse(process.env.LIST_BOOTSTRAP) }),
  applyOps: applyListOp, methods: { ...methods, ...testMethods }, authorizeRevoke, admitWriter,
})
engine.start({ read: process.stdin, write: (buf) => process.stdout.write(buf) })

async function shutdown () {
  if (seedingStarted) try { await seeders.getSeeding(engine).close() } catch {}
  try { await engine.close() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.stdin.on('end', shutdown)
