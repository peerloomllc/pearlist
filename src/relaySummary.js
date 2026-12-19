// One plain line under the "Connect Anywhere" row: whether another device is
// connected right now, and whether the relay has been needed. It said "every
// connection has been direct" with no connection at all until 2026-12-19, which
// hid a field report of phones that did not sync. The relay counters reset when
// the app restarts, and some only climb on the phone that ACCEPTED a relayed
// connection, so read both phones. See relay:stats.
export function relaySummary (s, on) {
  if (!on) return 'Off. Your phones sync only when they can connect directly.'
  const { successes = 0, attempts = 0 } = s.relaying || {}
  const dials = s.relayDials || 0
  const conns = s.connections || 0
  const now = conns > 0
    ? `Connected to ${conns} other device${conns > 1 ? 's' : ''} now.`
    : 'Not connected to another device right now.'
  let used = ''
  if (successes > 0) used = ` The relay carried ${successes} connection${successes > 1 ? 's' : ''} since PearList started.`
  else if (dials > 0) used = ` Asked the relay ${dials} time${dials > 1 ? 's' : ''} since PearList started.`
  else if (attempts > 0) used = ` The relay was tried ${attempts} time${attempts > 1 ? 's' : ''} since PearList started, but never connected.`
  // The code stays in the text on purpose: a user copying this line into an email
  // tells us exactly which attempt failed.
  const fail = conns > 0 ? s.lastDirectFailure : (s.lastFailedDial || s.lastDirectFailure)
  const why = fail ? ` Last ${fail.relayed ? 'relay' : 'direct'} try failed (${fail.code}).` : ''
  return 'On. ' + now + used + why
}
