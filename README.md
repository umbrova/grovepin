# Grovepin

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/jhekobecppdnbaeceolkmninlkfkhngl)](https://chromewebstore.google.com/detail/grovepin/jhekobecppdnbaeceolkmninlkfkhngl)


> Pin moments in any video, on any platform.

Grovepin is a Chrome extension that lets you drop timestamped notes on videos while watching — on YouTube, Vimeo, Coursera, Udemy, Loom, LinkedIn Learning, and more. No more pausing to open Notion. Press `N`, type your thought, resume.

## Features

- **Pin moments** — press `N` on any video page to capture a timestamped note. Video pauses while you type, resumes on save.
- **Works everywhere** — YouTube, Vimeo, Coursera, Udemy, Loom, LinkedIn Learning, Wistia, Notion, and any HTML5 video player
  - *Note:* Google Drive and SharePoint are in the default allowed domains, but sidebar support is not yet available on these sites (the video player renders inside an iframe). This will be addressed in a future release.
  - *Note:* On OneDrive, open the video via its direct file URL for full Grovepin support. The file preview modal (opened by clicking a file in the browser) loads the video inside an iframe and is not yet supported.
- **Local files** — works on `file://` videos once you enable *Allow access to file URLs* at `chrome://extensions` → Grovepin → Details
- **Site filtering** — only activates on known video sites by default. Enable on any site via the popup — one click, then reload.
- **Jump back** — click any timestamp to seek the video to that exact moment
- **AI summary** — after 7+ pins, summarise your notes into an overview, key points and revisit items with one click. 10 free summaries per month, no API key needed; the summary screen shows how many are left. The last summary is saved with the session, so you can reopen it any time without using another one.
- **Bring your own key** — add your own Anthropic API key in Settings for summaries with no Grovepin monthly limit (billed to your Anthropic account). The key is checked with Anthropic when you save it and stored only on your device. OpenAI and Google Gemini support is planned.
- **Export** — exports pins and AI summary (if available) as Markdown
- **Pin search** — filter a session's pins by note text once it has 4 or more pins
- **Pin limit** — up to 50 pins per session
- **Session history** — popup shows all past sessions across platforms, searchable
- **Dark mode** — follows system preference, or set manually in Settings (Light / Dark / Auto)
- **Collapse to rail** — hide the sidebar to a slim rail with quick actions when you need full screen

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Pin current moment | `N` (while on a video page) |
| Toggle sidebar | `Ctrl/Cmd + Shift + H` |

Change shortcuts at `chrome://extensions/shortcuts`

## Settings

Open via the popup's gear icon, or `chrome://extensions` → Grovepin → Details → Extension options.

| Setting | Default | Description |
|---|---|---|
| `theme` | `auto` | Light, dark, or auto (follows system preference) |
| `pinShortcut` | `n` | Key that captures a pin while watching |
| `summariseThreshold` | `7` | Minimum pins before AI summarise unlocks |
| `aiProvider` | `worker` | `worker` = Grovepin (10 free summaries/month); `anthropic` = your own API key |
| `anthropicApiKey` | empty | Your Anthropic API key (`sk-ant-…`). Verified on save; a rejected key is not saved |
| `allowedDomains` | `youtube.com`, `vimeo.com`, `loom.com`, `coursera.org`, `udemy.com`, `linkedin.com`, `wistia.com`, `wistia.net`, `fast.wistia.com`, `drive.google.com`, `sharepoint.com`, `notion.so` | Domains where Grovepin activates. Add custom domains via popup or Settings page |

### Load unpacked (dev)
```bash
git clone https://github.com/umbrova/grovepin.git
cd grovepin
npm install
npm run build
```
Then open `chrome://extensions` → Enable Developer mode → Load unpacked → select `dist/`

## Tech stack

- **Vite** + `vite-plugin-web-extension` — MV3 multi-entry build
- **Svelte 5** + TypeScript — UI components 
- **Hand-written component styles** (no CSS framework)
- **Manifest V3** — Chrome extension API
- **Cloudflare Workers** (via [grovepin-worker](https://github.com/umbrova/grovepin-worker)) — AI proxy with per-install rate limiting
- **Anthropic Messages API** — called directly from the extension when the user brings their own key
- **Formspree** — optional email sign-up and feedback on the Settings page

## Project structure

```
src/
  background/     service worker — storage + message routing
  content/        injected into video pages
    sidebar/      Svelte sidebar component
  popup/          toolbar popup — session history
  options/        settings page
  lib/
    ai/
      index.ts      getProvider(settings) picks the summarise provider
      types.ts      AIProvider interface, summary schema
      messages.ts   user-facing summarise error messages
      providers/
        worker.ts     Grovepin Worker (default, free tier) + install ID
        anthropic.ts  your own Anthropic key, plus key format/live checks
    shortcut.ts   reads the toggle-sidebar shortcut for hints
    time.ts       "5 minutes ago" formatting
    storage.ts    typed chrome.storage wrappers
    video.ts      platform detection, video element utils
    export.ts     Markdown export
  types/          shared TypeScript interfaces
public/
  icons/          extension icons
manifest.json
```

## Development

```bash
npm run dev     # watch mode — auto-rebuilds on save
npm run build   # production build → dist/
```

After any change, click the reload icon on the Grovepin card in `chrome://extensions`.

## Privacy

All notes are stored locally in `chrome.storage.local` on your device. No account required. Data leaves your device only in these cases:

- **AI summarise (default)** — your note text, timestamps and the video title go to our Cloudflare Worker proxy, along with a random install ID used only to count your free summaries. No video URLs or personal data.
- **AI summarise (your own key)** — the same note text and video title go directly to Anthropic with your key; nothing goes to Grovepin's servers. Saving the key also sends one request to Anthropic to check it. The key itself is stored only on your device.
- **Stay in the loop (optional)** — if you submit the form on the Settings page, your email and note are sent to Formspree.

## License

MIT — see [LICENSE](LICENSE)

## Contact

Feedback → [hello@umbrova.com](mailto:hello@umbrova.com?subject=Grovepin%20Feedback)  
Made by [Umbrova](https://umbrova.com)
