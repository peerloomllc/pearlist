// PearList design tokens. Matches the PeerLoom suite (PearCircle/PearCal):
// Manrope, [data-theme] CSS variables, green accent, the shared spacing/radius
// scales. Body weight 300, headings 400, emphasis 500.

import { FONT_CSS } from './fonts.js'

export const FONT = "'Manrope', -apple-system, BlinkMacSystemFont, sans-serif"
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

export const spacing = { xs: 4, sm: 8, md: 12, base: 16, lg: 20, xl: 24, xxl: 32, xxxl: 48 }
export const radius = { sm: 4, md: 8, lg: 10, xl: 14, sheet: 20, full: 9999 }

const v = (n) => `var(--color-${n})`
export const colors = {
  primary: v('primary'), primaryDark: v('primary-dark'), accent: v('accent'),
  error: v('error'), warn: v('warn'), success: v('success'), note: v('note'),
  text: { primary: v('text-primary'), secondary: v('text-secondary'), muted: v('text-muted'), onPrimary: v('text-on-primary') },
  surface: { base: v('surface-base'), card: v('surface-card'), elevated: v('surface-elevated'), input: v('surface-input') },
  border: v('border'), edge: v('edge'), divider: v('divider'),
}

// Dark is the default (plain :root), matching the suite.
const THEME_VARS = `
:root, :root[data-theme="dark"]{
  --color-primary:#9FE15A; --color-primary-dark:#5BAF3A; --color-accent:#7ec4cf;
  --color-error:#f05a57; --color-warn:#ffb74d; --color-success:#7ec77a; --color-note:#e3c766;
  --color-text-primary:#f0f0f0; --color-text-secondary:#b0b0b0; --color-text-muted:#8d8d8d; --color-text-on-primary:#0a1f23;
  --color-surface-base:#0d0d0d; --color-surface-card:#1a1a1a; --color-surface-elevated:#252525; --color-surface-input:#1c1c1c;
  --color-border:#3a3a3a; --color-edge:#6f6f6f; --color-divider:#333333;
  --card-red:#5a2a2a; --card-orange:#5c3b1c; --card-yellow:#575020; --card-green:#2f4a2a;
  --card-teal:#1f4a47; --card-blue:#23405a; --card-purple:#3e2d55; --card-text:#c4c4c4;
}
:root[data-theme="light"]{
  --color-primary:#3e7627; --color-primary-dark:#3F8A26; --color-accent:#2c6f7b;
  --color-error:#c62828; --color-warn:#945d0c; --color-success:#2c7730; --color-note:#8a6a10;
  --color-text-primary:#1a1916; --color-text-secondary:#4a4a4a; --color-text-muted:#6e695e; --color-text-on-primary:#ffffff;
  --color-surface-base:#f7f5f0; --color-surface-card:#ffffff; --color-surface-elevated:#efece4; --color-surface-input:#f0ede8;
  --color-border:#cbc6b8; --color-edge:#8f866d; --color-divider:#dcd8cc;
  --card-red:#f6c9c4; --card-orange:#f7d9b5; --card-yellow:#f6eba8; --card-green:#d6eccb;
  --card-teal:#c5e6df; --card-blue:#cddff0; --card-purple:#e0d3ef; --card-text:#4a4a4a;
}`

const RESET = `
:root{--pear-safe-top:env(safe-area-inset-top,0px);--pear-safe-bottom:env(safe-area-inset-bottom,0px);--pear-safe-left:env(safe-area-inset-left,0px);--pear-safe-right:env(safe-area-inset-right,0px)}
*,*::before,*::after{box-sizing:border-box}
*{-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
html,body,#root{height:100%;margin:0}
/* html + body + #root all take the theme background. The native shell hardcodes
   #0d0d0d on these for the pre-JS flash (see app/index.tsx buildHtml); without
   this override they stay black in light mode - the app container (transparent)
   shows it through as unreadable dark text, and html in particular shows as a
   black strip in the overscroll area past the bottom of a long list. */
html,body,#root{background:var(--color-surface-base)}
body{color:var(--color-text-primary);font-family:${FONT};font-weight:300;-webkit-font-smoothing:antialiased}
input,textarea{-webkit-user-select:text;user-select:text;font-size:16px;font-family:${FONT};font-weight:300}
input::placeholder,textarea::placeholder{color:var(--color-text-muted);opacity:1}
input,textarea,select{min-height:44px}
button{min-width:44px;min-height:44px;font-family:${FONT};transition:transform 120ms cubic-bezier(0.2,0,0,1)}
button:active{transform:scale(0.97)}
/* Two quick taps do not zoom, two fingers do. A row leaves sideways moves to the swipe,
   except when zoomed in. */
html{touch-action:manipulation}
.swipe-row{touch-action:pan-y pinch-zoom}
:root[data-zoomed] .swipe-row{touch-action:manipulation}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:1ms!important;animation-iteration-count:1!important;transition-duration:1ms!important}}
@keyframes pearlist-spin{to{transform:rotate(360deg)}}
@keyframes pearlist-pop{0%{transform:scale(0.7)}60%{transform:scale(1.12)}100%{transform:scale(1)}}
@keyframes pearlist-pulse{0%,100%{opacity:0.45}50%{opacity:1}}
@keyframes pearlist-flash{0%,30%,60%,100%{opacity:0}15%,45%,75%{opacity:0.8}}
`

export function injectGlobalStyles () {
  if (typeof document === 'undefined') return
  if (document.getElementById('pearlist-styles')) return
  const el = document.createElement('style')
  el.id = 'pearlist-styles'
  el.textContent = FONT_CSS + THEME_VARS + RESET
  document.head.appendChild(el)
}

const THEME_KEY = 'pearlist:theme'
// The saved choice is 'dark', 'light' or 'auto'. 'auto' follows the phone
// (issue #247): the shell reports its scheme, and until it does the WebView's
// own prefers-color-scheme is the best guess.
let systemScheme = (() => {
  try { return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark' } catch { return 'dark' }
})()
let themeMode = 'dark'
export function resolveTheme (mode, system) {
  if (mode === 'auto') return system === 'light' ? 'light' : 'dark'
  return mode === 'light' ? 'light' : 'dark'
}
function applyTheme () {
  if (typeof document === 'undefined') return
  const t = resolveTheme(themeMode, systemScheme)
  document.documentElement.setAttribute('data-theme', t)
  // So native form controls and the iOS keyboard match the page.
  document.documentElement.style.colorScheme = t
}
export function setTheme (mode) {
  themeMode = mode === 'light' || mode === 'auto' ? mode : 'dark'
  applyTheme()
  try { localStorage.setItem(THEME_KEY, themeMode) } catch {}
}
export function setSystemScheme (scheme) {
  systemScheme = scheme === 'light' ? 'light' : 'dark'
  applyTheme()
}
export function loadTheme () {
  try { const s = localStorage.getItem(THEME_KEY); if (s === 'light' || s === 'dark' || s === 'auto') return s } catch {}
  return 'dark'
}
