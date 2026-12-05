// A link opened while the app runs must not make expo-router navigate: every
// route only redirects home, and that remount drops the running page and the
// call it was waiting on (group:join, seeder:pair). Plain values only.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const JOIN = 'pear://pearlist/join#abc'
const JOIN_HTTPS = 'https://peerloomllc.com/pearlist/join#abc'
const SHARE = 'pearlist://share'

function load () { return require('../src/shell/systemLink') }

test('a warm link does not navigate', () => {
  const { routeForSystemLink } = load()
  assert.equal(routeForSystemLink(JOIN, false), null)
  assert.equal(routeForSystemLink(JOIN_HTTPS, false), null)
  assert.equal(routeForSystemLink(SHARE, false), null)
  assert.equal(routeForSystemLink('pear://pearlist/screenshot/3', false), null)
  assert.equal(routeForSystemLink('https://peerloomllc.com/pearlist/other', false), null)
})

test('a cold link is left as it is', () => {
  const { routeForSystemLink } = load()
  assert.equal(routeForSystemLink(JOIN, true), JOIN)
  assert.equal(routeForSystemLink(JOIN_HTTPS, true), JOIN_HTTPS)
})

test('a cold share link starts at the shell', () => {
  const { routeForSystemLink } = load()
  assert.equal(routeForSystemLink(SHARE, true), '/')
})

test('expo-router picks the rule up from app/+native-intent.tsx', () => {
  const file = path.join(__dirname, '../app/+native-intent.tsx')
  assert.equal(fs.existsSync(file), true)
  const src = fs.readFileSync(file, 'utf8')
  assert.equal(/export function redirectSystemPath[^\n]*\n[^\n]*routeForSystemLink\(path, initial\)/.test(src), true)
})
