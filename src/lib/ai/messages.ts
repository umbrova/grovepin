// User-facing summarise messages, shared by the background (which returns them)
// and the sidebar (which turns "Settings" into a link to the Options page).
export const SETTINGS_HINT        = 'You can add your own Anthropic API key in Settings.'
export const SUMMARISE_FAILED_MSG = `Summarisation failed. ${SETTINGS_HINT}`
// Anthropic answered 401/403 to a summary request: the saved key is wrong, revoked or disabled
export const KEY_REJECTED_MSG     = 'Anthropic rejected your API key. Check it in Settings.'
// Anthropic answered 429 to the user's own key (rate or spend cap on their account).
// Must not contain the word "limit": the sidebar treats that as Grovepin's monthly-limit screen.
export const KEY_THROTTLED_MSG    = 'Anthropic is throttling your API key (too many requests, or your account hit its spend cap). Try again in a few minutes.'
