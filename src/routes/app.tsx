import { createFileRoute } from '@tanstack/react-router'
import branding from '../branding.json' with { type: 'json' }
import { HydrationUnit } from '../base/hydration/unit'
import { PierApp } from '../ui/app'

const brandName = (branding as { name?: string }).name?.trim() || 'Pier'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: brandName }] }),
  component: () => <HydrationUnit><PierApp /></HydrationUnit>,
})
