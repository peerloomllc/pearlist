// The invite in a text somebody pasted or scanned. People copy the whole chat message,
// with the sender's name before it and more text after it, so this looks for the code
// itself wherever it stands. That also covers every form of the link: behind #, ?i= or
// /join/, with https:// or pear://, and the code on its own.
//
// The code is base64url(JSON) (peerloom-core encodeInvite), so it always starts with
// eyJ, which is `{"`. Only one that really decodes to a space counts.

function decoded (code) {
  try {
    const bytes = atob((code.length % 4 === 1 ? code.slice(0, -1) : code).replace(/-/g, '+').replace(/_/g, '/'))
    // Text that follows the link without a space reads as more of the code.
    const end = bytes.lastIndexOf('}') + 1
    const invite = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes.slice(0, end), (ch) => ch.charCodeAt(0))))
    return [invite.groupId, invite.groupKey, invite.bootstrap].every((v) => typeof v === 'string' && v) ? Math.ceil(end * 4 / 3) : 0
  } catch { return 0 }
}

// The code of the first invite in the text, or ''.
function findInvite (text) {
  for (const code of String(text || '').match(/eyJ[\w-]+/g) || []) {
    const length = decoded(code)
    if (length) return code.slice(0, length)
  }
  return ''
}

module.exports = { findInvite }
