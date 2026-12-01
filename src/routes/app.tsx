import { createFileRoute } from '@tanstack/react-router'
import { HydrationUnit } from '../base/hydration/unit'
import { branding } from '../app-branding'
import { PierApp } from '../ui/app'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: branding.name }] }),
  component: () => <HydrationUnit><PierApp /></HydrationUnit>,
})
