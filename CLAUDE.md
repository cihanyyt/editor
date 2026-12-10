# Editor

A single-file, mobile-first documentation editor. The **entire application lives in `index.html`** — no build step, no bundler, no npm install. It works fully offline: libraries and fonts are vendored in `vendor/`, and `sw.js` + `manifest.webmanifest` make it an installable PWA. Deploy by copying the folder (`index.html`, `sw.js`, `manifest.webmanifest`, `vendor/`, `icons/`) to any static host.

## Stack (all vendored in `vendor/`, see `vendor/README.md`)

| Library | Version | Purpose |
|---|---|---|
| Quill.js | 1.3.7 | Rich text editor |
| Turndown | 7.1.2 | HTML → Markdown conversion |
| Marked | 9.1.6 | Markdown → HTML conversion |
| JSZip | 3.10.1 | Workspace zip export/import |
| DOMPurify | 3.5.1 | HTML sanitization (XSS) |

## Architecture

### Layout model
- **Navbar** — always visible. Contains (left→right): hamburger (`#btn-drawer`) toggles the file drawer; filename display; **font picker** (`#font-picker-wrap` → `#font-picker-btn`); **font size picker** (`#size-picker-wrap` → `#size-picker-btn`, options 13/15/16/18/20px); **Markdown split button** (`#btn-split`); **dark/light mode toggle** (`#btn-theme`, moon/sun icon); divider; save button; then, at the far right, the **Sync pill** (`#btn-sync`, see Sync panel). Font picker, size picker, and Markdown button share the same `height: 36px` so they align visually.
- **File drawer** — inline push sidebar on the left (animates `width` 0 → 280px). Pushes the editor; does NOT overlay it, so the editor stays interactive while the drawer is open. Open by default on desktop (`>767px`), hidden by default on mobile (`≤767px`).
- **Desktop onboarding auto-collapse** — on first load at `>1200px`, both the file drawer and the markdown pane open automatically so the user can see all panels. After **5 seconds** both collapse via a `setTimeout` in `init()`. This is a one-time hint; toggling either panel manually after that works normally.
- **Editor pane** — always fills remaining space. Quill renders here. Content width is capped at `856px` via `max-width` + `margin: auto` so text never reflows when the drawer toggles. `#tabbar` lives **inside** `#editor-pane` as its first flex child (not between `#navbar` and `#main-area`) so it sits at the same vertical level as `#md-tabbar`.
- **Markdown pane** — hidden by default. On desktop: slides in as a split (resizable divider). On mobile (`≤767px`): replaces the editor pane full-screen. Contains `#md-tabbar` as its first flex child (height: `var(--tab-h)` to match the editor tab bar), then `.md-pane-header`, then `#md-textarea`. Tabs mirror `S.openTabs`, slide in from the right, and switch both the editor and markdown view on click.

### State object (`S`)
All runtime state lives in a single object:
```js
S = {
  folders:    [],   // { id, name, parentId, collapsed }
  files:      [],   // { id, name, folderId, htmlContent, lastModified }
  openTabs:   [],   // [fileId, ...]
  activeTab:  null,
  splitOpen:  false,
  drawerOpen: false,
}
```
Nothing is persisted to localStorage — workspace lives in memory and is exported as `.zip`.

### Critical patterns

**Always call `flushContent()` before switching tabs or files.** It writes `quill.root.innerHTML` back to `file.htmlContent`. Forgetting this loses unsaved edits.

**Sync loop prevention.** Quill's `text-change` event fires for both user input and programmatic changes. The guard `source === 'user'` on the handler ensures only real keystrokes trigger a markdown sync. The md→quill direction uses `quill.setContents(quill.clipboard.convert(html), 'silent')`, which emits no `text-change` at all.

