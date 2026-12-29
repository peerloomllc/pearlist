// A moving profile picture (GIF or animated WebP) keeps its file, because redrawing it
// would leave one still frame. This takes out what does not draw: comments, camera
// details, the place it was taken. Only the known drawing parts are copied over.
//
// Returns { type, bytes }, or null when the picture has to be redrawn: it does not move,
// or it is not a file we can read through to the end.

function movingPicture (bytes) {
  try { return webp(bytes) || gif(bytes) } catch { return null }
}

const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n))
const u32 = (b, at) => new DataView(b.buffer, b.byteOffset).getUint32(at, true)
function joined (parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

function webp (b) {
  if (text(b, 0, 4) !== 'RIFF' || text(b, 8, 4) !== 'WEBP') return null
  const parts = [b.slice(0, 12)]
  let moves = false
  for (let at = 12; at + 8 <= b.length;) {
    const name = text(b, at, 4)
    const size = u32(b, at + 4)
    const end = at + 8 + size + (size % 2) // chunks are padded to an even length
    if (at + 8 + size > b.length) return null
    if (['VP8X', 'ANIM', 'ANMF', 'ICCP'].includes(name)) {
      const part = b.slice(at, end)
      if (name === 'VP8X') part[8] &= ~0x0c // the flags for EXIF and XMP
      if (name === 'ANMF') moves = true
      parts.push(part)
    }
    at = end
  }
  if (!moves) return null
  const out = joined(parts)
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  return { type: 'image/webp', bytes: out }
}

function gif (b) {
  if (!/^GIF8[79]a$/.test(text(b, 0, 6))) return null
  const table = (flags) => flags & 0x80 ? 3 << ((flags & 7) + 1) : 0
  const blocksEnd = (at) => { // data blocks, each with its length in front, up to an empty one
    for (;;) {
      if (at >= b.length) throw new Error('cut off')
      if (b[at] === 0) return at + 1
      at += b[at] + 1
    }
  }
  let at = 13 + table(b[10])
  const parts = [b.slice(0, at)]
  let pictures = 0
  while (at < b.length && b[at] !== 0x3b) {
    const start = at
    if (b[at] === 0x2c) { // a picture
      at = blocksEnd(at + 10 + table(b[at + 9]) + 1)
      pictures++
      parts.push(b.slice(start, at))
    } else if (b[at] === 0x21) { // an extension: keep the timing and the "repeat" one
      const repeat = b[at + 1] === 0xff && ['NETSCAPE2.0', 'ANIMEXTS1.0'].includes(text(b, at + 3, 11))
      const timing = b[at + 1] === 0xf9
      at = blocksEnd(at + 2)
      if (timing || repeat) parts.push(b.slice(start, at))
    } else return null
  }
  if (pictures < 2) return null
  parts.push(new Uint8Array([0x3b]))
  return { type: 'image/gif', bytes: joined(parts) }
}

module.exports = { movingPicture }
