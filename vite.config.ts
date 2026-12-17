import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  const api = new URL(env.VITE_ROSTER_API || 'https://tourwallet-roster.vigneshshanmugam.workers.dev')
  if (api.protocol !== 'https:' && !(api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname))) {
    throw new Error('The shared trip service must use HTTPS.')
  }
  const events = api.origin.replace(/^http/, 'ws')
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' data: blob: " + api.origin + ' ' + events,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ')
  return {
  base: './',
  plugins: [react(), tailwind(), {
    name: 'tourwallet-content-policy',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
    ],
  }, VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['art/*.png'],
    workbox: { globPatterns: ['**/*.{js,css,html,png,webp,woff2}'], cleanupOutdatedCaches: true },
    manifest: {
      name: 'TourWallet', short_name: 'TourWallet', description: 'Plan Together. Spend Smarter.',
      id: './', start_url: './', scope: './', display: 'standalone',
      theme_color: '#f3f9fa', background_color: '#f3f9fa',
      icons: [
        { src: 'art/app-icon-emerald-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'art/app-icon-emerald-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    },
  })],
  }
})
