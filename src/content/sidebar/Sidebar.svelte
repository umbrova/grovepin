<script lang="ts">
  import { onMount, tick } from 'svelte'
  import type { Session, Pin, SummaryResult, UserSettings } from '$types/index'
  import { formatTimestamp, pauseVideo, resumeVideo, seekTo, getVideoProgress, getVideoElement } from '$lib/video'
  import { generateId } from '$lib/storage'
  import { downloadMarkdown } from '$lib/export'
  import { timeAgo } from '$lib/time'
  import { getDeclaredShortcut } from '$lib/shortcut'
  import { KEY_REJECTED_MSG, SETTINGS_HINT } from '$lib/ai/messages'
  import type { UsageInfo } from '$lib/ai/types'

  export let session: Session
  export let settings: UserSettings

  const MAX_PINS = 50
  const PINS_WARNING = 45

  type Screen = 'empty' | 'list' | 'compose' | 'edit' | 'summary'
  let screen: Screen    = 'empty'
  let collapsed         = false   // pill vs full sidebar

  let pins: Pin[]           = []
  let activePin: Pin | null = null
  let noteText              = ''
  let pinnedTime            = 0
  let progress              = 0
  let summary: SummaryResult | null = null
  let summarising           = false
  let summaryError          = ''
  let copyLinkState: 'idle' | 'copied' | 'error' = 'idle'
  let copySummaryDone       = false
  let timestampsUnavailable = false   // no <video> reachable (e.g. player inside an iframe)
  let now                   = Date.now()   // ticks every minute so the "Last summarised" age stays fresh
  const toggleShortcut      = getDeclaredShortcut()   // from manifest.json commands, per platform
  let usage: UsageInfo | null = null   // free summaries left this month (default provider only)
  $: pinKey = (settings.pinShortcut || 'n').toUpperCase()   // the user's configured pin key

  $: threshold           = settings.summariseThreshold ?? 7
  $: pinsLeft            = Math.max(0, threshold - pins.length)
  $: pinWord              = (n: number) => n === 1 ? 'pin' : 'pins'
  $: hasSummary          = summary !== null
  $: newPinsSinceSummary = session.lastSummarisedAt
    ? pins.some(p => p.createdAt > (session.lastSummarisedAt ?? 0))
    : false
  $: canSummarise        = pins.length >= threshold && (!session.lastSummarisedAt || newPinsSinceSummary)
  $: canViewSummary      = (hasSummary || !!session.summary) && !newPinsSinceSummary
  $: atPinLimit          = pins.length >= MAX_PINS
  $: nearPinLimit        = pins.length >= PINS_WARNING && !atPinLimit
  $: isLimitError        = summaryError.toLowerCase().includes('limit')
    || summaryError.toLowerCase().includes('quota')
    || summaryError.toLowerCase().includes('rate')
  // Saved summary = what the background persisted on the session (summary + lastSummarisedAt)
  $: savedSummary        = summary ?? session.summary
  $: savedSummaryAge     = savedSummary && session.lastSummarisedAt ? timeAgo(session.lastSummarisedAt, now) : ''

  // Pin search — shown from 4 pins, filters from 3 typed characters (note text only)
  let pinQuery = ''
  $: showPinSearch = pins.length >= 4
  $: if (!showPinSearch) pinQuery = ''
  $: pinQueryNorm  = pinQuery.trim().toLowerCase()
  $: searchActive  = showPinSearch && pinQueryNorm.length >= 3
  $: visiblePins   = searchActive
    ? pins.filter(p => p.text.toLowerCase().includes(pinQueryNorm))
    : pins

  let sidebarEl: HTMLElement
  let pillEl: HTMLElement

  $: if (sidebarEl) {
    if (settings.theme === 'dark') {
      sidebarEl.setAttribute('data-theme', 'dark')
    } else if (settings.theme === 'light') {
      sidebarEl.setAttribute('data-theme', 'light')
    } else {
      sidebarEl.removeAttribute('data-theme')
    }
  }

  $: if (pillEl) {
    if (settings.theme === 'dark') {
      pillEl.setAttribute('data-theme', 'dark')
    } else if (settings.theme === 'light') {
      pillEl.setAttribute('data-theme', 'light')
    } else {
      pillEl.removeAttribute('data-theme')
    }
  }

  onMount(() => {
    chrome.runtime.sendMessage({ type: 'GET_SESSION', payload: { sessionId: session.id } })
      .then(res => {
        if (res.ok && res.data) {
          pins    = res.data.pins ?? []
          // FIX: always use fresh title from page, not stored one
          session = { ...res.data, videoTitle: session.videoTitle, videoUrl: session.videoUrl }
          // Restore persisted AI summary — otherwise it's lost on every reload
          if (!summary && session.summary) summary = session.summary
        } else {
          chrome.runtime.sendMessage({ type: 'SAVE_SESSION', payload: { session } })
        }
        screen = pins.length > 0 ? 'list' : 'empty'
      })

    const interval = setInterval(() => { progress = getVideoProgress() }, 1000)
    const ageInterval = setInterval(() => { now = Date.now() }, 60_000)

    // N key — pin moment
    const onPin = () => openCompose()
    document.addEventListener('grovepin:pin', onPin)

    // Ctrl+Shift+H — toggle sidebar (fired from background via content/index.ts)
    const onToggle = () => { collapsed = !collapsed }
    document.addEventListener('grovepin:toggle', onToggle)

    return () => {
      clearInterval(interval)
      clearInterval(ageInterval)
      document.removeEventListener('grovepin:pin', onPin)
      document.removeEventListener('grovepin:toggle', onToggle)
    }
  })

  async function openCompose() {
    if (atPinLimit) return  // silently block — UI already shows message
    if (collapsed) collapsed = false   // auto-expand when pinning
    const video = getVideoElement()
    timestampsUnavailable = !video
    pinnedTime = video?.currentTime ?? 0
    pauseVideo()
    noteText = ''; activePin = null; screen = 'compose'
    await tick()
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.gp-textarea')?.focus())
  }

  async function savePin() {
    if (!noteText.trim()) { cancelCompose(); return }

    // FIX: read title on first pin save — page is fully loaded by now
    if (!session.videoTitle) {
      // YouTube's document.title can briefly read just "YouTube" — prefer the watch-page h1
      const youtubeTitle = document.querySelector(
        'h1.ytd-watch-metadata yt-formatted-string, h1.style-scope.ytd-watch-metadata'
      )?.textContent?.trim()

      const titleFromDoc = document.title
        .replace(/ - YouTube$/i, '')
        .replace(/^YouTube$/i, '')
        .replace(/ \| .*$/, '')
        .trim()

      const freshTitle = youtubeTitle || titleFromDoc || document.querySelector('h1')?.textContent?.trim() || 'Untitled video'
      session = { ...session, videoTitle: freshTitle }
      // Persist updated title
      await chrome.runtime.sendMessage({ type: 'SAVE_SESSION', payload: { session } })
    }

    const pin: Pin = activePin
      ? { ...activePin, text: noteText.trim(), updatedAt: Date.now() }
      : { id: generateId(), timestamp: pinnedTime, text: noteText.trim(), createdAt: Date.now(), updatedAt: Date.now() }
    if (activePin) {
      await chrome.runtime.sendMessage({ type: 'UPDATE_PIN', payload: { sessionId: session.id, pin } })
      pins = pins.map(p => p.id === pin.id ? pin : p)
    } else {
      await chrome.runtime.sendMessage({ type: 'SAVE_PIN', payload: { sessionId: session.id, pin } })
      pins = [...pins, pin].sort((a, b) => a.timestamp - b.timestamp)
    }
    resumeVideo(); activePin = null; noteText = ''; screen = 'list'
  }

  function cancelCompose() {
    resumeVideo(); activePin = null; noteText = ''
    screen = pins.length > 0 ? 'list' : 'empty'
  }

  function openEdit(pin: Pin) {
    pauseVideo()
    activePin = pin; noteText = pin.text; pinnedTime = pin.timestamp; screen = 'edit'
    setTimeout(() => { const ta = document.querySelector('.gp-textarea') as HTMLTextAreaElement; if (ta) { ta.focus(); ta.select() } }, 50)
  }

  function jumpToPin() { seekTo(pinnedTime); resumeVideo() }

  async function deletePin(pin: Pin) {
    await chrome.runtime.sendMessage({ type: 'DELETE_PIN', payload: { sessionId: session.id, pinId: pin.id } })
    pins = pins.filter(p => p.id !== pin.id)
    if (pins.length === 0) {
      summary = null
      session = { ...session, summary: null, lastSummarisedAt: null }
    }
    resumeVideo()
    screen = pins.length > 0 ? 'list' : 'empty'
  }

  // "View summary" link in the footer: open the saved summary on the full summary screen, no API call
  function viewSavedSummary() {
    if (!summary && session.summary) summary = session.summary
    if (!summary) return
    summaryError = ''; summarising = false
    screen = 'summary'
    // Fresh count from the Worker; resolves to null when the user's own key is in use
    usage = null
    chrome.runtime.sendMessage({ type: 'GET_USAGE' })
      .then(res => { if (res?.ok) usage = res.data })
      .catch(() => {})
  }

  function openSettings() {
    chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE' })
  }

  async function summarise() {
    // Button is disabled while the saved summary is up to date (see canSummarise),
    // so this always makes a fresh call when there are new pins
    if (!canSummarise) return

    summarising = true; summaryError = ''; screen = 'summary'
    const res = await chrome.runtime.sendMessage({ type: 'SUMMARISE', payload: { sessionId: session.id } })
    summarising = false
    if (res.ok) {
      summary = res.data.summary
      usage   = res.data.usage ?? null
      session = { ...session, lastSummarisedAt: res.data.lastSummarisedAt }
    } else {
      summaryError = res.error
    }
  }

  async function copySummary() {
    if (!summary) return
    const text = [summary.overview, '', 'Key points:', ...summary.keyPoints.map((p: string) => `• ${p}`), ...(summary.revisit.length ? ['', 'Revisit:', ...summary.revisit.map((r: {timestamp:number;note:string}) => `→ [${formatTimestamp(r.timestamp)}] ${r.note}`)] : [])].join('\n')
    await navigator.clipboard.writeText(text)
    copySummaryDone = true; setTimeout(() => copySummaryDone = false, 2000)
  }

  async function copyLink() {
    try { await navigator.clipboard.writeText(session.videoUrl); copyLinkState = 'copied' }
    catch { copyLinkState = 'error' }
    setTimeout(() => copyLinkState = 'idle', 2500)
  }

  // Keep keystrokes away from host-page players (e.g. OneDrive) that steal focus
  function handleComposeKeydown(e: KeyboardEvent) {
    e.stopPropagation()
    e.stopImmediatePropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      savePin()
    }
    if (e.key === 'Escape') cancelCompose()
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && (screen === 'compose' || screen === 'edit')) cancelCompose()
    if (e.key === 'Enter' && !e.shiftKey && (screen === 'compose' || screen === 'edit')) { e.preventDefault(); savePin() }
  }
