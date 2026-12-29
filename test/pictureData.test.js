// A moving profile picture keeps moving and loses its hidden data (src/ui/pictureData.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { movingPicture } = require('../src/ui/pictureData')

// 16 x 16, three frames of 120 ms, made with Pillow. Each has HIDDEN... in every place
// a picture program puts such data: EXIF and XMP, or a comment, XMP and after the end.
const bytes = (s) => new Uint8Array(Buffer.from(s, 'base64'))
const PICTURES = {
  webp: bytes('UklGRhoCAABXRUJQVlA4WAoAAAAOAAAADwAADwAAQU5JTQYAAAAAAAAAAABBTk1GmAAAAAAAAAAAAA8AAA8AAHgAAAJWUDgggAAAAPABAJ0BKhAAEAABQCYlsAADXxgvb53AAAD+9oYXidZ1xrxruqvM5+Kz/9r/9//5O/2zL/7Lv+/+8B/arX//qWf/1Hg+r/8nedc/+ID/J3X/rAfx/wyz+PL//8NfTpTf4+n/yu57EAvi//40j/tLgJ/4/7Sj9+/x/xcLA+/qKAAAQU5NRmIAAAAAAAACAAAHAAAFAAB4AAAAVlA4IEoAAAC0AQCdASoIAAYAAAAmJagAA2EfehwAAP72k/6/Bt//VP/p69f7hz//yn71D/6evX+4c/+YAfr/+ESv/BD/8ttf/CJX/gh+YwAAAEFOTUZiAAAAAgAAAgAABwAABQAAeAAAAFZQOCBKAAAAtAEAnQEqCAAGAAAAJiWoAANhH3ocAAD+9pP+vwbf/1T/6evX+4c//8p+9Q/+nr1/uHP/mAH6//hEr/wQ//LbX/wiV/4IfmMAAABFWElGYgAAAEV4aWYAAE1NACoAAAAIAAIBDwACAAAADAAAACaIJQAEAAAAAQAAADIAAAAASElEREVOTUFLRVIAAAEAAgAFAAAAAwAAAEQAAAAAAAAANAAAAAEAAAAFAAAAAQAAAAMAAAABWE1QIBAAAAA8eD5ISURERU5YTVA8L3g+'),
  gif: bytes('R0lGODlhEAAQAIEAAP/IAABayAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh/g1ISURERU5DT01NRU5UACH/C1hNUCBEYXRhWE1QCUhJRERFTlhNUAAh+QQADAAAACwAAAAAEAAQAAAIKQADCBxIsKDBgwgTKkwIoCGAhQEcPlwoEWJFig4tZoTIsaPHjyBDCgwIACH5BAEMAAIALAAABAAIAAYAgf/IAABayAAAAAAAAAgXAAMIDACgIICBBA0iNHhwIMOFCh0aDAgAIfkEAQwAAgAsBAAEAAgABgCB/8gAAFrIAAAAAAAACBcAAwgMAKAggIEEDSI0eHAgw4UKHRoMCAA7SElEREVOQUZURVI='),
}
const STILL = {
  webp: bytes('UklGRgoBAABXRUJQVlA4WAoAAAAMAAAADwAADwAAVlA4IHAAAACQAwCdASoQABAAAUAmJbACdLoB+AC2//NA3hr9VesdBr79GpEAAP73dl/t3DTZ/t+T/8Xh/+P/7//yd29WCwGw69SzxPa+cf8kNgd5DvhyCf5q3/hr6dKbJs9zpTX40fYKJ/+mBStYMwPqd/h7AAAARVhJRlwAAABNTQAqAAAACAACAQ8AAgAAAAwAAAAmiCUABAAAAAEAAAAyAAAAAEhJRERFTk1BS0VSAAABAAIABQAAAAMAAABEAAAAAAAAADQAAAABAAAABQAAAAEAAAADAAAAAVhNUCAQAAAAPHg+SElEREVOWE1QPC94Pg=='),
  gif: bytes('R0lGODlhEAAQAIEAAP/IAABayAAAAAAAACH+DUhJRERFTkNPTU1FTlQALAAAAAAQABAAQAgpAAMIHEiwYAAACAEYNJhQ4cKHECNCbCixosWLGCVS1Jiw4saMIEMuDAgAOw=='),
}
const count = (b, s) => Buffer.from(b).toString('latin1').split(s).length - 1

test('an animated WebP keeps its frames and loses EXIF and XMP', () => {
  const b = PICTURES.webp
  assert.ok(count(b, 'HIDDEN') === 2 && count(b, 'EXIF') && count(b, 'XMP '), 'control: it has them')
  const out = movingPicture(b)
  assert.equal(out.type, 'image/webp')
  for (const s of ['HIDDEN', 'EXIF', 'XMP ']) assert.equal(count(out.bytes, s), 0, s)
  assert.equal(count(out.bytes, 'ANMF'), 3)
  const v = Buffer.from(out.bytes)
  assert.equal(v.readUInt32LE(4), v.length - 8, 'the length in front is right')
  assert.equal(v[20] & 0x0e, 0x02, 'marked as animated, no longer as having EXIF or XMP')
})

test('a moving GIF keeps its frames, timing and repeat, and loses the rest', () => {
  const b = PICTURES.gif
  assert.equal(count(b, 'HIDDEN'), 3, 'control: comment, XMP and after the end')
  const out = movingPicture(b)
  assert.equal(out.type, 'image/gif')
  assert.equal(count(out.bytes, 'HIDDEN'), 0)
  assert.equal(count(out.bytes, 'NETSCAPE2.0'), 1)
  assert.equal(count(out.bytes, '\x21\xf9\x04'), 3)
  assert.equal(out.bytes.at(-1), 0x3b)
})

test('cleaning twice changes nothing more', () => {
  for (const b of Object.values(PICTURES)) {
    const once = movingPicture(b).bytes
    assert.deepEqual(movingPicture(once).bytes, once)
  }
})

test('a picture that does not move, is cut off or is something else gets redrawn', () => {
  for (const b of Object.values(STILL)) assert.equal(movingPicture(b), null)
  for (const b of Object.values(PICTURES)) assert.equal(movingPicture(b.subarray(0, 150)), null)
  assert.equal(movingPicture(bytes('/9j/4AAQSkZJRgABAQ==')), null)
  assert.equal(movingPicture(new Uint8Array()), null)
})
