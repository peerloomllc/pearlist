// A quantity typed with the item on a shopping list: "milk x2" or "2x milk". Only with an
// x, because a plain number is often part of the name (7 up, 3 in 1 oil). A size like
// "10 x 15 frame" is left alone too.
function typedQty (text) {
  const s = String(text || '').trim()
  const m = s.match(/^(?<qty>\d{1,2})\s?[x×]\s+(?<name>\D.*)$/i) || s.match(/^(?<name>.*\D)\s+[x×]\s?(?<qty>\d{1,2})$/i)
  const qty = m ? Number(m.groups.qty) : 0
  return qty > 0 ? { text: m.groups.name.trim(), qty } : { text: s, qty: null }
}

module.exports = { typedQty }
