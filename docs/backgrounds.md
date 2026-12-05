# Backgrounds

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

```js
notice({
  description: 'Show the release banner',
  notice: 'v1.2.0 is live.',
  backgroundImage: 'https://example.com/banner.png',
  backgroundBlur: 8,
  backgroundExposure: 0.9,
  backgroundFit: 'cover',
  backgroundAlign: 'center',
})
```

The layer is decorative (`pointer-events: none`): it sits behind the title,
body, buttons, timer and reply box, inherits the card's corner radius and
clipping, and moves with the card, so drag and enter/exit motion are unchanged.
A theme-aware scrim fades toward the bottom so text stays readable on a busy
image; it mixes the card surface colour, so it follows light and dark themes.
A card without `backgroundImage` renders exactly as before.

Only `http(s)` or `data:image/...` URLs are accepted. `backgroundBlur` clamps
to 0-40 and `backgroundExposure` to 0.2-2; `backgroundFit` falls back to
`cover` and `backgroundAlign` to `center` for an unknown value.
