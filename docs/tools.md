# Tools

## `notice`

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

Background images have their own page: [Backgrounds](backgrounds.md).

## Card actions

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

## Inspection and control tools

| Tool | Purpose |
|---|---|
| `lst_notice(description)` | Lists every unresolved notice raised by this Session or by any Session in its subagent tree — a lead and its subagents share one list. Each row carries the id, title, body, colour, sender Session, remaining timeout, buttons and question options. |
| `del_notice(description, id)` | Removes one notice from the shared list without recording a reaction or waking any Session; a plugin waiting on it receives `cancelled`. |
| `operation_notice(description, id, operation, actionId?)` | `open` jumps to the raising Session and records `opened`; `dismiss` removes it and records `dismissed`; `action` behaves like pressing the named button (id from `lst_notice`) and wakes that Session. **Every call requires the user's approval** through `ctx.approval.request`; unless the outcome is `allowed-once` the notice is left unchanged. |

All three are scoped to the caller's Session tree: a notice raised outside that
tree cannot be listed, deleted or operated on.

## Recorded context

Each reaction is a plugin-sourced user message (`cordis-host-runner`) in the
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

## Motion

The layer is clipped to the main Conversation body. A new card enters from the
left (behind the sidebar edge) and slides right into place in 240 ms; a resolved
card slides left behind that edge while its slot collapses in 220 ms, so every
card below moves up instead of jumping. Both respect
`prefers-reduced-motion`.

## Limits

- The card surface, border and text use the host theme tokens
  (`--dsw-specific-menu` + `--dsw-menu-backdrop-filter`, `--dsw-alias-border-l2`,
  `--dsw-alias-label-*`), so light and dark follow the app. Light gets a layered
  drop shadow; dark gets an accent-coloured glow built from the same three
  offset layers as the shadow. The `INFO` / `SUCCESS` / `WARN` / `ERROR` presets
  resolve to `--dsw-alias-state-*` tokens and follow it too; a HEX accent is
  exact in both themes by design.
- `timeout` is in seconds, `0` means never, and the maximum is 604800 (7 days).
  Acting on the card before the deadline cancels the timer, so a notice never
  reports both an action and a timeout.
- Up to 12 unresolved notices are kept in the Host process; older ones fall
  off. Notices are in-memory: restarting DSH clears them.
- The card is 360 px wide by default and shrinks with the column. Anchoring is
  event-driven: one initial measurement, then `ResizeObserver` on the anchor and
  its ancestors, `MutationObserver` for replaced Conversation bodies, and
  `window` resize — coalesced into one animation frame, with no periodic layout
  timer. Only the main Conversation's `[data-conversation-content]` counts; a
  subagent tab in the right sidebar never moves the cards.
- Cards appear on every open page and are removed from all of them once
  resolved. Delivery is event-driven over SSE: the Host pushes the complete
  state on connect and after every change, and `EventSource` reconnects on its
  own. There is no polling; a page without `EventSource` gets one snapshot.
- Opening a card for a subagent Session jumps to that Session's view; if the
  Host cannot resolve the Session, the click is still recorded as `open`.
- A reply is capped at 4000 characters. The card body scrolls after about six
  lines.
