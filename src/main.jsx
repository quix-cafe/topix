import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { applySkin, getStoredSkin } from './shared/themes'
import './styles.css'

// Apply saved skin before first render to prevent theme flash
applySkin(getStoredSkin())

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
