// Vite for the end-to-end suite (backend/tests/e2e): a second dev server on :5174 whose /api
// goes to the suite's isolated fake-LLM backend on :8011 — never the real one on :8000.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { port: 5174, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8011' } },
})
