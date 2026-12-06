import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: './',
  plugins: [react(), tailwind(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['art/*.png'],
    workbox: { globPatterns: ['**/*.{js,css,html,png,webp,woff2}'], cleanupOutdatedCaches: true },
    manifest: {
      name: 'TourWallet', short_name: 'TourWallet', description: 'Plan Together. Spend Smarter.',
      id: './', start_url: './', scope: './', display: 'standalone',
      theme_color: '#059669', background_color: '#F8FAFC',
      icons: [
        { src: 'art/app-icon-emerald-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'art/app-icon-emerald-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    },
  })],
})
