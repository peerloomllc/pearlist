const { test } = require('node:test')
const assert = require('node:assert')

test('relaySummary: says whether anything is connected, and why not', async () => {
  const { relaySummary } = await import('../src/relaySummary.js')
  assert.equal(relaySummary({ connections: 0 }, true), 'On. Not connected to another device right now.')
  assert.equal(relaySummary({ connections: 1 }, true), 'On. Connected to 1 other device now.')
  assert.equal(relaySummary({ connections: 0, lastFailedDial: { code: 'PEER_NOT_FOUND', relayed: false } }, true),
    'On. Not connected to another device right now. Last direct try failed (PEER_NOT_FOUND).')
  assert.equal(relaySummary({ connections: 0, relayDials: 2, lastFailedDial: { code: 'X', relayed: true } }, true),
    'On. Not connected to another device right now. Asked the relay 2 times since PearList started. Last relay try failed (X).')
  // Connected: an offline phone elsewhere is no news, a failed direct path is.
  assert.equal(relaySummary({ connections: 2, relaying: { successes: 1 }, lastDirectFailure: { code: 'Y' }, lastFailedDial: { code: 'PEER_NOT_FOUND' } }, true),
    'On. Connected to 2 other devices now. The relay carried 1 connection since PearList started. Last direct try failed (Y).')
  assert.equal(relaySummary({}, false), 'Off. Your phones sync only when they can connect directly.')
})
