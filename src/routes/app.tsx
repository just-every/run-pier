import { createFileRoute } from '@tanstack/react-router'
import { HydrationUnit } from '../base/hydration/unit'
import { PierApp } from '../ui/app'
import branding from '../branding.json'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: branding.name }] }),
  component: () => <HydrationUnit><PierApp /></HydrationUnit>,
})
