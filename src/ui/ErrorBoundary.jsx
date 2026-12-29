// A screen that cannot be drawn shows this in its place; without it React takes the
// whole app off the screen. From PearOffice's ErrorBoundary.jsx.

import { Component } from 'react'
import { colors as c, spacing as sp, radius as r, FONT, MONO } from './theme.js'

export default class ErrorBoundary extends Component {
  constructor (props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError (error) { return { error } }

  // Nothing is sent anywhere: the text on screen is how a report reaches us.
  componentDidCatch (error, info) { console.error('[pearlist] a screen failed', error, info && info.componentStack) }

  render () {
    const { error } = this.state
    if (!error) return this.props.children
    const detail = String((error && error.message) || error).slice(0, 300)
    return (
      <div role='alert' style={{ minHeight: '100dvh', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: sp.lg, fontFamily: FONT, background: c.surface.base }}>
        <div style={{ color: c.text.primary, fontSize: 20, marginBottom: sp.sm }}>This could not be shown</div>
        <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5, maxWidth: 360, margin: `0 0 ${sp.lg}px` }}>Nothing was deleted. If it keeps happening, send us the text below and we will fix it.</p>
        <button onClick={() => { this.props.onLeave(); this.setState({ error: null }) }} style={{ padding: '14px 24px', borderRadius: r.lg, border: 'none', background: c.primary, color: c.text.onPrimary, fontSize: 16, fontFamily: FONT, cursor: 'pointer' }}>Go to my lists</button>
        <p style={{ color: c.text.muted, fontFamily: MONO, fontSize: 12, wordBreak: 'break-word', maxWidth: 360, marginTop: sp.lg }}>{detail}</p>
      </div>
    )
  }
}
