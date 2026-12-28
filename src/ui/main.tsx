import React from 'react'
import { createRoot } from 'react-dom/client'
import { AppThemeProvider } from './themes/ThemeProvider'
import './styles/mantine.css'
import './styles/style.css'
import './common/common.css'
import './video/video-player.css'
import './themes/themes.css'
import { App } from './App'
import { PlaybackProvider } from './media/Playback'
import { ErrorBoundary } from './notices/ErrorBoundary'
import { watchInputModality } from './common/inputModality'
import { AppTooltips } from './common/AppTooltips'

watchInputModality()
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppThemeProvider>
      <AppTooltips>
        <ErrorBoundary>
          <PlaybackProvider>
            <App />
          </PlaybackProvider>
        </ErrorBoundary>
      </AppTooltips>
    </AppThemeProvider>
  </React.StrictMode>
)
