// Keyboard-shortcut display helpers for the "toggle-sidebar" command.
// The source of truth is manifest.json → commands; nothing here is hard-coded.

export const TOGGLE_COMMAND = 'toggle-sidebar'

function platformString(): string {
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  return uaData?.platform || navigator.platform || navigator.userAgent
}

export function isMac(): boolean {
  return /mac|iphone|ipad/i.test(platformString())
}

function isLinux(): boolean {
  return /linux/i.test(platformString()) && !/android/i.test(platformString())
}

// "Command+Shift+H" → "⌘⇧H" on Mac; "Ctrl+Shift+H" stays as-is elsewhere
export function formatShortcut(raw: string): string {
  if (!isMac()) return raw
  const symbols: Record<string, string> = {
    Command: '⌘', Ctrl: '⌘',   // Chrome maps "Ctrl" to Command on Mac
    MacCtrl: '⌃', Shift: '⇧', Alt: '⌥', Option: '⌥',
  }
  return raw.split('+').map(k => symbols[k] ?? k).join('')
}

// The shortcut as declared in the manifest for this platform (works in content scripts too)
export function getDeclaredShortcut(command: string = TOGGLE_COMMAND): string {
  const keys = chrome.runtime.getManifest().commands?.[command]?.suggested_key
  if (!keys) return ''
  const raw = isMac()
    ? keys.mac ?? keys.default
    : isLinux()
      ? keys.linux ?? keys.default
      : keys.windows ?? keys.default
  return raw ? formatShortcut(raw) : ''
}

// The shortcut Chrome actually has bound (the user may have changed or cleared it).
// chrome.commands is only available on extension pages; content scripts fall back
// to the manifest declaration. Returns '' when Chrome has no key bound.
export async function getToggleShortcut(): Promise<string> {
  if (chrome.commands?.getAll) {
    try {
      const commands = await chrome.commands.getAll()
      const cmd = commands.find(c => c.name === TOGGLE_COMMAND)
      if (cmd) return cmd.shortcut ?? ''   // Chrome already formats this per platform
    } catch { /* fall through to manifest */ }
  }
  return getDeclaredShortcut()
}
