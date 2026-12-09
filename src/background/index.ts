import type { Message, MessageResponse, Session, UserSettings } from '$types/index'
import {
  getAllSessions, getSession, saveSession, deleteSession,
  getSettings, saveSettings, generateId,
} from '$lib/storage'
import { getProvider, getRateLimitInfo } from '$lib/ai'
import { KEY_REJECTED_MSG, KEY_THROTTLED_MSG, SETTINGS_HINT, SUMMARISE_FAILED_MSG } from '$lib/ai/messages'

// ─── Message router ───────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener(
  (msg: Message & { type: string }, _sender, sendResponse: (r: MessageResponse) => void) => {
    handle(msg).then(sendResponse).catch(err => {
      sendResponse({ ok: false, error: String(err) })
    })
    return true
  }
)

async function handle(msg: Message & { type: string }): Promise<MessageResponse> {
  switch (msg.type) {

    case 'GET_ALL_SESSIONS': {
      const sessions = await getAllSessions()
      return { ok: true, data: sessions }
    }

    case 'GET_SESSION': {
      const session = await getSession(msg.payload.sessionId)
      return { ok: true, data: session }
    }

    case 'SAVE_SESSION': {
      await saveSession(msg.payload.session)
      return { ok: true, data: null }
    }

    case 'SAVE_PIN': {
      const { sessionId, pin } = msg.payload
      const session = await getSession(sessionId)
      if (!session) return { ok: false, error: 'Session not found' }
      session.pins.push(pin)
      session.updatedAt = Date.now()
      await saveSession(session)
      return { ok: true, data: pin }
    }

    case 'UPDATE_PIN': {
      const { sessionId, pin } = msg.payload
      const session = await getSession(sessionId)
      if (!session) return { ok: false, error: 'Session not found' }
      const idx = session.pins.findIndex(p => p.id === pin.id)
      if (idx === -1) return { ok: false, error: 'Pin not found' }
      session.pins[idx] = pin
      session.updatedAt = Date.now()
      await saveSession(session)
      return { ok: true, data: pin }
    }

    case 'DELETE_PIN': {
      const { sessionId, pinId } = msg.payload
      const session = await getSession(sessionId)
      if (!session) return { ok: false, error: 'Session not found' }
      session.pins = session.pins.filter(p => p.id !== pinId)
      session.updatedAt = Date.now()
      if (session.pins.length === 0) {
        session.summary = null
        session.lastSummarisedAt = null
      }
      await saveSession(session)
      return { ok: true, data: null }
    }

    case 'SUMMARISE': {
      const { sessionId } = msg.payload
      const session = await getSession(sessionId)
      if (!session) return { ok: false, error: 'Session not found' }

      const SUMMARISE_THRESHOLD = 7
      if (session.pins.length < SUMMARISE_THRESHOLD) {
        return { ok: false, error: `Need at least ${SUMMARISE_THRESHOLD} pins to summarise` }
      }

      const settings = await getSettings()
      const provider = getProvider(settings)
      let summary
      try {
        summary = await provider.summarise(session.pins, session.videoTitle)
      } catch (err) {
        console.error('[Grovepin] summarise failed', err)
        // Keep the Worker's monthly-limit message so the sidebar's existing limit screen still shows
        const inner  = err instanceof Error ? err.cause : undefined
        const status = inner instanceof Error ? (inner.cause as { status?: number } | undefined)?.status : undefined
        if (provider.id === 'anthropic' && (status === 401 || status === 403)) {
          return { ok: false, error: KEY_REJECTED_MSG }
        }
        if (provider.id === 'anthropic' && status === 429) {
          return { ok: false, error: KEY_THROTTLED_MSG }
        }
        if (provider.id === 'worker' && status === 429 && inner instanceof Error) {
          return { ok: false, error: `${inner.message} ${SETTINGS_HINT}` }
        }
        return { ok: false, error: SUMMARISE_FAILED_MSG }
      }
      session.summary = summary
      session.lastSummarisedAt = Date.now()
      await saveSession(session)
      // usage = free-tier count from the Worker's response (null for BYOK providers)
      return { ok: true, data: { summary, lastSummarisedAt: session.lastSummarisedAt, usage: provider.usage ?? null } }
    }

    // Free-tier summaries left this month; null when the user's own key is in use
    case 'GET_USAGE': {
      const settings = await getSettings()
      if (getProvider(settings).id !== 'worker') return { ok: true, data: null }
      return { ok: true, data: await getRateLimitInfo() }
    }

    case 'PURGE_EMPTY_SESSIONS': {
      const sessions = await getAllSessions()
      for (const [id, session] of Object.entries(sessions)) {
        if (session.pins.length === 0) await deleteSession(id)
      }
      return { ok: true, data: null }
    }

    case 'DELETE_SESSION': {
      const { sessionId } = msg.payload
      await deleteSession(sessionId)
      return { ok: true, data: null }
    }

    case 'GET_SETTINGS': {
      const settings = await getSettings()
      return { ok: true, data: settings }
    }

    case 'SAVE_SETTINGS': {
      await saveSettings(msg.payload.settings)
      return { ok: true, data: null }
    }

    // FIX: open options page from background (works from content script context)
    case 'OPEN_OPTIONS_PAGE': {
      chrome.runtime.openOptionsPage()
      return { ok: true, data: null }
    }

    // FIX: toggle sidebar command relay
    case 'RELAY_TOGGLE': {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tabs[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'TOGGLE_SIDEBAR' })
      }
      return { ok: true, data: null }
    }

    default:
      return { ok: false, error: 'Unknown message type' }
  }
}

// ─── Toolbar icon click — inject sidebar if not present ──────────────────────
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !tab.url) return
  // Try sending a toggle message first
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_SIDEBAR' })
  } catch {
    // Content script not running — inject it
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files:  ['src/content/index.js'],
      })
    } catch {
      // Content script could not be injected (e.g. restricted page)
    }
  }
})

// ─── Keyboard command — toggle sidebar ───────────────────────────────────────
chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-sidebar') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'TOGGLE_SIDEBAR' })
      }
    })
  }
})

// ─── Install handler ──────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/index.html') })
  }
  if (reason === chrome.runtime.OnInstalledReason.UPDATE) {
    const current = await chrome.storage.local.get('settings')
    const stored: Partial<UserSettings> = current.settings ?? {}
    // No stored list means getSettings() already falls back to DEFAULT_DOMAINS
    if (!stored.allowedDomains) return
    const storedDomains: string[] = stored.allowedDomains
    const newDefaults = ['drive.google.com', 'sharepoint.com', 'notion.so']
    const merged = Array.from(new Set([...storedDomains, ...newDefaults]))
    if (merged.length !== storedDomains.length) {
      await chrome.storage.local.set({
        settings: { ...stored, allowedDomains: merged }
      })
    }
  }
})

// ─── Startup: clean up 0-pin sessions ────────────────────────────────────────
chrome.runtime.onStartup.addListener(async () => {
  const sessions = await getAllSessions()
  for (const [id, session] of Object.entries(sessions)) {
    if (session.pins.length === 0) {
      await deleteSession(id)
    }
  }
})