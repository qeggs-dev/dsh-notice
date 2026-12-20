---
name: dsh-notice
description: Install and verify the notice plugin — an agent-raised card in the top-left corner of the DSH Web UI with click-to-open, swipe-to-dismiss, right-click reply, and every reaction recorded in the Session that raised it.
---

# Notice cards

Use this bundle when an agent should be able to surface a notification without
blocking its turn, and learn what the user did with it.

## Install

1. Open **Plugins** in DSH.
2. **Add plugin** → choose `local-dsh-notice-1.0.0.tgz` from this bundle (or the
   `notice/` directory).
3. Confirm the new **Notice cards** row is enabled.
4. Reload the page once: a freshly installed Client half is not part of the page
   that was already open.

## Use

Ask the agent to call `notice` with `description`, `notice`, and optionally
`title` and `color` (`INFO`, `SUCCESS`, `WARN`, `ERROR`, or `#rrggbb`).

## Acceptance

- A card appears in the top-left corner of the conversation window immediately
  (SSE push, no polling), sliding in from behind the sidebar, and shows the
  title, body, Session title and Session id.
- Anchoring is event-driven: the layer starts on the main Conversation body and
  follows sidebar collapse, right-sidebar toggles, window resize, Session switch
  and subagent-tab openings without any periodic layout timer. If the main
  Conversation is hidden it falls back; when it returns the cards re-anchor, and
  opening a subagent tab never moves them into that tab.
- Dismissing a card slides it out to the left while the cards below move up.
- Click the card: the UI switches to the Session that raised it, and that
  Session receives an `open` note.
- Drag the card left past ~70 px: the card leaves, and the Session receives a
  `dismiss` note.
- Right-click the card: a reply box opens; Enter sends, Shift+Enter adds a line,
  Esc cancels. The Session receives a `reply` note quoting the text.
- With two pages open, resolving a card on one removes it from the other within
  ~1.5 s.
- With `timeout: 5`, leave the card alone: a centred progress bar and seconds
  label count down, the card disappears near the deadline, and the Session
  receives a `timeout` note (not `dismissed`).
- With `actions: [{ label: "Confirm" }]`, clicking the button removes the card
  and the Session receives a `button` note carrying the button id and label.
- With `questions`, picking one option per question enables **Submit answers**;
  submitting records an `answered` note listing each question and choice.
- With `timeout: 10`, dismiss the card immediately: the Session receives
  `dismissed` and no `timeout` note arrives later.
- `lst_notice` in a subagent shows the lead's notices, and the lead's next
  `lst_notice` shows the subagent's notice.
- `del_notice` on one of them removes the card and a following `lst_notice` no
  longer lists it.
- `operation_notice` asks for approval; when the decision is not `allowed-once`
  the result says so and the notice remains.
- **Settings → Notice cards** opens the appearance page: a radial dial sets shadow/glow direction and distance (right-click undoes the last drag, and the undo target survives a restart), switch-style grey tracks tune the rest (white thumb in dark mode), the layout group spans both columns, and the preview is pinned on top with light and dark backdrops while only the parameters scroll; changes update open cards immediately and survive a restart; the colour fields default to black (shadow) and the notice accent (glow), and **Default** clears a custom colour. **Restore defaults** resets everything. Those are global defaults — a `notice` call (or `ctx.notice.create`) can pass `shadowColor` / `glowColor` to override one card.
- With `backgroundImage` set to a small `data:image/png;base64,...` URL, the
  card shows the image behind its title, body and controls; the text stays
  readable through the theme-aware scrim, and the card keeps its corner
  radius, shadow/glow and enter/exit motion. Right-click reply and the timer
  still work over the image.
- `backgroundBlur: 20` visibly softens the image; `backgroundExposure: 0.6` is
  darker and `1.6` brighter; `backgroundFit: 'stretch'` distorts a non-square
  image while `'cover'` crops; `backgroundAlign: 'top-left'` keeps that corner
  in view and `'bottom-right'` the opposite one.
- An invalid `backgroundImage` (`ftp://...` or `javascript:...`) makes the
  `notice` call throw; a too-long data URL throws with the 500,000 character
  limit. A notice without `backgroundImage` looks exactly as before.
- Turn the plugin off: the `notice` tool disappears and no card is drawn.

## Plugin API

Another plugin can create the same cards and await the outcome through the Host
service: `inject: ['notice']`, then
`const { id, result } = ctx.notice.create({ notice, title, color, timeout, actions, questions, sessionId, backgroundImage, backgroundBlur, backgroundExposure, backgroundFit, backgroundAlign })`
and `await result`. The background options behave exactly as the tool's: only
`http(s)` or `data:image/...` URLs are accepted, blur clamps to 0-40 px and
exposure to 0.2-2. See docs/api.md in the repository for the outcome fields.
