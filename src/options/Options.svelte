<script lang="ts">
  import { onMount } from 'svelte'
  import type { UserSettings } from '$types/index'
  import type { UsageInfo } from '$lib/ai/types'
  import { isAnthropicKeyFormat, verifyAnthropicKey, type KeyCheck } from '$lib/ai/providers/anthropic'
  import { getToggleShortcut } from '$lib/shortcut'

  const SHORTCUTS_URL = 'chrome://extensions/shortcuts'
  let toggleShortcut = ''
  let shortcutLoaded = false

  // Chrome blocks plain navigation to chrome:// URLs from extension pages, so open it via the tabs API
  function openShortcutsPage(e: MouseEvent) {
    e.preventDefault()
    chrome.tabs.create({ url: SHORTCUTS_URL })
  }

  let settings: UserSettings = {
    theme:              'auto',
    pinShortcut:        'n',
    summariseThreshold: 7,
    allowedDomains:     [],
    aiProvider:         'worker',
    anthropicApiKey:    '',
  }
  let saved  = false
  let saving = false
  let usage: UsageInfo | null = null   // free summaries left (default provider only)

  onMount(async () => {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })
    if (res.ok) settings = { ...settings, ...res.data }
    loadUsage()
  })

  onMount(async () => {
    toggleShortcut = await getToggleShortcut()
    shortcutLoaded = true
  })

  // Asks the Worker for this month's count; the background returns null when the saved provider is the user's own key
  function loadUsage() {
    chrome.runtime.sendMessage({ type: 'GET_USAGE' })
      .then(res => { usage = res?.ok ? res.data : null })
      .catch(() => { usage = null })
  }

  // ─── Theme (preview follows the dropdown before saving) ─────────────────────
  let pageEl: HTMLElement
  $: if (pageEl) {
    if (settings.theme === 'dark') pageEl.setAttribute('data-theme', 'dark')
    else if (settings.theme === 'light') pageEl.setAttribute('data-theme', 'light')
    else pageEl.removeAttribute('data-theme')
  }

  // ─── AI provider (BYOK) ──────────────────────────────────────────────────────
  $: usingOwnKey  = settings.aiProvider === 'anthropic'
  $: keyMissing   = usingOwnKey && !settings.anthropicApiKey?.trim()
  $: keyFormatBad = usingOwnKey && !keyMissing && !isAnthropicKeyFormat(settings.anthropicApiKey!.trim())

  // Result of the live check on the last Save; cleared when the key or provider changes
  let keyCheck: KeyCheck | null = null
  let checkedKey = ''
  $: if (keyCheck && (!usingOwnKey || settings.anthropicApiKey?.trim() !== checkedKey)) keyCheck = null

  // ─── Stay in the loop (email capture) ───────────────────────────────────────
  // Formspree form endpoint (form ID: meakeapp)
  const FORMSPREE_URL     = 'https://formspree.io/f/meakeapp'
  const EMAIL_CAPTURE_KEY = 'emailCapture'
  const EMAIL_RE          = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

  interface EmailCapture { email: string; note: string; submittedAt: number; sent: boolean }

  let captureEmail   = ''
  let captureNote    = ''
  let captureError   = ''                                  // inline validation
  let captureStatus: 'idle' | 'sending' | 'sent' | 'saved-locally' = 'idle'
  let captureLocked  = false                               // disables the form once submitted
  let captureExisted = false                               // already submitted in an earlier visit

  onMount(async () => {
    const stored = (await chrome.storage.local.get(EMAIL_CAPTURE_KEY))[EMAIL_CAPTURE_KEY] as EmailCapture | undefined
    if (stored?.email) {
      captureEmail   = stored.email
      captureLocked  = true
      captureExisted = true
    }
  })

  async function sendEmailCapture() {
    if (captureLocked) return
    const email = captureEmail.trim()
    const note  = captureNote.trim()
    if (!email || !EMAIL_RE.test(email)) {
      captureError = 'Please enter a valid email.'
      return
    }
    captureError  = ''
    captureStatus = 'sending'

    let sent = false
    try {
      const res = await fetch(FORMSPREE_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body:    JSON.stringify({ email, note, source: 'grovepin-options' }),
      })
      sent = res.ok
    } catch {
      sent = false
    }

    // Saved either way, so nothing is lost; `sent` marks whether Formspree accepted it
    const record: EmailCapture = { email, note, submittedAt: Date.now(), sent }
    await chrome.storage.local.set({ [EMAIL_CAPTURE_KEY]: record })

    captureStatus = sent ? 'sent' : 'saved-locally'
    captureLocked = true
  }

  $: domainsText = settings.allowedDomains.join('\n')

  async function save() {
    if (keyFormatBad) return
    saving = true
    settings.allowedDomains  = domainsText.split('\n').map(d => d.trim()).filter(Boolean)
    settings.anthropicApiKey = settings.anthropicApiKey?.trim() ?? ''

    // Free live check; a rejected key is not saved, so summaries keep working.
    // 'unknown' (offline / Anthropic down) still saves.
    if (usingOwnKey && settings.anthropicApiKey) {
      checkedKey = settings.anthropicApiKey
      keyCheck   = await verifyAnthropicKey(checkedKey)
      if (keyCheck === 'invalid') {
        saving = false
        return
      }
    }

    // The background merges this into the stored settings (other fields are kept)
    await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', payload: { settings } })
    saving = false
    saved  = true
    setTimeout(() => saved = false, 2000)
    loadUsage()   // provider may have changed
  }
