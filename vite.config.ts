import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig, normalizePath, type Plugin } from 'vite'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'
import { demoSockets } from './src/modules/demo/vite.mjs'
import branding from './src/branding.json'

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_MODELS_SERVICE'), ...local('RER_MODELS_KEY'), ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES') } }

// `vite dev` serves only the folders the app is built from (and what they
// import, plus the public run site declaration its identity reads), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or local data.
const companyFiles = ['src/branding.json', 'src/first-run.json']
const server = {
  fs: {
    allow: ['src', 'public', 'node_modules', 'deploy-site.json'],
    deny: ['**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer', ...companyFiles.map(path => `**/${path}`)],
  },
}

// Vite also applies fs.deny to the dev Worker's module loader. Admit these
// exact imports only in the server environment and keep HTTP access denied.
const companyConfig: Plugin = {
  name: 'pier:company-config',
  apply: 'serve',
  async load(id) {
    if (this.environment.config.consumer !== 'server') return
    if (!companyFiles.some(path => id === normalizePath(resolve(this.environment.config.root, path)))) return
    this.addWatchFile(id)
    return readFile(id, 'utf8')
  },
}

export default defineConfig(({ command, isPreview }) => ({
  server,
  define: {
    __PIER_BRAND_NAME__: JSON.stringify(branding.name?.trim() || 'Pier'),
    __PIER_BRAND_COLOR__: JSON.stringify(branding.primaryColor),
  },
  plugins: [
    companyConfig,
    demoSockets(),
    cloudflare({
      inspectorPort: false,
      viteEnvironment: { name: 'ssr' },
      persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' },
      ...(command === 'serve' && !isPreview
        ? { config: serve }
        : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}),
    }),
    tanstackStart(),
    react(),
    archiveOutputGuard(),
  ],
}))
