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
  timeout?: number       // seconds without a reaction before the card closes itself
)
```

The call returns as soon as the notice is stored — it does not wait for the
user. Each notice is addressed (`notice-1`, `notice-2`, …) and names the
Session that raised it: title and id are snapshotted at creation time.

## What the card does

| User action | Result |
|---|---|
| Click the card | Opens the Session that raised it and records `open` there |
| Drag the card to the left (past ~70 px) | Removes it and records `dismiss` |
| Right-click the card | Opens a multi-line reply box: Enter sends, Shift+Enter breaks the line, Esc cancels; the text is recorded as `reply` |
| ✕ button / Backspace | Same as a left swipe |
| `timeout` elapses first | The card closes itself and records `timeout` (the user did not react in time) |

A notice with a `timeout` also draws a countdown at the card's bottom: a
centred, full-width bar in the notice accent plus a seconds label, both
shrinking from the moment the card appears.

## Motion

The layer is clipped to the main Conversation body. A new card enters from the
left (behind the sidebar edge) and slides right into place in 240 ms; a resolved
card slides left behind that edge while its slot collapses in 220 ms, so every
card below moves up instead of jumping. Both respect
`prefers-reduced-motion`.

Recorded context is a plugin-sourced user message (`cordis-host-runner`) in the
originating Session:

- `open` says the user jumped here and is looking at this conversation;
- `dismiss` says the user may not have read the notice, so its content is
  unread and should not be assumed acted upon;
- `reply` quotes the user's own text verbatim, marked as data;
- `timeout` says the user did not react within the requested seconds, so the
  notice closed itself and may never have been read.

Dismissing or opening never wakes an idle Session: the message is injected into
its next admitted step. A reply is real user input, so a live Session receives
it as a follow-up and an unloaded Session is resumed to receive it.

## Limits

- The card surface, border, elevation and text use the host theme tokens
  (`--dsw-specific-menu` + `--dsw-menu-backdrop-filter`, `--dsw-alias-border-l2`,
  `--dsw-elevation-panel`, `--dsw-alias-label-*`), so light and dark follow the
  app. The `INFO` / `SUCCESS` / `WARN` / `ERROR` presets resolve to
  `--dsw-alias-state-*` tokens and follow it too; a HEX accent is exact in both
  themes by design.
- `timeout` is in seconds, `0` means never, and the maximum is 604800 (7 days).
  Acting on the card before the deadline cancels the timer, so a notice never
  reports both an action and a timeout.
- Up to 12 unresolved notices are kept in the Host process; older ones fall
  off. Notices are in-memory: restarting DSH clears them.
- Cards appear on every open page and are removed from all of them once
  resolved. Real-time delivery uses SSE on an `http(s)` page and a 1.5 s poll on
  `dsh-app://app`, so the worst-case latency is about 1.5 s.
- Opening a card for a subagent Session jumps to that Session's view; if the
  Host cannot resolve the Session, the click is still recorded as `open`.
- A reply is capped at 4000 characters. The card body scrolls after about six
  lines.

## Icon

`icon.svg` is an original bell-with-unread-badge drawn for this feature (the
whale mark in `dsh_plugins/dsh-opener/icon.svg` depicts the DSH brand, not
notifications). To use the whale instead, replace `icon.svg` — no code change
is needed.

## Files

| File | Role |
|---|---|
| `index.js` | Host: `notice` tool, notice store, `/dsh-notice/state`, `/dsh-notice/action`, `/dsh-notice/events`, context injection |
| `client.js` | Client: `shell.overlay` card stack, click/drag/reply interactions |
| `cordis.patch.yml` | Inserts the `notice` row |
| `locale/*.json` | Plugin Manager title and description |
| `icon.svg` | Plugin icon |