</script>

<div class="page" bind:this={pageEl}>
<main>
  <header>
    <!-- Logo drawn in currentColor so themes only need to set `color` -->
    <svg class="logo" width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="9" width="28" height="17" rx="3" fill="currentColor" fill-opacity="0.14"/>
      <rect x="2" y="9" width="28" height="17" rx="3" stroke="currentColor" stroke-width="1.6"/>
      <line x1="2" y1="17.5" x2="30" y2="17.5" stroke="currentColor" stroke-width="1" stroke-opacity="0.45"/>
      <circle cx="14" cy="17.5" r="2.2" fill="currentColor"/>
      <line x1="14" y1="9"  x2="14" y2="26" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2" stroke-opacity="0.45"/>
      <line x1="14" y1="2"  x2="14" y2="9"  stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="10.5" y1="4.5" x2="14" y2="3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
      <line x1="17.5" y1="4.5" x2="14" y2="3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
      <line x1="11" y1="7" x2="14" y2="5.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
      <line x1="17" y1="7" x2="14" y2="5.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
    </svg>
    <div>
      <h1>Grovepin settings</h1>
      <p class="subtitle">Changes apply after you click Save settings.</p>
    </div>
  </header>

  <form on:submit|preventDefault={save}>

    <section class="card">
      <h2>AI summarise</h2>
      {#if usingOwnKey}
        <p class="desc">Summaries go directly to Anthropic using your own API key, with <strong>no Grovepin monthly limit</strong>. Usage is billed to your Anthropic account.</p>
      {:else}
        <p class="desc">
          Grovepin includes AI summarisation powered by Claude — no API key needed. You get 10 free summaries per month, resetting on the 1st of each month.
          Want <strong>no monthly limit</strong>? Choose <em>My Anthropic API key</em> below.
        </p>
      {/if}

      {#if usage && !usingOwnKey}
        <p class="usage" class:low={usage.remaining <= 2}>
          <span class="usage-dot" aria-hidden="true"></span>
          {usage.remaining} of {usage.limit} free {usage.limit === 1 ? 'summary' : 'summaries'} left this month
        </p>
      {/if}

      <label class="field">
        <span class="field-label">Summarisation provider</span>
        <select bind:value={settings.aiProvider}>
          <option value="worker">Grovepin (default)</option>
          <option value="anthropic">My Anthropic API key</option>
        </select>
        <span class="hint">More providers, like OpenAI and Google Gemini, are coming soon.</span>
      </label>

      {#if usingOwnKey}
        <label class="field">
          <span class="field-label">Anthropic API key</span>
          <input
            type="password"
            placeholder="sk-ant-…"
            bind:value={settings.anthropicApiKey}
            autocomplete="off"
            spellcheck="false"
            aria-invalid={keyFormatBad || keyCheck === 'invalid'}
          />
        </label>
        <p class="hint">Your key is stored only on this device and never sent to Grovepin's servers.</p>
        {#if keyFormatBad}
          <p class="field-error">This doesn't look like an Anthropic API key. Keys start with <code>sk-ant-</code>.</p>
        {:else if keyCheck === 'invalid'}
          <p class="field-error">Anthropic rejected this key, so it wasn't saved. Check that it's copied in full and still active.</p>
        {:else if keyCheck === 'unknown'}
          <p class="hint warn">Saved, but we couldn't reach Anthropic to verify the key. It will be checked on your next summary.</p>
        {:else if keyCheck === 'valid'}
          <p class="hint ok">Key verified ✓</p>
        {/if}
        {#if keyMissing}
          <p class="hint warn">Add a key to use your own account. Until then, summaries use Grovepin (default).</p>
        {/if}
      {/if}
    </section>

    <section class="card">
      <h2>Keyboard shortcuts</h2>
      <label class="field">
        <span class="field-label">Pin moment key</span>
        <div class="row-inline">
          <input
            type="text"
            class="key-input"
            maxlength="1"
            bind:value={settings.pinShortcut}
            on:input={e => settings.pinShortcut = (e.currentTarget as HTMLInputElement).value.toLowerCase()}
          />
          <span class="hint">Single key, fires when the sidebar is active on a video page</span>
        </div>
      </label>
      <p class="hint">
        Toggle sidebar:
        {#if toggleShortcut}<kbd>{toggleShortcut}</kbd>{:else if shortcutLoaded}not set{/if}
        · Change in <a href={SHORTCUTS_URL} on:click={openShortcutsPage}>chrome://extensions/shortcuts</a>
      </p>
    </section>

    <section class="card">
      <h2>Appearance</h2>
      <label class="field">
        <span class="field-label">Theme</span>
        <select bind:value={settings.theme}>
          <option value="auto">Auto (follow system)</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </label>
    </section>

    <section class="card">
      <h2>Enabled sites</h2>
      <p class="desc">Grovepin activates on these domains. Add any site with an HTML5 video player.</p>
      <textarea
        class="domains"
        bind:value={domainsText}
        rows="6"
        placeholder="example.com"
        spellcheck="false"
      ></textarea>
      <p class="hint">One domain per line. Subdomains are matched automatically.</p>
    </section>

    <!-- Pinned to the bottom of the window so it clearly belongs to the settings, not the page end -->
    <div class="actions">
      <div class="actions-inner">
        <button type="submit" class="btn primary" disabled={saving || keyFormatBad}>
          {#if saving}{usingOwnKey && settings.anthropicApiKey ? 'Checking key…' : 'Saving…'}{:else if saved}Saved ✓{:else}Save settings{/if}
        </button>
      </div>
    </div>

  </form>

  <div class="more-divider"><span>More</span></div>

  <section class="card">
    <h2>Help</h2>
    <div class="row-inline">
      <span class="field-label">Toggle sidebar</span>
      {#if toggleShortcut}
        <kbd>{toggleShortcut}</kbd>
      {:else if shortcutLoaded}
        <span class="hint">Not set</span>
      {/if}
    </div>
    <p class="desc help-desc">Opens and closes the Grovepin sidebar on any supported video page.</p>
    <p class="hint"><a href={SHORTCUTS_URL} on:click={openShortcutsPage}>Manage shortcuts → chrome://extensions/shortcuts</a></p>
  </section>

  <section class="card">
    <h2>Stay in the loop</h2>
    <p class="desc">Interested in upcoming features? We'd love to keep you posted.</p>
    <form on:submit|preventDefault={sendEmailCapture} novalidate>
      <label class="field">
        <span class="field-label">Email</span>
        <input
          type="email"
          placeholder="your@email.com"
          bind:value={captureEmail}
          disabled={captureLocked || captureStatus === 'sending'}
          aria-invalid={captureError ? 'true' : undefined}
          on:input={() => captureError = ''}
        />
        {#if captureError}<span class="field-error">{captureError}</span>{/if}
      </label>
      <label class="field">
        <span class="field-label">Ideas or feedback (optional)</span>
        <textarea
          rows="3"
          placeholder="A feature you'd like to see in Grovepin, or any general feedback — all welcome."
          bind:value={captureNote}
          disabled={captureLocked || captureStatus === 'sending'}
          class="loop-note"
        ></textarea>
      </label>
      <button type="submit" class="btn primary" disabled={captureLocked || captureStatus === 'sending'}>
        {captureStatus === 'sending' ? 'Sending…' : 'Send'}
      </button>
      {#if captureStatus === 'sent'}
        <p class="status ok">Thanks! We'll be in touch.</p>
      {:else if captureStatus === 'saved-locally'}
        <p class="status warn">Couldn't send right now. We've saved it locally.</p>
      {:else if captureExisted}
        <p class="status muted">We have your email saved.</p>
      {/if}
    </form>
  </section>
</main>
</div>

<style>
  :global(body) { margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }

  /* ── Theme tokens (same palette as the sidebar and popup) ────────────────── */
  .page {
    --gp-page: #f5f5f2; --gp-bg: #ffffff; --gp-surface: #f7f7f5; --gp-surface-2: #f1f1ee;
    --gp-border: #ececea; --gp-border-strong: #dededa;
    --gp-text: #1a1a18; --gp-text-2: #55554f; --gp-muted: #8f8f89;
    --gp-accent: #3B6D11; --gp-accent-strong: #27500A; --gp-accent-soft: #EAF3DE; --gp-accent-soft-2: #D6E8C0;
    --gp-on-accent: #ffffff; --gp-accent-hover: #27500A;
    --gp-danger: #C9502A; --gp-danger-soft: #FDEEE8;
    --gp-warn: #854F0B; --gp-warn-soft: #FFF8E6;
    --gp-focus: 0 0 0 3px rgba(151,196,89,0.35);
    --gp-card-shadow: 0 1px 2px rgba(20,24,16,0.04);
    --gp-bar-bg: rgba(255,255,255,0.88);
  }
  @media (prefers-color-scheme: dark) {
    .page:not([data-theme="light"]) {
      --gp-page: #141413; --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
      --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
      --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e;
      --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30;
      --gp-on-accent: #0f1f18; --gp-accent-hover: #7AD6B5;
      --gp-danger: #E8775A; --gp-danger-soft: #2e1c16;
      --gp-warn: #E0A860; --gp-warn-soft: #262014;
      --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
      --gp-card-shadow: none;
      --gp-bar-bg: rgba(28,28,27,0.88);
      color-scheme: dark;
    }
  }
  .page:global([data-theme="dark"]) {
    --gp-page: #141413; --gp-bg: #1c1c1b; --gp-surface: #242422; --gp-surface-2: #2b2b29;
    --gp-border: #2f2f2c; --gp-border-strong: #3b3b37;
    --gp-text: #ecebe6; --gp-text-2: #b8b7b0; --gp-muted: #86857e;
    --gp-accent: #5DCAA5; --gp-accent-strong: #8FD9BC; --gp-accent-soft: #1d2a22; --gp-accent-soft-2: #2a3d30;
    --gp-on-accent: #0f1f18; --gp-accent-hover: #7AD6B5;
    --gp-danger: #E8775A; --gp-danger-soft: #2e1c16;
    --gp-warn: #E0A860; --gp-warn-soft: #262014;
    --gp-focus: 0 0 0 3px rgba(93,202,165,0.25);
    --gp-card-shadow: none;
    --gp-bar-bg: rgba(28,28,27,0.88);
    color-scheme: dark;
  }

  .page {
    min-height: 100vh; background: var(--gp-page); color: var(--gp-text);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; font-size: 14px;
  }
  main { max-width: 600px; margin: 0 auto; padding: 44px 24px 104px; }   /* bottom room for the pinned save bar */

  /* Header */
  header { display: flex; align-items: center; gap: 14px; margin-bottom: 28px; }
  .logo { display: block; flex-shrink: 0; color: var(--gp-accent); }
  h1 { font-size: 22px; font-weight: 700; letter-spacing: -0.015em; color: var(--gp-text); }
  .subtitle { font-size: 13px; color: var(--gp-muted); margin-top: 2px; }

  /* Cards */
  .card {
    background: var(--gp-bg); border: 1px solid var(--gp-border); border-radius: 16px;
    box-shadow: var(--gp-card-shadow);
    padding: 20px 22px; margin-bottom: 14px;
  }
  h2 { font-size: 15px; font-weight: 650; color: var(--gp-text); margin-bottom: 6px; }
  .desc { font-size: 13px; color: var(--gp-text-2); line-height: 1.55; margin-bottom: 16px; }
  .help-desc { margin: 10px 0 8px; }
  .desc strong { color: var(--gp-text); font-weight: 650; }
  .desc em { font-style: normal; font-weight: 600; color: var(--gp-text); }

  /* Fields */
  .field { display: flex; flex-direction: column; gap: 7px; margin-bottom: 14px; }
  .field:last-child { margin-bottom: 0; }
  .field-label { font-size: 13px; font-weight: 600; color: var(--gp-text); }
  .hint { font-size: 12.5px; color: var(--gp-muted); line-height: 1.5; }
  .hint + .hint { margin-top: 4px; }
  .hint.warn { color: var(--gp-warn); }
  .hint.ok { color: var(--gp-accent); }
  .hint a, .hint a:visited { color: var(--gp-accent); font-weight: 550; text-underline-offset: 2px; }
  .row-inline { display: flex; align-items: center; gap: 12px; }

  input[type="text"], input[type="email"], input[type="password"], select, textarea {
    width: 100%; font: inherit; font-size: 14px; color: var(--gp-text);
    background: var(--gp-bg); border: 1px solid var(--gp-border-strong); border-radius: 10px;
    outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  input[type="text"], input[type="email"], input[type="password"], select { height: 40px; padding: 0 12px; }
  select { cursor: pointer; }
  textarea { padding: 10px 12px; line-height: 1.5; resize: vertical; }
  input::placeholder, textarea::placeholder { color: var(--gp-muted); }
  input:focus, select:focus, textarea:focus { border-color: var(--gp-accent); box-shadow: var(--gp-focus); }
  input:disabled, textarea:disabled { background: var(--gp-surface); color: var(--gp-muted); cursor: not-allowed; }
  input[aria-invalid="true"] { border-color: var(--gp-danger); }
  .key-input { width: 52px !important; flex-shrink: 0; text-align: center; text-transform: uppercase; font-weight: 650; }
  .domains { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; margin-bottom: 8px; }
  .loop-note { min-height: 84px; }
  .field-error { font-size: 12.5px; color: var(--gp-danger); }

  kbd { font-family: inherit; font-size: 12px; font-weight: 600; color: var(--gp-text-2); background: var(--gp-surface); border: 1px solid var(--gp-border-strong); border-bottom-width: 2px; border-radius: 6px; padding: 1px 7px; }

  /* Free summaries left */
  .usage { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 550; color: var(--gp-accent-strong); background: var(--gp-accent-soft); padding: 5px 11px; border-radius: 99px; margin: -4px 0 16px; }
  .usage-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--gp-accent); }
  .usage.low { color: var(--gp-warn); background: var(--gp-warn-soft); }
  .usage.low .usage-dot { background: var(--gp-warn); }

  /* Buttons */
  .btn {
    height: 40px; padding: 0 22px; font: inherit; font-size: 14px; font-weight: 600;
    border-radius: 11px; cursor: pointer; border: 1px solid transparent;
    transition: background 0.15s ease, opacity 0.15s ease;
  }
  .btn.primary { background: var(--gp-accent); color: var(--gp-on-accent); }
  .btn.primary:not(:disabled):hover { background: var(--gp-accent-hover); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn:focus-visible { outline: none; box-shadow: var(--gp-focus); }

  /* Status lines */
  .status { font-size: 12.5px; margin-top: 10px; }
  .status.ok { color: var(--gp-accent); }
  .status.warn { color: var(--gp-warn); }
  .status.muted { color: var(--gp-muted); }

  /* Pinned save bar */
  .actions { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; background: var(--gp-bar-bg); border-top: 1px solid var(--gp-border); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
  .actions-inner { max-width: 600px; margin: 0 auto; padding: 12px 24px; }

  /* "More" divider */
  .more-divider { display: flex; align-items: center; gap: 12px; margin: 26px 0 14px; font-size: 11.5px; font-weight: 650; color: var(--gp-muted); text-transform: uppercase; letter-spacing: 0.07em; }
  .more-divider::before, .more-divider::after { content: ''; flex: 1; border-top: 1px solid var(--gp-border); }
</style>