**HTML sanitization (security-critical).** Markdown files are untrusted input (imports, zip, synced folder, pasted text) and `marked` passes raw HTML through by design. Rules:
- All markdown → HTML goes through `mdToHtml()` → `sanitizeHtml()`, which uses DOMPurify with the `PURIFY_CFG` allowlist (only tags Quill/our blots render; attrs `href/src/alt/title`). Never go back to a regex/blocklist sanitizer — it was bypassed by `srcdoc`, whitespace-prefixed `javascript:`, etc.
- **Never assign `quill.root.innerHTML`.** Load content with `dangerouslyPasteHTML` / `setContents(clipboard.convert(...))` so it is reduced to registered formats. `initQuill()` also runs `DOMPurify.sanitize(html)` (default config, keeps `ql-*` classes) first, because Quill 1.3.7's converter parses HTML in a live DOM node where `onerror` handlers would fire.
- `TableBlot` stores raw inner HTML outside Quill's format model, so `TableBlot.create` re-sanitizes with `PURIFY_CFG` and moves the resulting DOM nodes in (no `innerHTML` re-serialisation). Any new BlockEmbed that stores HTML must do the same.
- `TD.escape` is overridden to backslash-escape tag-like `<`, so text that *displays* HTML never becomes markup after a Turndown → marked round trip.
- Zip export/import strips `.`/`..` and path separators from segments (`safeSeg`, import filter); imports are size-capped (`MAX_MD_BYTES`, `MAX_ZIP_BYTES`). Zip entries are read with `zipEntryText(entry, limit)`, which counts the bytes actually coming out of the decompressor (header sizes can lie) and stops past the cap; a zip may also hold at most `MAX_ZIP_ENTRIES` entries and `MAX_ZIP_UNPACKED` bytes in total. `handleImportWorkspace` builds the new folders/files on the side and swaps them into `S` only after every note was read, so a failed import leaves the workspace untouched.
- A `Content-Security-Policy` `<meta>` tag is the second barrier: `img-src 'self' data: blob:` (web images in notes don't load, so no tracking pixels; the link stays in the note), `connect-src 'self'`, `object-src`/`frame-src`/`base-uri`/`form-action 'none'`. `script-src` still needs `'unsafe-inline'` for the inline app script and `onclick` attributes. Anything new that loads from another origin must be vendored instead; don't loosen the policy.

**Two separate debounce timers:**
- `mdSyncTimer` — quill → markdown pane (150ms debounce, reads `quill.root.innerHTML` directly)
- `document._mdBackTimer` — markdown pane → quill (600ms debounce, longer to avoid fighting the user)

**Flex height chain.** The editor scroll only works because every ancestor in the chain has `display:flex; flex-direction:column; overflow:hidden; min-height:0`. Breaking any link in this chain (e.g. a plain unstyled wrapper div) will cause the editor to expand to full content height and scroll will stop working.

**Quill toolbar overflow.** The toolbar must have `overflow: visible` (not `auto` or `hidden`). Any non-visible overflow creates a clipping context that hides the absolutely-positioned heading/format picker dropdowns. The toolbar uses `flex-wrap: nowrap` to prevent wrapping to a second row when the editor pane narrows.

**Editor font.** The editor font is controlled by the `--f-editor` CSS custom property on `:root`. The navbar font picker (`#font-picker-btn`) calls `toggleNavPicker('font')` to open a `.nav-picker-dropdown`; selecting an option calls `selectFont(el)` which calls `setFont(el.dataset.font)` and updates the button label. Available fonts: JetBrains Mono (default), Inter, Merriweather. Do not hardcode `font-family` on `.ql-editor` — always use `var(--f-editor)`.

**Drawer is a push sidebar, not an overlay.** The drawer uses `width` animation (0 → `--sb-w`) inside a `#main-area` flex row. There is no full-screen overlay div. Do not revert to `position: fixed` + `transform` — that would block editor interaction.

**Light is the default theme.** `:root` holds the light palette. Dark mode is activated by adding `data-theme="dark"` to `<html>`, which triggers `html[data-theme="dark"]` overrides. The module-level flag `_isDark` starts as `false`; `toggleTheme()` sets/removes the attribute and swaps the icon (moon when in light mode → click for dark; sun when in dark mode → click for light). Do not swap the palette back to dark-as-default without also updating `_isDark`, the initial SVG icon, and swapping the `:root` / `html[data-theme]` blocks.

**Studio look is the default (V5.12).** On top of the light/dark palettes, `html[data-look="studio"]` (a CSS block at the end of `<style>`) re-skins the app: monochrome tokens for light and dark, Inter for UI and editor (`--f-mono` becomes sans; code, `pre` and `#md-textarea` use `--f-code`, JetBrains Mono), 4px corners (`--studio-r`), underline tab indicators, black outlined/solid buttons. `applyStudioLook()` runs right after `applyTheme()` at load: it sets `data-look="studio"` and selects Inter in the font picker, unless the URL has `?look=classic`, which keeps the pre-V5.12 teal/green-terminal look. It runs after `APP_SOURCE_HTML` is captured, so shared copies apply it themselves. New UI should style the base rules with tokens and only add `html[data-look="studio"]` overrides where the shape or font differs. Hand-written CSS inspired by a clean automotive design-system aesthetic; do not pull in any third-party design system's code, fonts or icons.

**Theme system — CSS variables only.** Every colour in the app is a CSS custom property (`--c-base`, `--c-surface`, `--c-raised`, `--c-border`, `--c-border-hi`, `--c-accent`, `--c-accent-dim`, `--c-accent2`, `--c-text`, `--c-text2`, `--c-text3`, `--c-danger`, `--c-code`). Light mode is the default (values on `:root`). Dark mode is activated by adding `data-theme="dark"` to `<html>`, which triggers an `html[data-theme="dark"]` block that overrides all tokens. Because Quill toolbar/editor colours and every other surface already reference these variables, the entire UI re-themes without any JavaScript DOM walking. The module-level flag `_isDark` tracks the current state; `toggleTheme()` toggles the attribute and swaps the navbar icon (moon ↔ sun).

**Markdown button is not a standard icon button.** `#btn-split` extends `.nav-btn` with custom overrides: `width: auto`, horizontal padding, a teal-tinted border, and an inline `<span>Markdown</span>` text label. Its active state fills solid accent with black text. Do not remove the `<span>` or collapse it back to icon-only — the visible label is an explicit UX requirement.

**Desktop auto-collapse is a one-shot timer.** The `setTimeout` in `init()` fires once, 5 seconds after page load, and closes the drawer + markdown pane if both were auto-opened. It does not run again. If the user manually opens either panel before the timer fires, `closeDrawer()` / `toggleSplit()` will still execute — this is acceptable because the user can re-open immediately and the timer is short.

**Quill placeholder is disabled.** The `placeholder` option is intentionally omitted from the Quill constructor and `.ql-editor.ql-blank::before` is set to `display: none`. This prevents the ghost "Start writing…" text from appearing in empty files, which caused the cursor to land mid-word on click. Instead, `initQuill()` calls `quill.focus()` and `quill.setSelection(0, 0)` after mounting so the cursor blinks at position 0 immediately — no click required. Do not re-add a placeholder string.

**Markdown pane tab bar (`#md-tabbar`).** Sits above `.md-pane-header` inside `#md-pane`. Rendered by `renderMdTabs()`, which is called from `renderTabs()` (keeping it in sync with every open/close/switch operation) and from `toggleSplit()` (populating it when the pane first opens). Each tab uses the `.md-tab` class with a right-to-left slide-in animation (`@keyframes md-tab-in`). The active tab has a 2px teal top border and code-colour text. Clicking any tab calls `switchTab(id)` — the editor and markdown pane always show the same file. There is no independent "markdown-only" browsing mode.

**Font size.** Controlled by `--font-size-editor` CSS custom property (default `16px`). `.ql-editor` uses `font-size: var(--font-size-editor)`. The navbar size picker (`#size-picker-btn`) calls `toggleNavPicker('size')` to open its `.nav-picker-dropdown`; selecting calls `selectSize(el)` which calls `setFontSize(el.dataset.size)`. Do not hardcode `font-size` on `.ql-editor`.

**Default editor font is JetBrains Mono (classic look).** In the default studio look `applyStudioLook()` switches it to Inter at load. `--f-editor` is set to `'JetBrains Mono', monospace` in `:root`. The font picker dropdown has the `selected` class on the JetBrains Mono option and `#font-picker-label` reads "JetBrains Mono". Both must be kept in sync if the default changes.

**Scrollbars are globally hidden.** `* { scrollbar-width: none; }` and `*::-webkit-scrollbar { display: none; }` are set globally. All scrollable elements (`#file-tree`, `.ql-editor`, `#md-textarea`, `#tabbar`, `#md-tabbar`) retain their `overflow: auto/scroll` properties so content is still scrollable — just without a visible track. Do not add individual `::-webkit-scrollbar` rules; the global rule covers everything.

**Beforeunload save prompt.** A single `beforeunload` listener fires `e.preventDefault()` + `e.returnValue = ''` when `S.files.length > 0`. This triggers the browser's native "Leave site?" dialog. Modern browsers do not allow custom messages or buttons in this dialog. `showLeaveWarning()` is a separate imperative modal (with an "Export Workspace" button) that can be called programmatically from other code paths — it is NOT called from `beforeunload` itself (that timing is too late for DOM operations).

**Custom nav pickers (font & size).** `#font-picker-wrap` and `#size-picker-wrap` are `.nav-picker-wrap` containers holding a `.nav-picker` button and a `.nav-picker-dropdown` panel. `toggleNavPicker(which)` opens/closes the correct dropdown and closes the other. `selectFont(el)` / `selectSize(el)` call `setFont` / `setFontSize`, update the label span, mark the selected option, and close the dropdown. A delegated `document click` handler closes all `.nav-picker-dropdown` elements when clicking outside `.nav-picker-wrap`. Mobile hides both wrappers via `#font-picker-wrap, #size-picker-wrap { display: none }` in the `≤767px` media query.

**Section collapse overlay.** A `#collapse-overlay` div is injected inside `.ql-container` (outside `.ql-editor`, safe from Quill's normalizer). `updateCollapseOverlay()` rebuilds it on every scroll and content change: it calls `buildSections()` to pair heading elements with their following content, then places a `.collapse-btn` for each visible heading. The button's `top` is set to the heading's vertical centre relative to the overlay; `left` is computed dynamically as `heading.left - overlay.left - 24px` so the button sits just to the left of the heading text regardless of editor padding or screen width. The overlay is `pointer-events: none` except on the buttons themselves. `collapsedHeadings` is a `WeakSet`; `toggleCollapse(el)` adds/removes entries and calls `applyCollapseState()` + `scheduleTreeSync()`.

**Markdown pane scroll sync.** `syncMdPaneScroll()` mirrors the Quill editor scroll position to `#md-textarea` proportionally: `ratio = scrollTop / (scrollHeight - clientHeight)`. It is called via `requestAnimationFrame` inside `quill.root`'s scroll listener (only when `S.splitOpen`). `scrollMdPaneToHeading(text)` is called 350 ms after `scrollToHeading()` to precisely land the markdown textarea on the matching heading line by scanning raw markdown line-by-line.

**Word count.** `updateWordCount()` reads `quill.root.innerText`, splits on whitespace, and writes `N w` (or `—` for empty) to `#md-word-count` in `.md-pane-header`. Called at the end of `syncMdPane()` and `switchTab()` (when split is open). The `.md-pane-header` uses `justify-content: flex-start` + `margin-left: auto` on `.md-word-count` to push the count to the right before the Copy button.

**`==highlight==` mark blot.** A `MarkBlot` (inline, `<mark>` tag) is registered before `initQuill()`. A Marked extension converts `==text==` to `<mark>text</mark>` on import. A Turndown rule converts `<mark>` back to `==text==` on export. The toolbar has a custom `.ql-mark` button that toggles `quill.format('mark', ...)`. Light mode: solid `#ffe066` background, `#1a1a1a` text. Dark mode: `#7a6000` background, `#ffe8a0` text. Do not add a second `.ql-editor mark` rule later in the stylesheet — it will override the first and the highlight will become invisible.

**Ctrl+click links.** A delegated `click` listener on `#editor-pane` (which is never torn down) intercepts clicks where `e.ctrlKey || e.metaKey` is true and the target is inside an `<a href>`. It reads the raw `href` attribute (not `a.href`) to avoid the browser resolving protocol-less values like `www.google.com` as relative paths against the page base URL. If no URL scheme is detected (regex `/^[a-z][a-z\d+\-.]*:/i`), `https://` is prepended before calling `window.open`. Do not use `a.href` (the DOM property) here — it always returns an absolute URL resolved against the page origin.

**Local folder sync mirrors the tree.** "Link local folder" (File System Access API, Chromium only) writes each file to the path of its folder in the tree, e.g. `Notes/Work/plan.md`, using the same `safeSeg` rules as zip export. `_syncPaths()` is the single source of those paths; same-named files in one folder get `name (2).md`. Each file remembers where it was last written in `file._diskPath`. When a file is renamed, moved or deleted, its old `_diskPath` goes into `_syncRemovals`; the next sync deletes it, and `removeEntry` without `{ recursive }` prunes directories that became empty (so non-`.md` user files are never touched). The inbound scan (`_importNewFilesFromFolder`, 60s poll + `FileSystemObserver`) imports only `.md` paths that are not a current path, a `_diskPath`, or a pending removal — that is what stops deleted or renamed files from coming back. Path comparisons are case-insensitive, because Windows/macOS folders are, and removing `Note.md` after writing `note.md` there would delete the live file. Any new code that renames, moves or deletes files or folders must call `_syncForget(files)` for removed files and `scheduleSyncAll()` afterwards.

**Sync panel (file pane footer).** `#sync-panel` sits above Export/Import in `#drawer-footer` and is the main, labelled sync control; the navbar `#btn-sync` pill (shown on every browser, at the right end of the navbar outside `#nav-actions`, so it stays in view on phones) does the same thing via `initSync()` → `onSyncPanelClick()` and its `#sync-label` reads Sync / "Synced 12s ago" / Reconnect (`_renderSyncLabel()`, short form on phones). `renderSyncPanel()` sets `data-state` to `off` (link a folder → intro modal), `on` (folder name, "Synced Ns ago", **Sync now** → `syncNow()`; click the card → `_showSyncStatusModal()` with Unlink → `disconnectSync()`), `paused` (handle kept but permission lost; **Reconnect** → `reconnectSync()` calls `requestPermission` on the same handle, falls back to the picker) or `unsupported` (no `showDirectoryPicker`, i.e. Safari/Firefox/phones → `_showSyncUnsupportedModal()` offering `exportWorkspace()`). `updateSyncButton()` re-renders it and `_updateSyncAge()` ticks its age text; use `_setSyncing(on)` for the spinner, not the button's class directly. Folder names come from disk: set them with `textContent` only.

**Search across notes.** `#drawer-search` (input `#search-input`) sits between `#drawer-header` and `#file-tree`. A non-empty query adds `.searching` to `#drawer`, which hides `#file-tree` and shows `#search-results`. `searchNotes(q)` is pure (case-insensitive substring over names + `getFileText(file)`); `getFileText` reads the active note via `getCleanHTML()` **without** `flushContent()` (so searching never bumps `lastModified`), searches `_srcMd` directly for not-yet-converted imports, and caches text against the exact HTML string. Results are built with text nodes only — never `innerHTML` — because names and note text are untrusted. `jumpToMatch(fileId, q, n)` opens the note and selects the n-th occurrence in `quill.getText()`; text Quill keeps outside its model (tables) falls back to scrolling to the matching element. `openSearch()` is bound to `⌘/Ctrl+K`.

**Removing notes.** `removeFiles(ids)` is the only way notes leave the workspace: it queues disk removals (`_syncForget`), drops their tabs, re-renders the tab bars, and if the open note went, opens the last remaining tab (or the empty state). `deleteFile` and `deleteFolderRecursive` both go through it; new delete paths must too. `flushContent()` does **not** touch `lastModified` — only real edits (Quill `text-change` from the user, markdown pane → editor) stamp it, which is what "sort by last edit" reads. Zip export uses `_syncPaths()` for note paths (same `name (2).md` dedupe as folder sync) and writes every folder, so empty folders round-trip.

**Row menu (phones).** Hover icons don't exist on touch screens and HTML5 drag and drop doesn't work on most phones, so every tree action is also in a menu. Each row's `.row-actions` ends with a `.row-more` "⋯" button; under `@media (hover: none)` only that button shows, always visible. `applyRowMenu(row, type, id)` also opens the menu on `contextmenu` (right-click, Android long press) and on a `LONG_PRESS_MS` touch/pen press via pointer events; the row's click handler must call `_consumeLongPress(row, e)` first, or the finger release opens the note and closes the menu. `openRowMenu(type, id, at)` builds `.row-menu` (text nodes only: names are untrusted) from `rowMenuItems()`, Esc is handled in the capture phase so it doesn't also close the drawer. `moveTo(type, id, folderId)` is the non-drag move (refuses a folder into its own subtree, expands the target); `promptMove()` is its dialog; `duplicateFile()` copies next to the original as `name copy.md`. Opening a note from the tree on phones (`isPhoneLayout()`) closes the drawer.

**Share as HTML file.** The row menu's "Share as HTML file" (`shareFile(id)`) downloads one self-contained `.html`: `buildShareHtml(file, load)` parses `APP_SOURCE_HTML` (the page's own `outerHTML`, captured as the first statement of the app script, before `init()` changes the DOM), inlines every `script[src]`, stylesheet and icon (fonts as `data:` URIs; `mergeFontFaces()` folds the per-weight `@font-face` rules so each woff2 is embedded once, ~1.5 MB total), drops the manifest, adds `data:` to `font-src` in the copy's CSP only, and appends the note as markdown in `<script type="application/json" id="shared-note">` with `<` written as `\u003c`. On start, `loadSharedNote()` opens that note through `mdToHtml()` (sanitised like any import) and skips the service worker. Assets are read with `fetchAsset()` (works over http(s) and offline via the service worker; fails from `file://`, except in a shared copy, which has nothing left to fetch). Inline script text must never contain a literal comment opener followed by a script opener: inside a `<script>` element that changes where the browser thinks it ends — `inlineText()` builds those patterns from pieces for this reason.

### Drag & drop (file tree)
- `applyDrag(row, type, id)` — makes a row draggable, sets `drag.type` / `drag.id` on dragstart
- `applyFolderDrop(row, folderId)` — handles all interactions when hovering over a folder row using **three vertical zones**: top 25% → `drop-above` (reorder before folder), middle 50% → `drop-into` (move inside folder), bottom 25% → `drop-below` (reorder after folder). Drop into moves the item into the folder; drop above/below reorders among siblings using `moveItem` for folder→folder, or changes `folderId` to the target folder's parent for file→folder.
- `applyRowDrop(row, type, id, parentId)` — handles above/below reordering for **file rows only**. Its `dragover` and `drop` handlers both early-return for `type === 'folder'` to prevent double-firing with `applyFolderDrop`.
- `isFolderDescendant(targetId, ancestorId)` — guards against dropping a folder into its own subtree
- `moveItem(...)` — splices the item to the correct position in `S.files` or `S.folders`; child files/folders move with their parent automatically because they reference parent by ID, not by array position

## File structure

```
editorapp/
├── index.html      ← entire application
├── sw.js           ← service worker: precaches app + vendor/ for offline use
├── manifest.webmanifest ← PWA manifest (install as app)
├── icons/          ← app icons (svg + png 192/512 + maskable)
├── vendor/         ← Quill, Marked, Turndown, JSZip, DOMPurify, fonts (unmodified copies + licences)
├── tests/
│   ├── suite.js      ← regression + XSS tests (injected into a copy of index.html)
│   └── run-tests.sh  ← runs the suite in headless Chrome/Edge
├── CLAUDE.md       ← this file
└── README.md       ← GitHub / deployment docs
```

## Testing

Run `bash tests/run-tests.sh` before pushing (no npm, no network: Chrome's DNS is blocked during the run, so any stray network dependency fails the suite). It copies `index.html` to `.test-build.html` with `tests/suite.js` injected after the app script, runs headless Chrome with `--dump-dom`, and prints PASS/FAIL per test. Exit: `0` pass, `1` failures, `2` environment problem (no browser, page failed to load). Before the browser run it also statically checks that `index.html` loads nothing from `http(s)://` and that `sw.js` `PRECACHE` lists every file in `vendor/` and `icons/` (and nothing missing). `bash tests/run-tests.sh some-other.html` tests another copy, e.g. `git show HEAD:index.html > old.html` to compare.

- Tests are white-box: they call app globals (`openFile`, `mdToHtml`, `S`, `quill`, …). Renaming those means updating the suite.
- Exploit payloads call `top.__pwned.push(id)`; a security test fails if its id appears.
- Mark a known bug with `{ known: 'reason' }` → reported as `XFAIL`, doesn't fail the run; if it starts passing it shows `XPASS` — remove the flag.
- The suite runs from `file://`, where Quill rewrites relative/protocol-less links to `about:blank`, so only absolute and `mailto:` links are asserted.
- Any new code path that puts HTML into the editor needs a matching XSS test.
- Folder sync tests use an in-memory stand-in for the directory handle (`memDir`), not the real API. Do not hand real `Blob`/`File` objects to async code in tests (use bytes, see `asUpload`): under `--virtual-time-budget`, Blob reads can outlast `waitFor` and finish inside the next test.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘/Ctrl + S` | Save current file |
| `⌘/Ctrl + E` | Export current file as `.md` |
| `⌘/Ctrl + M` | Toggle markdown split view |
| `⌘/Ctrl + W` | Close current tab |
| `⌘/Ctrl + F` | Toggle file explorer drawer |
| `⌘/Ctrl + K` | Search all notes (opens drawer, focuses `#search-input`) |
| `Esc` | Clear search query, then close file explorer drawer |

## Deployment

**GitHub Pages** — push `index.html` to any public repo, enable Pages from Settings → Pages → branch `main`, root `/`. Live in ~60 seconds at `https://<username>.github.io/<repo>`.

No build step. `git push` to `main` = deploy. GitHub Actions (`.github/workflows/tests.yml`) runs `tests/run-tests.sh` on every push to any branch and writes the PASS/FAIL list to the run summary; it does not gate the Pages deploy, so work on a branch and merge only after the check is green.

## Fonts

| Font | Stack | Purpose |
|---|---|---|
| JetBrains Mono | `'JetBrains Mono', monospace` | **Default** editor font — also used for UI (`--f-mono`) |
| Inter | `'Inter', sans-serif` | Sans-serif option — modern, readable |
| Merriweather | `'Merriweather', serif` | Serif option for long-form reading |

All four (incl. Syne, the UI font `--f-ui`) are self-hosted from `vendor/fonts/` (`fonts.css` + woff2, all Google Fonts subsets).

## Known quirks & things to watch

- Quill 1.3.7 is old but stable. Quill 2.x has breaking API changes — do not upgrade without testing the toolbar and text-change handler.
- `marked.parse()` is synchronous in v9. If upgrading Marked, check if the API changed to async.
- `TurndownService` is instantiated once as `TD` at the top level. It's stateless and safe to reuse.
- On iOS Safari, `100vh` includes the browser chrome. The app uses `100dvh` to avoid this.
- The modal system is imperative (creates/removes DOM nodes). There is intentionally no modal state in `S` — keep it that way to avoid re-render complexity.
- Light theme colours are tuned for WCAG contrast against `#f5f3ee` (warm cream base). If changing `--c-accent` in light mode, re-verify contrast on both `--c-surface` (`#ffffff`) and `--c-base` backgrounds.
- The auto-collapse timer in `init()` uses the module-level `S.splitOpen` flag to decide whether to call `toggleSplit()`. If you restructure `init()`, ensure the split state is set before the timer callback runs.
- `#btn-split` has explicit `width: auto` to accommodate the text label — do not apply a fixed `width` via `.nav-btn` overrides or the text will be clipped.
- Do not re-add a Quill `placeholder` string or restore `.ql-editor.ql-blank::before` content — the intentionally empty editor with auto-focus is the designed behaviour for new files.
- `#md-tabbar` uses `:empty { display: none }` so it collapses cleanly when no tabs are open (e.g. right after a workspace wipe). Do not add a minimum height or it will show as a blank strip.
- `#tabbar` is now inside `#editor-pane`, not between `#navbar` and `#main-area`. If you move it back out, the two tab bars will no longer be vertically aligned.
- Protocol-less link values (`www.example.com`) stored by Quill must be opened using the raw `getAttribute('href')` + scheme-prefix logic, not `a.href` (DOM property). Using `a.href` resolves them as relative paths against the page's base URL and sends the user to the wrong location.
- Light mode is the default. `:root` holds light colours; `html[data-theme="dark"]` overrides them. The `_isDark` JS flag starts as `false`. Swapping back to dark-default requires changing all three in tandem.
- Scrollbars are hidden globally via `* { scrollbar-width: none }` + `*::-webkit-scrollbar { display: none }`. Do not add per-element scrollbar rules — they are superseded by the global rule and create maintenance noise.
- **Offline / service worker.** No `<script>`/`<link>` may point at a CDN — vendor it instead and add it to `PRECACHE` in `sw.js`. Navigations are network-first (3s timeout, falls back to cached `index.html`), everything else same-origin is cache-first, so **bump `CACHE` in `sw.js` whenever a vendor/icon file changes** or installed copies keep the old one. `index.html` itself doesn't need a bump. Only a navigation to the scope root or `index.html` that returns `text/html` is stored as the offline `index.html` (`isAppPage`); opening README.md or a vendor file in a tab must not replace the app. `registerServiceWorker()` only runs on `http(s):` — `file://` can't use service workers but already loads everything from disk.
- **Versioning.** `APP_VERSION` and `<title>` must match, and every user-visible change gets a line in `CHANGELOG` (newest first, only the top entry labelled `'Current'`). V5.7/V5.8 and the first PRs after them once shipped without entries.
- `showLeaveWarning()` provides a custom "Export Workspace" modal for programmatic triggers (e.g. future keyboard shortcuts). It is distinct from the `beforeunload` native dialog and must not be called inside a `beforeunload` handler.
