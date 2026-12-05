// Where expo-router goes when the system hands the app a link.
//
// Every route in app/ besides the shell (join, screenshot, +not-found) only
// redirects home. On a WARM link that redirect mounts a second shell screen with
// a fresh WebView, and the page that was running is gone along with whatever it
// was waiting on: a group:join from an invite link, or a seeder:pair, loses its
// reply or error. Fixed first in PearPetal (PR #193). So a warm link does not
// navigate at all. The shell's own listeners hand the link to the running page:
// app/index.tsx for invite links, modules/share-intent for pearlist://share.
//
// A COLD link is left alone: nothing is running yet, and the shell reads the
// launch URL itself (Linking.getInitialURL). The one exception is
// pearlist://share, which the iOS Share Extension opens only to bring the app
// forward. It is not a page, so it starts at / rather than at +not-found.
function routeForSystemLink (path, initial) {
  if (!initial) return null
  if (/^pearlist:\/\/share/.test(path)) return '/'
  return path
}

module.exports = { routeForSystemLink }
