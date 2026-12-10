<script lang="ts">
  import { onMount } from 'svelte'
  import type { Session } from '$types/index'
  import { PLATFORM_LABEL, PLATFORM_COLOR, formatTimestamp } from '$lib/video'
  import { downloadMarkdown } from '$lib/export'
  import { DEFAULT_DOMAINS } from '$lib/storage'

  let sessions:   Session[] = []
  let query       = ''
  let expandedId: string | null = null
  let loading     = true
  let copiedId:   string | null = null  // tracks which session link was just copied

  let needsReload   = false
  let isAllowedSite = false
  let currentHost   = ''
  let isFileUrl     = false
  let theme: 'auto' | 'light' | 'dark' = 'auto'
  let popupEl: HTMLElement

  $: isCustomDomain = isAllowedSite && !!currentHost && !DEFAULT_DOMAINS.some(
    d => currentHost === d || currentHost.endsWith('.' + d)
  )

  $: if (popupEl) {
    if (theme === 'dark') popupEl.setAttribute('data-theme', 'dark')
    else if (theme === 'light') popupEl.setAttribute('data-theme', 'light')
    else popupEl.removeAttribute('data-theme')
  }

  onMount(async () => {
    let tab
    try {
      ;[tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      isFileUrl = !!tab?.url?.startsWith('file://')
      // file:// without file access never gets the content script — reloading won't help
      if (tab?.id && tab.url && !isFileUrl && !tab.url.startsWith('chrome://') && !tab.url.startsWith('chrome-extension://')) {
        try { await chrome.tabs.sendMessage(tab.id, { type: 'PING' }) }
        catch { needsReload = true }
      }
    } catch { /* ignore */ }

    const settingsRes = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })
    if (settingsRes.ok) {
      theme = settingsRes.data.theme ?? 'auto'

      if (tab?.url && !tab.url.startsWith('chrome://')) {
        currentHost = new URL(tab.url).hostname.replace('www.', '')
        const domains: string[] = settingsRes.data.allowedDomains ?? []
        isAllowedSite = domains.some(
          d => currentHost === d || currentHost.endsWith('.' + d)
        )
      }
    }

        // Purge 0-pin sessions from storage immediately
    await chrome.runtime.sendMessage({ type: 'PURGE_EMPTY_SESSIONS' })

    const res = await chrome.runtime.sendMessage({ type: 'GET_ALL_SESSIONS' })
    if (res.ok) {
      const all = Object.values(res.data as Record<string, Session>)
      // FIX: deduplicate by URL — keep the one with most pins
      const byUrl = new Map<string, Session>()
      for (const s of all) {
        const existing = byUrl.get(s.videoUrl)
        if (!existing || s.pins.length > existing.pins.length) {
          byUrl.set(s.videoUrl, s)
        }
      }
      sessions = Array.from(byUrl.values())
        .filter(s => s.pins.length > 0)  // hide empty sessions
        .sort((a, b) => b.updatedAt - a.updatedAt)
    }

    loading = false
  })

  $: totalPins      = sessions.reduce((n, s) => n + s.pins.length, 0)
  $: totalPlatforms = new Set(sessions.map(s => s.platform)).size

  interface SearchHit { session: Session; pinText: string; timestamp: number }
  $: searchHits = query.trim().length < 2
    ? []
    : sessions.flatMap(s =>
        s.pins
          .filter(p => p.text.toLowerCase().includes(query.toLowerCase()))
          .map(p => ({ session: s, pinText: p.text, timestamp: p.timestamp }))
      ) as SearchHit[]

  function highlight(text: string, q: string): string {
    if (!q) return text
    const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')
    return text.replace(re, '<mark>$1</mark>')
  }

  function relativeTime(ts: number): string {
    const diff = Date.now() - ts
    const d    = Math.floor(diff / 86400000)
    if (d === 0) return 'today'
    if (d === 1) return 'yesterday'
    return `${d}d ago`
  }

  function toggleExpand(id: string) {
    expandedId = expandedId === id ? null : id
  }

  function openSettings() { chrome.runtime.openOptionsPage() }

  function openFeedback() {
    window.open('mailto:hello@umbrova.com?subject=Grovepin Feedback')
  }

  async function deleteSession(session: Session) {
    await chrome.runtime.sendMessage({ type: 'DELETE_SESSION', payload: { sessionId: session.id } })
    sessions = sessions.filter(s => s.id !== session.id)
    if (expandedId === session.id) expandedId = null
  }

  async function copyLink(session: Session) {
    try {
      await navigator.clipboard.writeText(session.videoUrl)
      copiedId = session.id
      setTimeout(() => { if (copiedId === session.id) copiedId = null }, 2500)
    } catch { /* silent fail */ }
  }

  async function enableOnThisSite() {
    if (!currentHost) return
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })
    const current: string[] = res.data.allowedDomains ?? []
    if (!current.includes(currentHost)) {
      await chrome.runtime.sendMessage({
        type: 'SAVE_SETTINGS',
        payload: { settings: { allowedDomains: [...current, currentHost] } }
      })
    }
    isAllowedSite = true
    needsReload = true
  }

  async function disableOnThisSite() {
    if (!currentHost) return
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })
    const current: string[] = res.data.allowedDomains ?? []
    await chrome.runtime.sendMessage({
      type: 'SAVE_SETTINGS',
      payload: { settings: { allowedDomains: current.filter((d: string) => d !== currentHost) } }
    })
    isAllowedSite = false
    needsReload = true
  }
