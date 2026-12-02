import { createFileRoute } from '@tanstack/react-router'
import { brandName } from '../brand-name'
import { HydrationUnit } from '../base/hydration/unit'
import { PierApp } from '../ui/app'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: brandName }] }),
  component: () => <HydrationUnit><PierApp /></HydrationUnit>,
})
