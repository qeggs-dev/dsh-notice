# Notice cards

`@local/dsh-notice` adds one agent tool, `notice`, and one Client overlay: a
stack of cards in the top-left corner of the conversation window (inside the
chat column, below its header — not at the app window's corner).

## The tool

```
notice(
  description: string,   // required: why this notice is shown
  notice: string,        // required: card body, up to 4000 characters
  title?: string,        // card title, up to 120 characters
  color?: string,        // INFO | SUCCESS | WARN | ERROR | #rrggbb
  shadowColor?: string,  // optional per-card shadow colour (hex); default black
  glowColor?: string,    // optional per-card glow colour (hex); default the card accent
  backgroundImage?: string,    // http(s) or data:image/... URL; '' = no image
  backgroundBlur?: number,     // 0-40 px blur of the background image (default 0)
  backgroundExposure?: number, // 0.2-2 brightness of the background image (default 1)
  backgroundFit?: 'stretch' | 'cover', // cover (default) crops; stretch fills and may distort
  backgroundAlign?: 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right', // crop anchor (default center)
  timeout?: number,      // seconds without a reaction before the card closes itself
  actions?: Array<{ id?: string, label: string, variant?: 'default' | 'primary' | 'danger' }>,
  questions?: Array<{ id?: string, prompt: string, options: Array<{ id?: string, label: string }> }>
)
```

The call returns as soon as the notice is stored — it does not wait for the
user. Each notice is addressed (`notice-1`, `notice-2`, …) and names the
Session that raised it: title and id are snapshotted at creation time.

## Inspection and control tools

| Tool | Purpose |
|---|---|
| `lst_notice(description)` | Lists every unresolved notice raised by this Session or by any Session in its subagent tree — a lead and its subagents share one list. Each row carries the id, title, body, colour, sender Session, remaining timeout, buttons and question options. |
| `del_notice(description, id)` | Removes one notice from the shared list without recording a reaction or waking any Session; a plugin waiting on it receives `cancelled`. |
| `operation_notice(description, id, operation, actionId?)` | `open` jumps to the raising Session and records `opened`; `dismiss` removes it and records `dismissed`; `action` behaves like pressing the named button (id from `lst_notice`) and wakes that Session. **Every call requires the user's approval** through `ctx.approval.request`; unless the outcome is `allowed-once` the notice is left unchanged. |

All three are scoped to the caller's Session tree: a notice raised outside that
tree cannot be listed, deleted or operated on.

## What the card does

| User action | Result |
|---|---|
| Click the card | Opens the Session that raised it and records `open` there |
| Drag the card to the left (past ~70 px) | Removes it and records `dismiss` |
| Right-click the card | Opens a multi-line reply box: Enter sends, Shift+Enter breaks the line, Esc cancels; the text is recorded as `reply` |
| ✕ button / Backspace | Same as a left swipe |
| Click a custom button (`actions`) | Removes the card and records `button` with that button's id and label |
| Pick one option per question and press Submit (`questions`) | Removes the card and records `answered` with every question and the chosen label |
| `timeout` elapses first | The card closes itself and records `timeout` (the user did not react in time) |

A notice with a `timeout` also draws a countdown at the card's bottom: a
centred, full-width bar in the notice accent plus a seconds label, both
shrinking from the moment the card appears.

## Background image

A notice can set its own background image, through the `notice` tool or
`ctx.notice.create`:

- `backgroundImage` — an `http(s)` URL or an inline `data:image/...` URL (up to
  500,000 characters); an empty string means no image. An unsupported or
  oversized value throws, so a typo is visible instead of silently ignored.
- `backgroundBlur` — blur radius in px, clamped to 0-40 (default 0). The image
  is scaled up slightly so the blur does not reveal the card edges.
- `backgroundExposure` — brightness multiplier, clamped to 0.2-2 (default 1).
- `backgroundFit` — `cover` (default) keeps the aspect ratio and crops;
  `stretch` fills the whole card and may distort.
- `backgroundAlign` — which part of the image is kept when `cover` crops:
  `top-left`, `top`, `top-right`, `left`, `center` (default), `right`,
  `bottom-left`, `bottom`, `bottom-right`.

The layer is decorative (`pointer-events: none`): it sits behind the title,
body, buttons, timer and reply box, inherits the card's corner radius and
clipping, and moves with the card, so drag and enter/exit motion are unchanged.
A subtle theme-aware scrim fades toward the bottom so text stays readable on a
busy image: it mixes the card surface colour, so it follows light and dark
themes. A card without `backgroundImage` renders exactly as before.

## Motion

The layer is clipped to the main Conversation body. A new card enters from the
left (behind the sidebar edge) and slides right into place in 240 ms; a resolved
card slides left behind that edge while its slot collapses in 220 ms, so every
card below moves up instead of jumping. Both respect
`prefers-reduced-motion`.

## Settings

**Settings → Notice cards** tunes the card without editing code:

- **Light shadow** and **Dark glow** — a radial dial sets direction (angle) and distance (radius) in one drag, next to spread, size (blur), opacity and an optional colour; right-click a dial to undo its last drag (the undo target is saved with the settings); the sliders are rounded tracks with decorative ticks in DSH's neutral grey, with a white thumb in dark mode; the shadow is black and the glow follows the notice accent unless a colour is chosen. A live preview sits on light and dark backdrops so both effects are visible.
- **Layout & motion** — max width, corner radius, card padding, stack gap, layer padding, backdrop blur, enter/exit duration and countdown bar height; this group spans the full width of the settings grid.

These are the global defaults shown for reference: every notice uses them unless its own `shadowColor` / `glowColor` (tool or `ctx.notice.create`) overrides the effect colour for that card. Changes apply live to every open page (the Host broadcasts the saved values over the same SSE stream) and persist in `$DSH_HOME/plugin-data/dsh-notice.json`. **Restore defaults** resets every value.

Recorded context is a plugin-sourced user message (`cordis-host-runner`) in the
originating Session:

- `open` says the user jumped here and is looking at this conversation;
- `dismiss` says the user may not have read the notice, so its content is
  unread and should not be assumed acted upon;
- `reply` quotes the user's own text verbatim, marked as data;
- `button` names the clicked button's id and label;
- `answered` lists every question and the option the user chose;
- `timeout` says the user did not react within the requested seconds, so the
  notice closed itself and may never have been read.

Dismissing or opening never wakes an idle Session: the message is injected into
its next admitted step. A reply, a button click and submitted answers are real
user input, so a live Session receives them as a follow-up and an unloaded
Session is resumed to receive them.

## Plugin API

Other plugins get the Host service through Cordis (`inject: ['notice']`):

```js
const { id, result } = ctx.notice.create({
  notice: 'Deployment finished.',
  title: 'Deploy',
  color: 'SUCCESS',
  timeout: 60,
  backgroundImage: 'https://example.com/sky.jpg', // optional; or a data:image/... URL
  backgroundBlur: 6,            // 0-40 px, default 0
  backgroundExposure: 0.9,      // 0.2-2, default 1
  backgroundFit: 'cover',       // or 'stretch', default 'cover'
  backgroundAlign: 'center',    // nine-grid crop anchor, default 'center'
  sessionId: agent.id,          // optional: reactions are recorded in this Session
  actions: [{ id: 'log', label: 'Open log', variant: 'primary' }],
  questions: [{ prompt: 'Redeploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
})
const outcome = await result
```

`create` validates and stores the notice synchronously, then returns
`{ id, result }`. `result` settles exactly once with
`{ noticeId, action, … }`:

| `action` | Extra fields |
|---|---|
| `button` | `buttonId`, `label` |
| `answered` | `answers: [{ questionId, prompt, optionId, label }]` |
| `opened`, `dismissed` | — |
| `reply` | `text` |
| `timeout` | `timeoutSeconds` |
| `cancelled` | `reason`: `dismissed-by-caller`, `evicted`, `disposed` |

The background image options are the same as the tool's (`backgroundImage`,
`backgroundBlur`, `backgroundExposure`, `backgroundFit`, `backgroundAlign`);
they are validated and stored on the notice record, so they reach every open
page and the `lst_notice` rows.