</script>

<div class="popup" bind:this={popupEl}>

  <header>
    <!-- Logo drawn in currentColor so themes only need to set `color` -->
    <svg class="logo" width="24" height="24" viewBox="0 0 32 32" fill="none" aria-hidden="true">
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
    <span class="title">Grovepin</span>
    <button class="icon-btn" on:click={openSettings} aria-label="Settings" title="Settings">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
    </button>
  </header>

  {#if needsReload}
  <div class="reload-banner">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
    Reload this tab to activate Grovepin
    <button class="reload-btn" on:click={() => { chrome.tabs.reload(); window.close() }}>Reload</button>
  </div>
  {/if}

  {#if isFileUrl}
  <div class="file-url-banner">
    🎬 To use Grovepin on local video files, go to chrome://extensions → Grovepin → Details → turn on <strong>Allow access to file URLs</strong>.
  </div>
  {:else if !isAllowedSite && currentHost && !needsReload}
  <div class="not-allowed-banner">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
         stroke="currentColor" stroke-width="2">
      <circle cx="12" cy="12" r="10"/>
      <line x1="12" y1="8" x2="12" y2="12"/>
      <line x1="12" y1="16" x2="12.01" y2="16"/>
    </svg>
    Not enabled on this site.
    <button class="enable-btn" on:click={enableOnThisSite}>Enable here</button>
  </div>
  {/if}

  {#if isCustomDomain && !needsReload && !isFileUrl}
  <div class="site-enabled-banner">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
         stroke="currentColor" stroke-width="2">
      <polyline points="20 6 9 17 4 12"/>
    </svg>
    Enabled on this site.
    <button class="disable-btn" on:click={disableOnThisSite}>Disable</button>
  </div>
  {/if}

  {#if sessions.length > 0}
  <div class="stats-bar">
    <span class="stat"><span class="dot" style="background:#D85A30"></span>{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span>
    <span class="stat"><span class="dot" style="background:#1D9E75"></span>{totalPins} {totalPins === 1 ? 'pin' : 'pins'}</span>
    <span class="stat"><span class="dot" style="background:#7F77DD"></span>{totalPlatforms} {totalPlatforms === 1 ? 'platform' : 'platforms'}</span>
  </div>
  {/if}

  <div class="search-wrap">
    <div class="search-row" class:active={query.length > 0}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="text" placeholder="Search notes and sessions…" bind:value={query} class="search-input" aria-label="Search notes and sessions"/>
      {#if query}
        <button class="clear-btn" on:click={() => query = ''} aria-label="Clear">×</button>
      {/if}
    </div>
  </div>

  <!-- FIX: scrollable content area with max-height -->
  <div class="content">

    {#if loading}
      <div class="empty"><p class="muted">Loading…</p></div>

    {:else if query.trim().length >= 2}
      <p class="section-label">{searchHits.length} match{searchHits.length !== 1 ? 'es' : ''}</p>
      {#if searchHits.length === 0}
        <div class="empty"><p class="muted">No notes match "{query}"</p></div>
      {:else}
        {#each searchHits as hit}
          <div class="result-row">
            <div class="dot small" style="background:{PLATFORM_COLOR[hit.session.platform]}"></div>
            <div class="result-info">
              <p class="result-context">{hit.session.videoTitle} · <strong>{formatTimestamp(hit.timestamp)}</strong></p>
              <p class="result-text">{@html highlight(hit.pinText, query)}</p>
            </div>
          </div>
        {/each}
      {/if}

    {:else if sessions.length === 0}
      <div class="empty">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" class="empty-icon"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>
        <p class="empty-text">Your grove is empty.<br>Open any video and press <kbd>N</kbd> to pin your first moment.</p>
        <button class="close-btn" on:click={() => window.close()}>Close</button>
      </div>

    {:else}
      <p class="section-label">Recent sessions</p>
      {#each sessions as session (session.id)}
        <button class="session-row" on:click={() => toggleExpand(session.id)}>
          <div class="session-top">
            <div class="dot" style="background:{PLATFORM_COLOR[session.platform]}"></div>
            <div class="session-info">
              <p class="session-title">{session.videoTitle}</p>
              <div class="session-meta">
                <span class="platform">{PLATFORM_LABEL[session.platform]}</span>
                <span class="pin-count">{session.pins.length} {session.pins.length === 1 ? 'pin' : 'pins'}</span>
                <span class="time">{relativeTime(session.updatedAt)}</span>
              </div>
            </div>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="chevron" class:open={expandedId === session.id}>
              <polyline points="9 6 15 12 9 18"/>
            </svg>
          </div>
        </button>

        {#if expandedId === session.id}
          <div class="expanded">
            {#each session.pins.slice(0, 3) as pin}
              <div class="exp-pin">
                <span class="exp-ts">{formatTimestamp(pin.timestamp)}</span>
                <span class="exp-text">{pin.text}</span>
              </div>
            {/each}
            {#if session.pins.length > 3}
              <p class="exp-more">+ {session.pins.length - 3} more pins</p>
            {/if}
            <div class="exp-actions">
              <!-- FIX: copy link with visual feedback -->
              <button class="action-btn" class:copied={copiedId === session.id} on:click|stopPropagation={() => copyLink(session)}>
                {#if copiedId === session.id}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                  Copied!
                {:else}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                  Copy link
                {/if}
              </button>
              <!-- No AI summary passed here — summary only lives in sidebar component state, not in stored sessions -->
              <button class="action-btn primary" on:click|stopPropagation={() => downloadMarkdown(session)}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                Export
              </button>
              <button class="action-btn danger" on:click|stopPropagation={() => deleteSession(session)}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                Delete
              </button>
            </div>
          </div>
        {/if}
      {/each}

      {#if sessions.length > 4}
        <div class="view-all"><span>View all {sessions.length} sessions →</span></div>
      {/if}
    {/if}

  </div>

  <!-- Footer -->
  <footer>
    <span class="copyright">© 2026 Umbrova</span>
    <div class="footer-icons">
      <a
        href="https://grovepin.umbrova.com"
        target="_blank"
        rel="noopener"
        class="footer-icon-btn"
        title="grovepin.umbrova.com"
        aria-label="Visit Grovepin website"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="1.7">
          <circle cx="12" cy="12" r="10"/>
          <line x1="2" y1="12" x2="22" y2="12"/>
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10
                   15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
        </svg>
      </a>
      <button
        class="footer-icon-btn"
        on:click={openFeedback}
        title="Send feedback to hello@umbrova.com"
        aria-label="Send feedback"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="1.7">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
          <polyline points="22,6 12,13 2,6"/>
        </svg>
      </button>
    </div>
  </footer>
</div>

<style>
  :global(body) { margin: 0; }

  /* ── Theme tokens (same palette as the sidebar) ──────────────────────────── */
  .popup {
    --gp-bg: #ffffff; --gp-surface: #f7f7f5; --gp-surface-2: #f1f1ee;
    --gp-border: #ececea; --gp-border-strong: #dededa;
    --gp-text: #1a1a18; --gp-text-2: #55554f; --gp-muted: #9a9a94; --gp-faint: #c2c2bc;
    --gp-accent: #3B6D11; --gp-accent-strong: #27500A; --gp-accent-soft: #EAF3DE; --gp-accent-soft-2: #D6E8C0;
    --gp-danger: #C9502A; --gp-danger-soft: #FDEEE8; --gp-danger-border: #F2C6B5;
    --gp-warn: #854F0B; --gp-warn-soft: #FFF8E6; --gp-warn-border: #F1E0B5;
    --gp-focus: 0 0 0 3px rgba(151,196,89,0.35);
  }
  @media (prefers-color-scheme: dark) {
    .popup:not([data-theme="light"]) {
      --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
      --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
      --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e; --gp-faint: #56554f;
      --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30;
      --gp-danger: #E8775A; --gp-danger-soft: #2e1c16; --gp-danger-border: #5a3022;
      --gp-warn: #E0A860; --gp-warn-soft: #262014; --gp-warn-border: #4a3d1f;
      --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
    }
  }
  .popup:global([data-theme="dark"]) {
    --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
    --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
    --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e; --gp-faint: #56554f;
    --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30;
    --gp-danger: #E8775A; --gp-danger-soft: #2e1c16; --gp-danger-border: #5a3022;
    --gp-warn: #E0A860; --gp-warn-soft: #262014; --gp-warn-border: #4a3d1f;
    --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
  }

  .popup {
    width: 340px; max-height: 560px;
    display: flex; flex-direction: column;
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    font-size: 13px; color: var(--gp-text); background: var(--gp-bg);
  }
  .popup button:focus-visible, .popup a:focus-visible { outline: none; box-shadow: var(--gp-focus); }

  /* Header */
  header { display: flex; align-items: center; gap: 10px; padding: 16px 14px 12px 18px; flex-shrink: 0; }
  .logo { display: block; flex-shrink: 0; color: var(--gp-accent); }
  .title { font-size: 18px; font-weight: 650; letter-spacing: -0.01em; color: var(--gp-text); flex: 1; }
  .icon-btn { width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; background: none; border: none; border-radius: 10px; color: var(--gp-text-2); cursor: pointer; transition: background 0.15s ease, color 0.15s ease; }
  .icon-btn:hover { background: var(--gp-surface); color: var(--gp-accent); }

  /* Banners */
  .reload-banner, .not-allowed-banner, .site-enabled-banner, .file-url-banner {
    display: flex; align-items: center; gap: 8px; flex-shrink: 0;
    margin: 0 14px 10px; padding: 9px 12px; border-radius: 11px;
    font-size: 12px; line-height: 1.45;
  }
  .reload-banner { background: var(--gp-warn-soft); color: var(--gp-warn); border: 1px solid var(--gp-warn-border); }
  .not-allowed-banner, .file-url-banner { background: var(--gp-accent-soft); color: var(--gp-accent-strong); border: 1px solid var(--gp-accent-soft-2); }
  .file-url-banner { display: block; }
  .file-url-banner strong { font-weight: 650; }
  .site-enabled-banner { background: var(--gp-surface); color: var(--gp-text-2); border: 1px solid var(--gp-border); }
  .reload-btn, .enable-btn, .disable-btn {
    margin-left: auto; white-space: nowrap; cursor: pointer;
    font-family: inherit; font-size: 12px; font-weight: 600;
    padding: 5px 11px; border-radius: 99px; background: var(--gp-bg);
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .reload-btn { border: 1px solid var(--gp-warn-border); color: var(--gp-warn); }
  .reload-btn:hover { background: var(--gp-warn-soft); border-color: var(--gp-warn); }
  .enable-btn { border: 1px solid var(--gp-accent-soft-2); color: var(--gp-accent-strong); }
  .enable-btn:hover { border-color: var(--gp-accent); }
  .disable-btn { border: 1px solid var(--gp-border-strong); color: var(--gp-text-2); }
  .disable-btn:hover { border-color: var(--gp-danger); color: var(--gp-danger); background: var(--gp-danger-soft); }

  /* Stats */
  .stats-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; margin: 0 14px 10px; padding: 9px 14px; background: var(--gp-surface); border-radius: 12px; }
  .stat { display: flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--gp-text-2); white-space: nowrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
  .dot.small { width: 7px; height: 7px; margin-top: 5px; }

  /* Search */
  .search-wrap { padding: 0 14px 6px; flex-shrink: 0; }
  .search-row { display: flex; align-items: center; gap: 9px; height: 38px; padding: 0 12px; background: var(--gp-bg); border: 1px solid var(--gp-border-strong); border-radius: 11px; color: var(--gp-muted); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
  .search-row:focus-within, .search-row.active { border-color: var(--gp-accent); box-shadow: var(--gp-focus); color: var(--gp-accent); }
  .search-input { flex: 1; min-width: 0; font: inherit; font-size: 13px; color: var(--gp-text); background: transparent; border: none; outline: none; }
  .search-input::placeholder { color: var(--gp-muted); }
  .clear-btn { width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; background: var(--gp-surface-2); border: none; border-radius: 50%; color: var(--gp-text-2); font-size: 14px; line-height: 1; cursor: pointer; padding: 0; }

  /* Scrollable content */
  .content { overflow-y: auto; flex: 1; max-height: 380px; padding-bottom: 4px; }
  .section-label { font-size: 11px; font-weight: 650; color: var(--gp-muted); text-transform: uppercase; letter-spacing: 0.07em; padding: 12px 18px 4px; }

  /* Sessions */
  .session-row { display: block; width: calc(100% - 16px); margin: 0 8px; padding: 11px 10px; cursor: pointer; border: none; border-bottom: 1px solid var(--gp-border); border-radius: 0; background: transparent; text-align: left; font-family: inherit; color: inherit; transition: background 0.12s ease; }
  .session-row:hover { background: var(--gp-surface); border-radius: 11px; border-bottom-color: transparent; }
  .session-top { display: flex; align-items: center; gap: 11px; }
  .session-info { flex: 1; min-width: 0; }
  .session-title { font-size: 13.5px; font-weight: 600; line-height: 1.35; color: var(--gp-text); margin-bottom: 5px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
  .session-meta { display: flex; align-items: center; gap: 7px; }
  .platform { font-size: 12px; color: var(--gp-muted); }
  .pin-count { font-size: 11.5px; font-weight: 650; padding: 2px 8px; border-radius: 99px; background: var(--gp-accent-soft); color: var(--gp-accent-strong); }
  .time { font-size: 12px; color: var(--gp-muted); margin-left: auto; }
  .chevron { color: var(--gp-faint); flex-shrink: 0; transition: transform 0.15s ease, color 0.15s ease; }
  .session-row:hover .chevron { color: var(--gp-text-2); }
  .chevron.open { transform: rotate(90deg); color: var(--gp-accent); }

  .expanded { margin: 2px 8px 6px; padding: 10px 12px 12px 30px; background: var(--gp-surface); border-radius: 11px; }
  .exp-pin { display: flex; align-items: flex-start; gap: 9px; padding: 3px 0; }
  .exp-ts { font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums; padding: 2px 7px; border-radius: 7px; background: var(--gp-accent-soft); color: var(--gp-accent-strong); flex-shrink: 0; white-space: nowrap; }
  .exp-text { font-size: 12.5px; color: var(--gp-text-2); line-height: 1.45; }
  .exp-more { font-size: 11.5px; color: var(--gp-muted); padding: 4px 0 0; }
  .exp-actions { display: flex; gap: 6px; margin-top: 10px; }
  .action-btn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 30px; font-family: inherit; font-size: 12px; font-weight: 500; border: 1px solid var(--gp-border-strong); border-radius: 9px; background: var(--gp-bg); color: var(--gp-text-2); cursor: pointer; transition: all 0.15s ease; }
  .action-btn:hover { border-color: var(--gp-accent); color: var(--gp-accent-strong); }
  .action-btn.primary, .action-btn.copied { background: var(--gp-accent-soft); border-color: var(--gp-accent-soft-2); color: var(--gp-accent-strong); font-weight: 600; }
  .action-btn.primary:hover { background: var(--gp-accent-soft-2); }
  .action-btn.danger { color: var(--gp-danger); border-color: var(--gp-danger-border); }
  .action-btn.danger:hover { border-color: var(--gp-danger); background: var(--gp-danger-soft); color: var(--gp-danger); }

  /* Search results */
  .result-row { display: flex; align-items: flex-start; gap: 10px; margin: 0 8px; padding: 10px; border-bottom: 1px solid var(--gp-border); }
  .result-row:hover { background: var(--gp-surface); border-radius: 11px; border-bottom-color: transparent; }
  .result-info { flex: 1; min-width: 0; }
  .result-context { font-size: 11.5px; color: var(--gp-muted); margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .result-context strong { color: var(--gp-accent-strong); font-weight: 650; }
  .result-text { font-size: 13px; color: var(--gp-text); line-height: 1.45; }
  .result-text :global(mark) { background: var(--gp-accent-soft-2); color: var(--gp-accent-strong); border-radius: 4px; padding: 0 2px; }

  /* Empty / loading */
  .empty { padding: 32px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; }
  .empty-icon { color: var(--gp-accent); background: var(--gp-accent-soft); border-radius: 16px; padding: 13px; width: 52px; height: 52px; }
  .empty-text { font-size: 13px; color: var(--gp-muted); line-height: 1.55; }
  .empty-text :global(kbd) { font-family: inherit; font-size: 11px; font-weight: 600; color: var(--gp-text-2); background: var(--gp-surface); border: 1px solid var(--gp-border-strong); border-bottom-width: 2px; border-radius: 6px; padding: 1px 6px; }
  .muted { font-size: 13px; color: var(--gp-muted); padding: 20px 0; }
  .close-btn { font-family: inherit; font-size: 12px; padding: 6px 14px; border: 1px solid var(--gp-border-strong); border-radius: 99px; background: var(--gp-bg); color: var(--gp-text-2); cursor: pointer; }
  .close-btn:hover { border-color: var(--gp-accent); color: var(--gp-accent-strong); }
  .view-all { padding: 10px 14px 4px; text-align: center; font-size: 12px; color: var(--gp-muted); }

  /* Footer */
  footer { display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; padding: 10px 14px 10px 18px; border-top: 1px solid var(--gp-border); }
  .copyright { font-size: 12px; color: var(--gp-muted); }
  .footer-icons { display: flex; align-items: center; gap: 2px; }
  .footer-icon-btn { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; background: none; border: none; border-radius: 9px; color: var(--gp-text-2); cursor: pointer; text-decoration: none; transition: background 0.15s ease, color 0.15s ease; }
  .footer-icon-btn:hover { background: var(--gp-accent-soft); color: var(--gp-accent); }
</style>