</script>

<svelte:window on:keydown={handleKeydown}/>

<!-- Logo drawn in currentColor so themes only need to set `color` -->
{#snippet gearIcon()}
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
{/snippet}

{#snippet logo(size: number)}
  <svg class="gp-logo" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <rect x="2" y="9" width="28" height="17" rx="3" fill="currentColor" fill-opacity="0.14"/>
    <rect x="2" y="9" width="28" height="17" rx="3" stroke="currentColor" stroke-width="1.6"/>
    <line x1="2" y1="17.5" x2="30" y2="17.5" stroke="currentColor" stroke-width="1" stroke-opacity="0.45"/>
    <circle cx="14" cy="17.5" r="2.2" fill="currentColor"/>
    <line x1="14" y1="9" x2="14" y2="26" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2" stroke-opacity="0.45"/>
    <line x1="14" y1="2" x2="14" y2="9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
    <line x1="10.5" y1="4.5" x2="14" y2="3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
    <line x1="17.5" y1="4.5" x2="14" y2="3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
    <line x1="11" y1="7" x2="14" y2="5.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
    <line x1="17" y1="7" x2="14" y2="5.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
  </svg>
{/snippet}

<!-- ── COLLAPSED RAIL ────────────────────────────────────────────────────── -->
{#if collapsed}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
  <nav class="gp-rail" bind:this={pillEl} aria-label="Grovepin" on:mousedown|stopPropagation on:click|stopPropagation>
    <div class="gp-rail-logo">{@render logo(22)}</div>

    <button class="gp-rail-btn active" on:click={() => collapsed = false}
      title="Open Grovepin ({toggleShortcut || 'Ctrl+Shift+H'})"
      aria-label={pins.length > 0 ? `Open Grovepin, ${pins.length} ${pins.length === 1 ? 'pin' : 'pins'}` : 'Open Grovepin'}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/></svg>
      {#if pins.length > 0}<span class="gp-rail-count">{pins.length}</span>{/if}
    </button>

    <button class="gp-rail-btn" on:click={openCompose} disabled={atPinLimit}
      title={atPinLimit ? 'Pin limit reached' : `Pin a moment (${pinKey})`} aria-label="Pin a moment">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
    </button>

    <span class="gp-rail-divider" aria-hidden="true"></span>

    <button class="gp-rail-btn" on:click={openSettings} title="Settings" aria-label="Settings">
      {@render gearIcon()}
    </button>
  </nav>

<!-- ── FULL SIDEBAR ──────────────────────────────────────────────────────── -->
{:else}
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<aside class="gp-sidebar" bind:this={sidebarEl} on:mousedown|stopPropagation on:click|stopPropagation>

  <header class="gp-header">
    {#if screen === 'compose'}
      <span class="gp-title">New pin</span>
      <span class="gp-badge paused">⏸ Paused</span>
    {:else if screen === 'edit'}
      <span class="gp-title">Edit pin</span>
      <button class="gp-danger-btn" on:click={() => activePin && deletePin(activePin)}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
        Delete
      </button>
    {:else if screen === 'summary'}
      <span class="gp-title">Summary</span>
      <button class="gp-chip-btn" on:click={copySummary}>
        {#if copySummaryDone}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
          Copied
        {:else}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          Copy
        {/if}
      </button>
    {:else}
      <span class="gp-brand">{@render logo(22)}</span>
      <span class="gp-title gp-title-brand">Grovepin</span>
      <button class="gp-icon-btn" on:click={openSettings} title="Settings" aria-label="Settings">{@render gearIcon()}</button>
      <button class="gp-icon-btn" on:click={() => collapsed = true} title="Hide sidebar ({toggleShortcut || 'Ctrl+Shift+H'})" aria-label="Hide sidebar">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    {/if}
  </header>

  {#if timestampsUnavailable}
    <p class="gp-ts-notice">⚠ Timestamps unavailable on this player</p>
  {/if}

  {#if screen === 'list' || screen === 'empty'}
    <!-- Video title leads; the pins label is a small section heading under it -->
    <div class="gp-meta">
      <p class="gp-vtitle" title={session.videoTitle || undefined}>
        {#if session.videoTitle}
          {session.videoTitle}
        {:else}
          {new URL(session.videoUrl).hostname.replace('www.', '')}
        {/if}
      </p>
      <div class="gp-bar"><div class="gp-bar-fill" style="width:{progress * 100}%"></div></div>
    </div>
    <div class="gp-tabs">
      <span class="gp-tab">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
        Pins · This video
        {#if pins.length > 0}<span class="gp-tab-count">{pins.length}</span>{/if}
      </span>
    </div>
  {/if}

  {#snippet pinBar(disabled: boolean)}
    <div class="gp-pin-row" class:disabled role="button" tabindex="0"
      on:click={openCompose} on:keydown={e => e.key === 'Enter' && openCompose()}>
      <span class="gp-pin-plus" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
      </span>
      <span class="gp-pin-placeholder">Pin a moment…</span>
      <kbd class="gp-pin-hint">{pinKey}</kbd>
    </div>
  {/snippet}

  {#if screen === 'empty'}
    <div class="gp-empty">
      <span class="gp-empty-icon">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>
      </span>
      <p class="gp-empty-title">No pins yet</p>
      <p class="gp-empty-text">Press <kbd>{pinKey}</kbd> to pin your first moment</p>
    </div>
    <div class="gp-footer">
      {@render pinBar(false)}
    </div>

  {:else if screen === 'list'}
    {#if showPinSearch}
      <div class="gp-search">
        <svg class="gp-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input
          class="gp-search-input"
          type="search"
          placeholder="Search pins…"
          aria-label="Search pins"
          bind:value={pinQuery}
          on:mousedown|stopPropagation
          on:click|stopPropagation
          on:keyup|stopPropagation
          on:keypress|stopPropagation
          on:keydown|stopPropagation={e => { if (e.key === 'Escape') pinQuery = '' }} />
      </div>
    {/if}
    <div class="gp-notes">
      {#if searchActive && visiblePins.length === 0}
        <p class="gp-search-empty">No pins match your search.</p>
      {/if}
      {#each visiblePins as pin (pin.id)}
        <div class="gp-note-row" role="listitem" on:dblclick={() => openEdit(pin)}>
          {#if !timestampsUnavailable}
            <span class="gp-ts">{formatTimestamp(pin.timestamp)}</span>
          {/if}
          <span class="gp-note-text">{pin.text}</span>
          <div class="gp-note-actions">
            <button class="gp-action" on:click|stopPropagation={() => openEdit(pin)} title="Edit" aria-label="Edit pin">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
            {#if !timestampsUnavailable}
              <button class="gp-action" on:click|stopPropagation={() => seekTo(pin.timestamp)} title="Jump to" aria-label="Jump to this moment">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.53.85l12-7.5a1 1 0 0 0 0-1.7l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>
              </button>
            {/if}
            <button class="gp-action del" on:click|stopPropagation={() => deletePin(pin)} title="Delete" aria-label="Delete pin">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
            </button>
          </div>
        </div>
      {/each}
    </div>
    <div class="gp-footer">
      {@render pinBar(atPinLimit)}
      {#if atPinLimit}
        <div class="gp-limit-msg error">
          Pin limit reached (50). Export your notes to continue.
        </div>
      {:else if nearPinLimit}
        <div class="gp-limit-msg warn">
          {MAX_PINS - pins.length} pins remaining before limit.
        </div>
      {/if}
      <div class="gp-footer-btns">
        <button
          class="gp-btn"
          class:primary={canSummarise}
          class:disabled={!canSummarise}
          disabled={!canSummarise}
          title={canSummarise
            ? 'Summarise with AI'
            : pins.length < threshold
              ? `${pinsLeft} more pins to unlock`
              : 'Summary is up to date. Add a pin to summarise again.'}
          on:click={summarise}>
          ✦ Summarise
        </button>
        <button class="gp-btn" on:click={() => downloadMarkdown(session, summary)}>↓ Export</button>
      </div>
      {#if !canSummarise && !canViewSummary && pins.length < threshold}
        <p class="gp-unlock-hint">{pinsLeft} more pin{pinsLeft !== 1 ? 's' : ''} to unlock summarise</p>
      {/if}
      {#if savedSummary && savedSummaryAge}
        <p class="gp-saved-sum-line">
          Last summarised {savedSummaryAge} ·
          <button class="gp-saved-sum-toggle" on:click={viewSavedSummary}>View summary</button>
        </p>
      {/if}
    </div>

  {:else if screen === 'compose' || screen === 'edit'}
    <div class="gp-screen">
      <button class="gp-back" on:click={cancelCompose}>← back to notes</button>
      <div class="gp-ts-row">
        {#if !timestampsUnavailable}
          <span class="gp-ts">{formatTimestamp(pinnedTime)}</span>
        {/if}
        <span class="gp-screen-context">{session.videoTitle.slice(0, 26)}{session.videoTitle.length > 26 ? '…' : ''}</span>
        {#if screen === 'edit' && !timestampsUnavailable}
          <button class="gp-jump-btn" on:click={jumpToPin}>▶ Jump to</button>
        {/if}
      </div>
      <textarea
        class="gp-textarea"
        placeholder="What caught your attention?"
        bind:value={noteText}
        rows="3"
        on:mousedown|stopPropagation
        on:click|stopPropagation
        on:keyup|stopPropagation
        on:keydown={handleComposeKeydown}></textarea>
      <p class="gp-char-hint">Esc to cancel · Enter to save</p>
      <div class="gp-screen-btns">
        <button class="gp-btn" on:click={cancelCompose}>Cancel</button>
        <button class="gp-btn primary" on:click={savePin}>🌿 Pin it</button>
      </div>
    </div>

  {:else if screen === 'summary'}
    <div class="gp-screen">
      <button class="gp-back" on:click={() => screen = 'list'}>← back to notes</button>
      {#if summarising}
        <div class="gp-loading"><div class="gp-spinner"></div><p>Summarising your pins…</p></div>
      {:else if summaryError}
        {#if isLimitError}
          <div class="gp-error notice">
            <p class="gp-notice-title">You've used your 10 free summaries this month.</p>
            <p class="gp-error-hint">
              Export your notes as Markdown and paste them into ChatGPT,
              Claude, or any AI to summarise. Resets on the 1st of next month.
            </p>
            <button class="gp-btn primary"
              on:click={() => downloadMarkdown(session, summary)}>
              ↓ Export notes
            </button>
            <p class="gp-error-hint">
              Or add your own Anthropic API key in <button class="gp-inline-link" on:click={openSettings}>Settings</button>.
            </p>
          </div>
        {:else}
          <div class="gp-error">
            {#if summaryError === KEY_REJECTED_MSG}
              <p>Anthropic rejected your API key. Check it in <button class="gp-inline-link" on:click={openSettings}>Settings</button>.</p>
            {:else if summaryError.endsWith(SETTINGS_HINT)}
              <p>
                {summaryError.slice(0, -SETTINGS_HINT.length)}You can add your own Anthropic API key in
                <button class="gp-inline-link" on:click={openSettings}>Settings</button>.
              </p>
            {:else}
              <p>{summaryError}</p>
            {/if}
            <button class="gp-btn" on:click={() => screen = 'list'}>Go back</button>
          </div>
        {/if}
      {:else if summary}
        <p class="gp-sum-meta">
          <span class="gp-sum-spark">✦</span> AI summary · {pins.length} {pins.length === 1 ? 'pin' : 'pins'}{#if session.lastSummarisedAt} · {timeAgo(session.lastSummarisedAt, now)}{/if}
        </p>

        <div class="gp-sum-section">
          <p class="gp-sum-label">Overview</p>
          <div class="gp-sum-overview"><p class="gp-sum-text">{summary.overview}</p></div>
        </div>

        <div class="gp-sum-section">
          <p class="gp-sum-label">Key points</p>
          {#each summary.keyPoints as point}
            <div class="gp-sum-item"><span class="gp-sum-bullet" aria-hidden="true"></span><span class="gp-sum-text">{point}</span></div>
          {/each}
        </div>

        {#if summary.revisit.length > 0}
          <div class="gp-sum-section">
            <p class="gp-sum-label">Revisit</p>
            <div class="gp-sum-revisit">
              {#each summary.revisit as item}
                <div class="gp-sum-item">
                  <span class="gp-sum-text"><button class="gp-ts-link" on:click={() => { seekTo(item.timestamp); resumeVideo() }}>{formatTimestamp(item.timestamp)}</button>{item.note}</span>
                </div>
              {/each}
            </div>
          </div>
        {/if}

        {#if usage}
          <p class="gp-sum-usage" class:low={usage.remaining <= 2}>
            {#if usage.remaining > 0}
              {usage.remaining} of {usage.limit} free {usage.limit === 1 ? 'summary' : 'summaries'} left this month
            {:else}
              That was your last free summary this month · resets on the 1st
            {/if}
          </p>
        {/if}
      {/if}
    </div>
  {/if}

  {#if copyLinkState !== 'idle'}
    <div class="gp-toast" class:error={copyLinkState === 'error'}>
      {copyLinkState === 'copied' ? '✓ Link copied to clipboard' : '✗ Could not copy'}
    </div>
  {/if}

  {#if toggleShortcut}
    <p class="gp-shortcut-tip">Tip: press <kbd>{toggleShortcut}</kbd> to open / close</p>
  {/if}

</aside>
{/if}

<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }

  /* ── Theme tokens ─────────────────────────────────────────────────────────
     Light values here; dark values are set once below (system dark + explicit dark). */
  .gp-sidebar, .gp-rail {
    --gp-bg:            #ffffff;
    --gp-surface:       #f7f7f5;
    --gp-surface-2:     #f1f1ee;
    --gp-border:        #ececea;
    --gp-border-strong: #dededa;
    --gp-text:          #1a1a18;
    --gp-text-2:        #55554f;
    --gp-muted:         #9a9a94;
    --gp-faint:         #c2c2bc;
    --gp-accent:        #3B6D11;
    --gp-accent-strong: #27500A;
    --gp-accent-soft:   #EAF3DE;
    --gp-accent-soft-2: #D6E8C0;
    --gp-accent-tint:   #F5F9EF;
    --gp-danger:        #C9502A;
    --gp-danger-soft:   #FDEEE8;
    --gp-warn:          #854F0B;
    --gp-warn-soft:     #FFF8E6;
    --gp-warn-border:   #F1E0B5;
    --gp-shadow:        0 12px 32px rgba(20,24,16,0.12), 0 2px 6px rgba(20,24,16,0.06);
    --gp-focus:         0 0 0 3px rgba(151,196,89,0.35);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    color: var(--gp-text);
    pointer-events: auto;   /* the host container is click-through */
  }
  @media (prefers-color-scheme: dark) {
    .gp-sidebar:not([data-theme="light"]), .gp-rail:not([data-theme="light"]) {
      --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
      --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
      --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e; --gp-faint: #56554f;
      --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30; --gp-accent-tint: #1b2419;
      --gp-danger: #E8775A; --gp-danger-soft: #2e1c16;
      --gp-warn: #E0A860; --gp-warn-soft: #262014; --gp-warn-border: #4a3d1f;
      --gp-shadow: 0 12px 32px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.3);
      --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
    }
  }
  .gp-sidebar:global([data-theme="dark"]), .gp-rail:global([data-theme="dark"]) {
    --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
    --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
    --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e; --gp-faint: #56554f;
    --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30; --gp-accent-tint: #1b2419;
    --gp-danger: #E8775A; --gp-danger-soft: #2e1c16;
    --gp-warn: #E0A860; --gp-warn-soft: #262014; --gp-warn-border: #4a3d1f;
    --gp-shadow: 0 12px 32px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.3);
    --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
  }

  .gp-sidebar button:focus-visible, .gp-rail button:focus-visible, .gp-pin-row:focus-visible {
    outline: none; box-shadow: var(--gp-focus);
  }
  .gp-logo { display: block; color: var(--gp-accent); }

  /* ── Collapsed rail ──────────────────────────────────────────────────────── */
  .gp-rail {
    position: fixed; top: 50%; right: 10px; transform: translateY(-50%);
    width: 52px; padding: 12px 0;
    display: flex; flex-direction: column; align-items: center; gap: 6px;
    background: var(--gp-bg);
    border: 1px solid var(--gp-border); border-radius: 18px;
    box-shadow: var(--gp-shadow);
    z-index: 2147483647;
    animation: gpFade 0.16s ease;
  }
  .gp-rail-logo { padding: 2px 0 8px; }
  .gp-rail-btn {
    position: relative; width: 38px; height: 38px;
    display: flex; align-items: center; justify-content: center;
    background: none; border: none; border-radius: 11px;
    color: var(--gp-text-2); cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }
  .gp-rail-btn:hover { background: var(--gp-surface); color: var(--gp-accent); }
  .gp-rail-btn.active { background: var(--gp-accent-soft); color: var(--gp-accent-strong); }
  .gp-rail-btn.active:hover { background: var(--gp-accent-soft-2); }
  .gp-rail-btn:disabled { opacity: 0.35; cursor: not-allowed; background: none; }
  .gp-rail-count {
    position: absolute; top: -3px; right: -4px;
    min-width: 17px; height: 17px; padding: 0 4px;
    display: flex; align-items: center; justify-content: center;
    font-size: 10px; font-weight: 700; line-height: 1;
    color: #fff; background: var(--gp-accent);
    border: 2px solid var(--gp-bg); border-radius: 99px;
  }
  .gp-rail-divider { width: 22px; height: 1px; background: var(--gp-border); margin: 4px 0; }

  /* ── Sidebar shell ───────────────────────────────────────────────────────── */
  .gp-sidebar {
    position: fixed; top: 12px; right: 12px; bottom: 12px; width: 300px;
    background: var(--gp-bg);
    border: 1px solid var(--gp-border); border-radius: 18px;
    box-shadow: var(--gp-shadow);
    display: flex; flex-direction: column; overflow: hidden;
    font-size: 13px;
    z-index: 2147483647;
    animation: gpSlideIn 0.18s ease;
  }
  @keyframes gpSlideIn { from { transform: translateX(24px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
  @keyframes gpFade { from { opacity: 0; } to { opacity: 1; } }

  /* Header */
  .gp-header { display: flex; align-items: center; gap: 8px; padding: 14px 14px 12px 16px; flex-shrink: 0; min-height: 56px; }
  .gp-brand { display: flex; flex-shrink: 0; }
  .gp-title { font-size: 15px; font-weight: 650; letter-spacing: -0.01em; color: var(--gp-text); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gp-title-brand { font-size: 17px; }
  .gp-badge { font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 99px; white-space: nowrap; }
  .gp-badge.paused { background: var(--gp-warn-soft); color: var(--gp-warn); }
  .gp-icon-btn {
    width: 32px; height: 32px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    background: none; border: none; border-radius: 9px;
    color: var(--gp-text-2); cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }
  .gp-icon-btn:hover { background: var(--gp-surface); color: var(--gp-accent); }
  .gp-chip-btn, .gp-danger-btn {
    display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0;
    font-family: inherit; font-weight: 500; font-size: 12px; line-height: 1;
    padding: 7px 11px; border-radius: 99px; cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .gp-chip-btn { background: var(--gp-bg); border: 1px solid var(--gp-border-strong); color: var(--gp-text-2); }
  .gp-chip-btn:hover { border-color: var(--gp-accent); color: var(--gp-accent); }
  .gp-danger-btn { background: var(--gp-bg); border: 1px solid var(--gp-border-strong); color: var(--gp-danger); }
  .gp-danger-btn:hover { background: var(--gp-danger-soft); border-color: var(--gp-danger); }

  .gp-ts-notice { font-size: 11px; color: var(--gp-warn); background: var(--gp-warn-soft); padding: 6px 16px; flex-shrink: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* Video title + progress (the primary context) */
  .gp-meta { padding: 2px 16px 12px; flex-shrink: 0; border-bottom: 1px solid var(--gp-border); }
  .gp-vtitle {
    font-size: 15px; font-weight: 650; line-height: 1.35; letter-spacing: -0.01em;
    color: var(--gp-text); margin-bottom: 10px;
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden; word-break: break-word;
  }
  .gp-bar { height: 3px; background: var(--gp-surface-2); border-radius: 99px; overflow: hidden; }

  /* "Pins · This video" — small section label under the title */
  .gp-tabs { display: flex; padding: 10px 16px 4px; flex-shrink: 0; }
  .gp-tab {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: 11.5px; font-weight: 600; color: var(--gp-muted);
  }
  .gp-tab svg { color: var(--gp-accent); }
  .gp-tab-count { font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 99px; background: var(--gp-accent-soft); color: var(--gp-accent-strong); margin-left: 2px; }
  .gp-bar-fill { height: 100%; background: var(--gp-accent); border-radius: 99px; opacity: 0.75; transition: width 1s linear; }

  /* Empty state */
  .gp-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px; }
  .gp-empty-icon { width: 52px; height: 52px; border-radius: 16px; display: flex; align-items: center; justify-content: center; background: var(--gp-accent-soft); color: var(--gp-accent); margin-bottom: 4px; }
  .gp-empty-title { font-size: 14px; font-weight: 600; color: var(--gp-text); }
  .gp-empty-text { font-size: 12.5px; color: var(--gp-muted); text-align: center; line-height: 1.5; }
  kbd { font-family: inherit; font-size: 11px; font-weight: 600; color: var(--gp-text-2); background: var(--gp-surface); border: 1px solid var(--gp-border-strong); border-bottom-width: 2px; border-radius: 6px; padding: 1px 6px; }

  /* Search */
  .gp-search { position: relative; padding: 4px 14px 6px; flex-shrink: 0; }
  .gp-search-icon { position: absolute; left: 26px; top: 50%; transform: translateY(-50%); margin-top: -1px; color: var(--gp-muted); pointer-events: none; }
  .gp-search-input {
    width: 100%; height: 36px; padding: 0 12px 0 34px;
    font: inherit; font-size: 13px; color: var(--gp-text);
    background: var(--gp-surface); border: 1px solid var(--gp-border); border-radius: 10px;
    outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  .gp-search-input::placeholder { color: var(--gp-muted); }
  .gp-search-input:focus { background: var(--gp-bg); border-color: var(--gp-accent); box-shadow: var(--gp-focus); }
  .gp-search-empty { font-size: 13px; color: var(--gp-muted); text-align: center; padding: 32px 16px; }

  /* Pin list */
  .gp-notes {
    flex: 1; overflow-y: auto; padding: 2px 0 6px;
    scrollbar-width: thin; scrollbar-color: var(--gp-border-strong) transparent;
  }
  .gp-notes::-webkit-scrollbar { width: 6px; }
  .gp-notes::-webkit-scrollbar-thumb { background: var(--gp-border-strong); border-radius: 99px; }
  .gp-notes::-webkit-scrollbar-track { background: transparent; }
  .gp-note-row {
    display: flex; align-items: center; gap: 12px;
    margin: 0 8px; padding: 9px 8px;
    border-radius: 10px; cursor: default; position: relative;
    transition: background 0.12s ease;
  }
  /* Straight divider drawn separately, so the row's rounded hover corners don't bend it */
  .gp-note-row::after {
    content: ''; position: absolute; left: 8px; right: 8px; bottom: 0;
    height: 1px; background: var(--gp-border);
  }
  .gp-note-row:last-child::after, .gp-note-row:hover::after { display: none; }
  .gp-note-row:hover { background: var(--gp-surface) !important; }
  .gp-note-row:hover .gp-note-actions { opacity: 1 !important; visibility: visible !important; }
  .gp-ts {
    min-width: 48px; text-align: center;
    font-size: 12px; font-weight: 650; font-variant-numeric: tabular-nums;
    padding: 5px 8px; border-radius: 9px;
    background: var(--gp-accent-soft); color: var(--gp-accent-strong);
    white-space: nowrap; flex-shrink: 0;
  }
  .gp-note-text { font-size: 13.5px; color: var(--gp-text); line-height: 1.4; flex: 1; word-break: break-word; }
  .gp-note-actions { display: flex !important; gap: 2px; opacity: 0 !important; visibility: hidden !important; flex-shrink: 0; transition: opacity 0.12s ease; }
  .gp-action {
    width: 26px !important; height: 26px !important;
    display: flex !important; align-items: center !important; justify-content: center !important;
    background: none !important; border: none !important; border-radius: 7px !important;
    color: var(--gp-muted) !important; cursor: pointer !important; padding: 0 !important;
  }
  .gp-action:hover { color: var(--gp-accent) !important; background: var(--gp-accent-soft) !important; }
  .gp-action.del:hover { color: var(--gp-danger) !important; background: var(--gp-danger-soft) !important; }

  /* Footer: pin bar + actions */
  .gp-footer { padding: 12px 14px 10px; border-top: 1px solid var(--gp-border); flex-shrink: 0; }
  .gp-pin-row {
    display: flex; align-items: center; gap: 10px;
    padding: 6px 8px 6px 6px;
    background: var(--gp-bg); border: 1px solid var(--gp-border-strong); border-radius: 13px;
    cursor: pointer; transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .gp-pin-row:hover { border-color: var(--gp-accent); }
  .gp-pin-row.disabled { opacity: 0.45; cursor: not-allowed; }
  .gp-pin-row.disabled:hover { border-color: var(--gp-border-strong); }
  .gp-pin-plus { width: 32px; height: 32px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border-radius: 9px; background: var(--gp-accent-soft); color: var(--gp-accent-strong); }
  .gp-pin-placeholder { font-size: 13.5px; color: var(--gp-muted); flex: 1; }
  .gp-footer-btns { display: flex; gap: 8px; margin-top: 10px; }
  .gp-btn {
    flex: 1; height: 34px; padding: 0 12px;
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    font-family: inherit; font-weight: 500; font-size: 12.5px; line-height: 1;
    background: var(--gp-bg); color: var(--gp-text-2);
    border: 1px solid var(--gp-border-strong); border-radius: 10px;
    cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .gp-btn:hover { border-color: var(--gp-accent); color: var(--gp-accent-strong); }
  .gp-btn.primary { background: var(--gp-accent-soft); border-color: var(--gp-accent-soft-2); color: var(--gp-accent-strong); font-weight: 600; }
  .gp-btn.primary:hover { background: var(--gp-accent-soft-2); border-color: var(--gp-accent-soft-2); }
  .gp-btn.disabled, .gp-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .gp-btn.disabled:hover { border-color: var(--gp-border-strong) !important; color: var(--gp-text-2) !important; }
  .gp-unlock-hint, .gp-saved-sum-line { font-size: 11.5px; color: var(--gp-muted); text-align: center; margin-top: 8px; }
  .gp-saved-sum-toggle { background: none; border: none; padding: 0; font: inherit; font-weight: 550; color: var(--gp-accent); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
  .gp-saved-sum-toggle:hover { color: var(--gp-accent-strong); }
  .gp-limit-msg { font-size: 11.5px; text-align: center; padding: 6px 10px; border-radius: 9px; margin-top: 8px; }
  .gp-limit-msg.warn  { background: var(--gp-warn-soft); color: var(--gp-warn); }
  .gp-limit-msg.error { background: var(--gp-danger-soft); color: var(--gp-danger); }

  .gp-shortcut-tip { font-size: 11px; color: var(--gp-muted); text-align: center; padding: 2px 14px 12px; flex-shrink: 0; }
  .gp-shortcut-tip kbd { font-size: 10.5px; }

  /* Compose / edit / summary screens */
  .gp-screen { flex: 1; padding: 4px 16px 14px; display: flex; flex-direction: column; overflow-y: auto; }
  .gp-back { align-self: flex-start; display: inline-flex; align-items: center; gap: 4px; background: none; border: none; cursor: pointer; font: inherit; font-size: 12px; color: var(--gp-muted); padding: 4px 0; margin-bottom: 10px; }
  .gp-back:hover { color: var(--gp-accent); }
  .gp-ts-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .gp-screen-context { font-size: 12px; color: var(--gp-muted); flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .gp-jump-btn { font-family: inherit; font-weight: 500; font-size: 11.5px; line-height: 1; padding: 6px 10px; border: 1px solid var(--gp-accent-soft-2); border-radius: 99px; background: var(--gp-accent-soft); color: var(--gp-accent-strong); cursor: pointer; white-space: nowrap; }
  .gp-jump-btn:hover { background: var(--gp-accent-soft-2); }
  .gp-textarea {
    width: 100%; padding: 10px 12px; margin-bottom: 4px;
    font: inherit; font-size: 13.5px; line-height: 1.5; color: var(--gp-text);
    background: var(--gp-bg); border: 1px solid var(--gp-accent); border-radius: 12px;
    resize: none; outline: none; box-shadow: var(--gp-focus);
  }
  .gp-textarea::placeholder { color: var(--gp-muted); }
  .gp-char-hint { font-size: 11px; color: var(--gp-muted); text-align: right; margin-bottom: 12px; }
  .gp-screen-btns { display: flex; gap: 8px; }

  /* Summary */
  .gp-sum-meta { font-size: 11.5px; color: var(--gp-muted); margin-bottom: 14px; }
  .gp-sum-spark { color: var(--gp-accent); }
  .gp-sum-section { margin-bottom: 16px; }
  .gp-sum-label { font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; color: var(--gp-accent); margin-bottom: 8px; }
  .gp-sum-text { font-size: 13.5px; color: var(--gp-text-2); line-height: 1.55; }
  .gp-sum-overview { background: var(--gp-accent-tint); border: 1px solid var(--gp-accent-soft-2); border-left: 3px solid var(--gp-accent); border-radius: 10px; padding: 10px 12px; }
  .gp-sum-overview .gp-sum-text { color: var(--gp-text); }
  .gp-sum-item { display: flex; gap: 9px; margin-bottom: 7px; }
  .gp-sum-bullet { width: 6px; height: 6px; border-radius: 50%; background: var(--gp-accent); opacity: 0.7; flex-shrink: 0; margin-top: 8px; }
  .gp-sum-revisit { background: var(--gp-warn-soft); border: 1px solid var(--gp-warn-border); border-radius: 10px; padding: 9px 11px 3px; }
  .gp-ts-link { background: var(--gp-accent-soft); color: var(--gp-accent-strong); font-family: inherit; font-weight: 650; font-size: 11.5px; line-height: 1.4; font-variant-numeric: tabular-nums; padding: 2px 7px; border-radius: 7px; border: none; cursor: pointer; margin-right: 6px; }
  .gp-ts-link:hover { background: var(--gp-accent-soft-2); }
  .gp-sum-usage { font-size: 11.5px; color: var(--gp-muted); text-align: center; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--gp-border); }
  .gp-sum-usage.low { color: var(--gp-warn); }

  /* Loading / errors */
  .gp-loading { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: var(--gp-muted); font-size: 13px; }
  .gp-spinner { width: 22px; height: 22px; border: 2.5px solid var(--gp-accent-soft); border-top-color: var(--gp-accent); border-radius: 50%; animation: gpSpin 0.7s linear infinite; }
  @keyframes gpSpin { to { transform: rotate(360deg); } }
  .gp-error {
    display: flex; flex-direction: column; gap: 10px;
    padding: 14px; border-radius: 12px;
    background: var(--gp-danger-soft); color: var(--gp-danger);
    font-size: 13px; line-height: 1.5;
  }
  .gp-error .gp-btn { flex: none; align-self: flex-start; }
  .gp-error.notice { background: var(--gp-surface); color: var(--gp-text); border: 1px solid var(--gp-border); }
  .gp-notice-title { font-weight: 600; }
  .gp-inline-link { background: none; border: none; padding: 0; font: inherit; color: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; font-weight: 600; }
  .gp-error-hint { font-size: 12px; color: var(--gp-text-2); line-height: 1.5; }
  .gp-error-hint .gp-inline-link { color: var(--gp-accent); }

  /* Toast */
  .gp-toast { position: absolute; bottom: 72px; left: 14px; right: 14px; background: var(--gp-text); color: var(--gp-bg); font-size: 12px; padding: 8px 12px; border-radius: 10px; text-align: center; animation: gpToast 0.15s ease; z-index: 1; }
  .gp-toast.error { background: var(--gp-danger); color: #fff; }
  @keyframes gpToast { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
</style>