// What the shell and the build settings promise: no phone backup has the lists, the
// WebView shows only the app's own page and only ordinary links open.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
const shell = read('app/index.tsx')

test('Android: every kind of data is left out of cloud backup and of a phone-to-phone move', () => {
  const { DATA_EXTRACTION_RULES, BACKUP_RULES } = require('../plugins/with-android-backup-exclusion')
  const part = (name) => DATA_EXTRACTION_RULES.split(`<${name}>`)[1].split(`</${name}>`)[0]
  for (const rules of [part('cloud-backup'), part('device-transfer'), BACKUP_RULES]) {
    for (const d of ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']) {
      assert.ok(rules.includes(`<exclude domain="${d}" path="." />`), d)
    }
    assert.doesNotMatch(rules, /<include/)
  }
  const plugins = JSON.parse(read('app.json')).expo.plugins
  assert.ok(plugins.includes('./plugins/with-android-backup-exclusion'))
  // Its own rules would replace these.
  assert.deepEqual(plugins.find((p) => p[0] === 'expo-secure-store'), ['expo-secure-store', { configureAndroidBackup: false }])
})

test('iPhone: the data folder is left out of the backup before the backend opens it', () => {
  const start = shell.slice(shell.indexOf('async function startWorklet'))
  assert.ok(start.indexOf("excludeFromBackup(dataDir + '/pearlist')") < start.indexOf("callRawWithTimeout('init'"))
  assert.equal(shell.split(' excludePageFromBackup()').length - 1, 2, 'at the start and when the page has loaded')
})

test('copied data is only set aside after the person asked for it', () => {
  assert.equal(shell.split('startOver: true').length - 1, 1)
  const at = shell.indexOf("case 'shell:startOver'")
  assert.match(shell.slice(at, shell.indexOf('case ', at + 10)), /_workletErrorCode !== 'DEVICE_FILE'\) return replyError[\s\S]*startOver: true/)
})

test('both scripts carry the nonce and the page loads nothing from the internet', () => {
  const html = shell.slice(shell.indexOf('function buildHtml'), shell.indexOf('async function loadUiHtml'))
  assert.equal(html.split('<script').length, html.split('<script nonce="${nonce}">').length)
  const csp = /const csp = `([^`]*)`/.exec(html)[1]
  assert.match(csp, /^default-src 'none'; script-src 'nonce-\$\{nonce\}';/)
  assert.doesNotMatch(csp, /https?:|\*|unsafe-eval/)
})

test('only web, mail and Lightning links open', () => {
  const at = shell.indexOf("case 'shell:openUrl'")
  const re = /if \(!(\/.+\/i)\.test/.exec(shell.slice(at, at + 200))[1]
  const ok = new RegExp(re.slice(1, -2), 'i')
  for (const u of ['https://a.com', 'HTTP://a.com', 'mailto:a@b.c', 'lightning:lnurl1x']) assert.ok(ok.test(u), u)
  for (const u of ['pear://pearlist/join?x', 'intent://x', 'file:///x', 'javascript:1', 'tel:1', ' https://a.com', 'undefined']) assert.ok(!ok.test(u), u)
})

test('the page shown for copied data is not the "could not start" one', () => {
  const app = read('src/ui/App.jsx')
  assert.match(app, /e\?\.code === 'DEVICE_FILE'\) \{ setPhase\('copied-data'\); return \}/)
  assert.match(app, /await call\('shell:startOver', \{\}\)/)
})
