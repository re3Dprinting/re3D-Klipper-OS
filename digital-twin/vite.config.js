import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig(({ mode }) => ({
  base: mode === 're3d-os' ? '/digital-twin/' : '/',
  plugins: [vue(), ...(mode === 'desktop' ? [{
    name: 'offline-content-policy',
    transformIndexHtml: () => [{
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self'; connect-src 'self' blob:; " +
          "worker-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend',
    }],
  }] : [])],
  server: { host: '0.0.0.0' },
  build: { outDir: mode === 'desktop' ? 'desktop-dist' : mode === 're3d-os' ? 'os-dist' : 'dist' },
  define: mode === 'desktop' || mode === 're3d-os'
    ? { 'import.meta.env.VITE_OFFLINE_SIMULATOR': JSON.stringify(mode === 'desktop') } : {},
}))
