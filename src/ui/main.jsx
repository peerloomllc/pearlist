import { createRoot } from 'react-dom/client'
import { injectGlobalStyles, setTheme, loadTheme } from './theme.js'
import App, { forgetOpenList } from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'

// Inject fonts + theme variables and apply the saved theme before first paint
// so there is no flash (matches the suite's boot order).
injectGlobalStyles()
setTheme(loadTheme())

createRoot(document.getElementById('root')).render(<ErrorBoundary onLeave={forgetOpenList}><App /></ErrorBoundary>)
