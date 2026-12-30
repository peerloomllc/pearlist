import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { injectGlobalStyles, setTheme, loadTheme } from './theme.js'
import App, { ConfirmHost, forgetOpenList, LinkConfirm } from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'

// Inject fonts + theme variables and apply the saved theme before first paint
// so there is no flash (matches the suite's boot order).
injectGlobalStyles()
setTheme(loadTheme())

// After "Start on this phone" there is a backend for the first time, so the app starts
// from the beginning: everything it loads at the start failed before.
function Root () {
  const [starts, setStarts] = useState(0)
  return (
    <>
      <App key={starts} onStartedOver={() => setStarts((n) => n + 1)} />
      <LinkConfirm />
      <ConfirmHost />
    </>
  )
}

createRoot(document.getElementById('root')).render(<ErrorBoundary onLeave={forgetOpenList}><Root /></ErrorBoundary>)
