import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import App from './App'
import { ErrorBoundary, installGlobalErrorReporting } from './components/ErrorBoundary'

installGlobalErrorReporting()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary area="Torrentscope">
      <App />
    </ErrorBoundary>
  </StrictMode>
)
