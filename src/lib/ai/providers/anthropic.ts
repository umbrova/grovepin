import type { Pin } from '$types/index'
import { SummarySchema, type AIProvider, type SummaryResult } from '../types'

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
// Cheapest current Haiku
const MODEL = 'claude-haiku-5-5'

function formatTimestamp(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

// Identical to the prompt built by grovepin-worker (src/ai.ts) — keep in sync.
function buildPrompt(pins: Pin[], videoTitle: string): string {
  const pinList = pins
    .map(p => `[${formatTimestamp(p.timestamp)}] ${p.text}`)
    .join('\n')

  return `You are a study assistant. The user watched: "${videoTitle}"

Their timestamped notes:
${pinList}

Return ONLY a valid JSON object — no preamble, no markdown fences:
{
  "overview": "2-3 sentence summary of what was covered",
  "keyPoints": ["key point 1", "key point 2", "key point 3"],
  "revisit": [
    { "timestamp": 125, "note": "brief description of what to revisit" }
  ]
}

Rules:
- overview: 2-3 sentences max
- keyPoints: 3-5 items, each under 15 words
- revisit: only pins with words like "revisit", "check", "unclear", "look up" — can be empty array []
- timestamp values must be numbers in seconds taken directly from the notes
- Return raw JSON only, nothing else`
}

const MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1'

// Anthropic keys look like `sk-ant-<type>-…`; this only catches obvious paste mistakes
export function isAnthropicKeyFormat(key: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)
}

export type KeyCheck = 'valid' | 'invalid' | 'unknown'

// Free check (no tokens): listing models needs a working key.
// 'unknown' = network error or Anthropic outage, so the caller shouldn't block on it.
export async function verifyAnthropicKey(key: string): Promise<KeyCheck> {
  try {
    const res = await fetch(MODELS_URL, {
      headers: {
        'x-api-key':         key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (res.ok) return 'valid'
    if (res.status === 401 || res.status === 403) return 'invalid'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

export class AnthropicProvider implements AIProvider {
  readonly id   = 'anthropic'
  readonly name = 'My Anthropic API key'

  constructor(private readonly apiKey: string) {}

  async summarise(pins: Pin[], videoTitle: string, signal?: AbortSignal): Promise<SummaryResult> {
    try {
      const response = await fetch(ANTHROPIC_URL, {
        method:  'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-api-key':         this.apiKey,
          'anthropic-version': '2023-06-01',
          // Required: the request comes from an extension (chrome-extension:// origin)
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model:         MODEL,
          // Haiku 5.5 thinks by default and thinking tokens count toward
          // max_tokens, so leave headroom; low effort keeps it fast and cheap.
          max_tokens:    4096,
          output_config: { effort: 'low' },
          messages:      [{ role: 'user', content: buildPrompt(pins, videoTitle) }],
        }),
        signal,
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({})) as { error?: { message?: string } }
        throw new Error(err.error?.message ?? `Anthropic API error ${response.status}`, {
          cause: { status: response.status },
        })
      }

      const data = await response.json() as {
        stop_reason: string
        content:     Array<{ type: string; text?: string }>
      }

      if (data.stop_reason === 'refusal' || data.stop_reason === 'max_tokens') {
        throw new Error(`Anthropic stop_reason: ${data.stop_reason}`)
      }

      const raw     = data.content.find(b => b.type === 'text')?.text ?? ''
      const cleaned = raw.replace(/```json|```/g, '').trim()
      return SummarySchema.parse(JSON.parse(cleaned))
    } catch (err) {
      throw new Error('ANTHROPIC_FAILED', { cause: err })
    }
  }
}
