import { z } from 'zod'
import type { Pin, SummaryResult } from '$types/index'

export type { SummaryResult }

// Free-tier usage reported by the Grovepin Worker (monthly, per install)
export interface UsageInfo { used: number; limit: number; remaining: number }

export interface AIProvider {
  id:   string
  name: string
  summarise(pins: Pin[], videoTitle: string, signal?: AbortSignal): Promise<SummaryResult>
  // Set after a successful summarise() by providers that have a quota; absent otherwise
  usage?: UsageInfo | null
}

// Shared runtime validation for every provider's output
export const SummarySchema = z.object({
  overview:  z.string(),
  keyPoints: z.array(z.string()),
  revisit:   z.array(z.object({
    timestamp: z.number(),
    note:      z.string(),
  })),
})
