import type { UserSettings } from '$types/index'
import type { AIProvider } from './types'
import { WorkerProvider } from './providers/worker'
import { AnthropicProvider } from './providers/anthropic'

export type { AIProvider, UsageInfo } from './types'
export { WorkerProvider, getRateLimitInfo } from './providers/worker'
export { AnthropicProvider, isAnthropicKeyFormat, verifyAnthropicKey, type KeyCheck } from './providers/anthropic'

export function getProvider(settings: UserSettings): AIProvider {
  if (settings.aiProvider === 'anthropic' && settings.anthropicApiKey?.trim()) {
    return new AnthropicProvider(settings.anthropicApiKey.trim())
  }
  return new WorkerProvider()
}
