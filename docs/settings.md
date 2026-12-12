# Settings

Open **Settings → Notice cards** to tune the card without editing code. The
page is split into two groups; the preview is pinned at the top, and only the
parameter columns scroll.

## Light shadow and dark glow

- A radial dial sets **direction** (angle) and **distance** (radius) in one
  drag. Drag anywhere on the disc, or use the arrow keys. **Right-click** a dial
  to undo its last drag; the undo target is saved with the settings, so it
  survives a restart.
- The remaining sliders are rounded tracks with decorative ticks: spread,
  size (blur), opacity and an optional colour. The tracks use DSH's neutral
  grey; the thumb is white in dark mode. Click a number to type it directly —
  the value next to a track, or the angle and distance under a dial: Enter
  commits, Esc reverts, and clicking elsewhere commits.
- The shadow is black and the glow follows the notice accent unless a colour is
  chosen. The light shadow and the dark glow use the same three-layer
  mechanism; only the colour differs.
- A live preview sits on light and dark backdrops so both effects are visible.

## Layout and motion

Max width, corner radius, card padding, stack gap, layer padding, backdrop
blur, enter/exit duration and countdown bar height. This group spans the full
width of the settings grid.

## Global defaults

These values are the global defaults shown for reference: every notice uses
them unless its own `shadowColor` / `glowColor` (tool or `ctx.notice.create`)
overrides the effect colour for that card.

Changes apply live to every open page — the Host broadcasts the saved values
over the same SSE stream — and persist in
`$DSH_HOME/plugin-data/dsh-notice.json`. **Restore defaults** resets every
value.

## Per-notice colours

A single card can override its effect colours:

```js
notice({
  description: 'Show the deploy result',
  notice: 'Deployment finished.',
  shadowColor: '#1f2937',
  glowColor: '#7aaaff',
})
```

Invalid hex values are rejected; omit the fields to use the global settings.
