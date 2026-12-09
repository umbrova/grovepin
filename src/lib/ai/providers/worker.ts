import type { Pin } from '$types/index'
import { SummarySchema, type AIProvider, type SummaryResult, type UsageInfo } from '../types'

// TODO: update to umbrova worker URL before next release
export const WORKER_URL = 'https://grovepin-worker.silvonix.workers.dev'

// Per-install identifier used by the Worker as the rate-limit key.
// NOT chrome.runtime.id: that is the extension's ID, identical for every
// Web Store install, which made all users share one monthly quota.
const INSTALL_ID_KEY = 'installId'
let installIdPromise: Promise<string> | null = null

export function getInstallId(): Promise<string> {
  // Cache the promise so concurrent first calls don't generate two different IDs
  installIdPromise ??= (async () => {
    const stored = (await chrome.storage.local.get(INSTALL_ID_KEY))[INSTALL_ID_KEY]
    if (typeof stored === 'string' && stored.length >= 8) return stored
    const id = crypto.randomUUID()
    await chrome.storage.local.set({ [INSTALL_ID_KEY]: id })
    return id
  })()
  installIdPromise.catch(() => { installIdPromise = null })   // allow a retry if storage failed
  return installIdPromise
}

export class WorkerProvider implements AIProvider {
  readonly id   = 'worker'
  readonly name = 'Grovepin (default)'
  usage: UsageInfo | null = null

  async summarise(pins: Pin[], videoTitle: string, signal?: AbortSignal): Promise<SummaryResult> {
    try {
      const response = await fetch(`${WORKER_URL}/summarise`, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Install-ID': await getInstallId(),
        },
        body: JSON.stringify({
          pins: pins.map(p => ({ timestamp: p.timestamp, text: p.text })),
          videoTitle,
        }),
        signal,
      })

      const data = await response.json() as {
        ok:    boolean
        data?: SummaryResult
        error?: string
        rateLimitInfo?: { used: number; limit: number; remaining: number }
      }

      if (!response.ok || !data.ok) {
        throw new Error(data.error ?? `Worker responded ${response.status}`, {
          cause: { status: response.status },
        })
      }

      const summary = SummarySchema.parse(data.data)
      this.usage = data.rateLimitInfo ?? null
      return summary
    } catch (err) {
      // Keep the original error (incl. HTTP status) as the cause so callers can
      // still tell a monthly rate-limit (429) apart from other failures.
      throw new Error('WORKER_FAILED', { cause: err })
    }
  }
}

export async function getRateLimitInfo(): Promise<UsageInfo | null> {
  try {
    const res  = await fetch(`${WORKER_URL}/rate-limit/${encodeURIComponent(await getInstallId())}`)
    const data = await res.json() as { ok: boolean; used: number; limit: number; remaining: number }
    return data.ok ? data : null
  } catch {
    return null
  }
}