`ctx.notice.list()` returns the unresolved notices (newest first), and
`ctx.notice.dismiss(id)` removes one without a user reaction, resolving its
result as `cancelled`. Omitting `sessionId` keeps the card and the promise but
records nothing in a Session. Invalid options throw synchronously.

## Limits

- The card surface, border and text use the host theme tokens
  (`--dsw-specific-menu` + `--dsw-menu-backdrop-filter`, `--dsw-alias-border-l2`,
  `--dsw-alias-label-*`), so light and dark follow the app. Light gets a layered
  drop shadow; dark gets an accent-coloured glow built from the same three
  offset layers as the shadow. The `INFO` / `SUCCESS` / `WARN` / `ERROR` presets resolve to
  `--dsw-alias-state-*` tokens and follow it too; a HEX accent is exact in both
  themes by design.
- `timeout` is in seconds, `0` means never, and the maximum is 604800 (7 days).
  Acting on the card before the deadline cancels the timer, so a notice never
  reports both an action and a timeout.
- Up to 12 unresolved notices are kept in the Host process; older ones fall
  off. Notices are in-memory: restarting DSH clears them.
- The card is 360 px wide on a wide column and shrinks with the column; a
  `ResizeObserver` follows the conversation width control immediately.
- Cards appear on every open page and are removed from all of them once
  resolved. Delivery is event-driven over SSE: the Host pushes the complete
  state on connect and after every change, and `EventSource` reconnects on its
  own. There is no polling; a page without `EventSource` gets one snapshot.
- Opening a card for a subagent Session jumps to that Session's view; if the
  Host cannot resolve the Session, the click is still recorded as `open`.
- A reply is capped at 4000 characters. The card body scrolls after about six
  lines.
- `backgroundImage` accepts only `http(s)` or `data:image/...` URLs, up to
  500,000 characters; `backgroundBlur` clamps to 0-40 and `backgroundExposure`
  to 0.2-2. `backgroundFit` falls back to `cover` and `backgroundAlign` to
  `center` for an unknown value.

## Icon

`icon.svg` is an original bell-with-unread-badge drawn for this feature. To use
a different mark, replace `icon.svg` — no code change is needed.

## Development

The plugin is two plain ES modules — there is no bundler and no build step for
the source. `scripts/build-dist.ps1` (PowerShell 7+) packs the npm tarball and
the skill bundle into `dist/`:

```powershell
pwsh ./scripts/build-dist.ps1
```

Run the unit tests (Node 20+):

```powershell
npm test
```

`dist/` is git-ignored; attach the built tarball to a release.

## Files

| File | Role |
|---|---|
| `index.js` | Host: `notice` tool, notice store, `ctx.notice` service, `/dsh-notice/state`, `/dsh-notice/action`, `/dsh-notice/events`, context injection |
| `client.js` | Client: `shell.overlay` card stack, click/drag/reply/buttons/choices interactions |
| `cordis.patch.yml` | Inserts the `notice` row |
| `locale/*.json` | Plugin Manager title and description |
| `icon.svg` | Plugin icon |
