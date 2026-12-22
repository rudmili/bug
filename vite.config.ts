/// <reference types="vitest/config" />
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'

// Versión desde el tag de git (en CI por tag viene en GITHUB_REF_NAME; en local se pregunta a git)
function resolveVersion() {
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME) {
    return process.env.GITHUB_REF_NAME.replace(/^v/, '')
  }
  try {
    return execSync('git describe --tags --abbrev=0', { encoding: 'utf8' }).trim().replace(/^v/, '')
  } catch {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return pkg.version
  }
}

const version = resolveVersion()

// https://vite.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    {
      name: 'app-version',
      transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'version', content: version }, injectTo: 'head' }],
    },
    {
      // sw.js con la versión y la lista de archivos del build (ver src/service-worker.js)
      name: 'service-worker',
      apply: 'build',
      generateBundle(_, bundle) {
        // Los .woff son el respaldo de navegadores sin woff2: nadie que use el service worker los pide
        const files = Object.keys(bundle).filter((file) => file !== 'index.html' && !file.endsWith('.woff'))
        const precache = ['/', '/favicon.svg', '/manifest.webmanifest', ...files.map((file) => `/${file}`)]
        const source = readFileSync(new URL('./src/service-worker.js', import.meta.url), 'utf8')
          .replace('__VERSION__', version)
          .replace('__PRECACHE__', JSON.stringify(precache))
        this.emitFile({ type: 'asset', fileName: 'sw.js', source })
      },
    },
  ],
  test: {
    // La lógica corre en Node; los tests de la interfaz piden jsdom con un comentario al principio del archivo
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      // mock.ts es una sesión falsa para trabajar en el diseño, no se usa en la aplicación
      exclude: ['src/**/*.test.{ts,tsx}', 'src/lib/session/mock.ts', 'src/env.d.ts'],
    },
  },
})
