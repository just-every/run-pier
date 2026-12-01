import type { CSSProperties } from 'react'
import { ink } from './base/theme-frame'
import config from './branding.json'

export const branding: { name: string; primaryColor: string; stockLabel?: string } = config
export const stockLabel = branding.stockLabel?.trim() || 'Stock'

const accent = branding.primaryColor.toLowerCase()
const foreground = ink(accent)
const accentInk = `color-mix(in srgb, ${accent} 55%, black)`
export const appBrandStyle = accent === '#1c50dc' ? undefined : {
  '--cobalt': accent,
  '--cobalt-ink': accentInk,
  '--app-focus': accentInk,
  '--cobalt-tint': `color-mix(in srgb, ${accent} 10%, white)`,
  '--app-action-text': foreground,
  '--app-action-hover': `color-mix(in srgb, ${accent} 88%, ${foreground === '#ffffff' ? 'black' : 'white'})`,
} as CSSProperties
