// Pins how a failure is worded for a person: in plain words, never the text of the
// system. Most errors come from the worklet, where they are technical strings that
// logs and callers also read, so the wording happens where they are shown.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const { sentence, terminated, plainReason } = require('../src/userText.js')

test('sentence capitalises the first character and nothing else', () => {
  assert.equal(sentence('that file is empty'), 'That file is empty')
  assert.equal(sentence('  padded  '), 'Padded')
  // Must not lower-case the rest: acronyms and product names have to survive.
  assert.equal(sentence('PearList could not start'), 'PearList could not start')
  assert.equal(sentence('GIF is too large'), 'GIF is too large')
  assert.equal(sentence('already capital'), 'Already capital')
})

test('sentence is safe on empty and non-string input', () => {
  for (const bad of ['', '   ', null, undefined]) assert.equal(sentence(bad), '')
  assert.equal(sentence(42), '42')
})

test('terminated adds a full stop only when one is needed', () => {
  assert.equal(terminated('that file is empty'), 'That file is empty.')
  assert.equal(terminated('That file is empty.'), 'That file is empty.')
  assert.equal(terminated('Really?'), 'Really?')
  assert.equal(terminated('Stop!'), 'Stop!')
  // An ellipsis is a status, not a sentence wanting a stop.
  assert.equal(terminated('Linking…'), 'Linking…')
  assert.equal(terminated(''), '')
})

test('plainReason keeps the sentences the app wrote itself', () => {
  assert.equal(plainReason(new Error('that does not look like an invite link')), 'That does not look like an invite link.')
  assert.equal(plainReason(new Error('This link does not match the space you already have.')), 'This link does not match the space you already have.')
  assert.equal(plainReason(new Error('only the owner can delete a space')), 'Only the owner can delete a space.')
  assert.equal(plainReason(new Error('a note holds up to 10 photos')), 'A note holds up to 10 photos.')
})

test('plainReason says known failures in plain words', () => {
  assert.match(plainReason(new Error('Not writable')), /^This phone cannot change this space yet\./)
  for (const m of ['item not found', 'list not found', 'unknown group: 4f2a']) assert.equal(plainReason(new Error(m)), 'It is no longer there. Someone may have deleted it.')
  for (const e of [{ code: 'NO_ANSWER' }, { code: 'BACKEND_DOWN', message: 'boom' }, new Error('engine not initialized; call init first')]) {
    assert.equal(plainReason(e), 'PearList is not answering. Close the app and open it again.')
  }
  assert.equal(plainReason(new Error('avatar too large')), 'That picture is too large.')
})

test('plainReason never shows system text', () => {
  const system = [
    new SyntaxError("Unexpected token 'J', \"Join Famil\"... is not valid JSON"),
    new Error('Unexpected end of JSON input'),
    new TypeError('That is not a function.'), // a system error whatever its text
    new Error('groupId required'), new Error(''), {}, null, undefined, 'disk full',
  ]
  for (const e of system) assert.equal(plainReason(e), 'Something went wrong. Try again.')
})

const APP = fs.readFileSync(path.resolve(__dirname, '..', 'src/ui/App.jsx'), 'utf8').replace(/^\s*\/\/.*$/gm, '')

// The two ways an error used to reach a person besides the pop-up.
test('App.jsx has no system alerts and no errors in the green bar', () => {
  assert.doesNotMatch(APP, /\balert\s*\(/, 'use notify() or fail()')
  assert.deepEqual(APP.match(/setBanner\([^\n]*(Could not|\be\)|e\.message)[^\n]*/g) || [], [], 'use fail()')
  assert.deepEqual(APP.match(/notify\([^\n]*\be(rr)?\??\.message[^\n]*/g) || [], [], 'the text of an error goes through plainReason')
})
