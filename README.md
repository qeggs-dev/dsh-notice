# Notice cards

A DSH plugin that lets an agent raise a card in the top-left corner of the
conversation window. The user can open the raising Session, dismiss the card,
reply, press a button, answer a question, or let a timeout close it — and every
reaction is recorded in that Session as context.

## Features

- **One tool, `notice`** — a card with a title, body, accent colour, custom
  buttons, multiple-choice questions and an optional timeout.
- **Per-card appearance** — shadow/glow colour and a background image with
  blur, exposure, fit and nine-grid alignment.
- **Recorded reactions** — `open`, `dismiss`, `reply`, `button`, `answered` and
  `timeout` are injected into the Session that raised the notice.
- **Event-driven delivery** — cards appear on every open page over SSE; no
  polling.
- **Live settings page** — **Settings → Notice cards** tunes the card
  appearance and updates open cards immediately.
- **Plugin API** — other plugins can create cards and await the outcome through
  `ctx.notice`.

## Install

1. Open **Plugins** in DSH.
2. **Add plugin** → choose the release tarball (`local-dsh-notice-*.tgz`) or
   this directory.
3. Enable the **Notice cards** row and reload the page once, so the freshly
   installed Client half joins the page.

To build the tarball yourself, see [Development](docs/development.md).

## Quick start

```js
notice({
  description: 'Show the build result',
  notice: 'Build finished in 3m 42s. 214 tests passed.',
  title: 'Build',
  color: 'SUCCESS',
  timeout: 60,
})
```

The call returns as soon as the notice is stored; it does not wait for the
user. The reaction is recorded in the calling Session, so the agent can
continue with it.

## Documentation

| Page | Contents |
|---|---|
| [Tools](docs/tools.md) | `notice`, `lst_notice`, `del_notice`, `operation_notice`, reactions and limits |
| [Settings](docs/settings.md) | The appearance page: dial, tracks, colours, preview and persistence |
| [Backgrounds](docs/backgrounds.md) | Per-card background image: blur, exposure, fit and alignment |
| [Plugin API](docs/api.md) | `ctx.notice.create / list / dismiss` and result fields |
| [Development](docs/development.md) | Repository layout, build and tests |

## Requirements

- A DSH Web UI with Cordis plugin support.
- Node 20+ for tests and the build script.

## Repository

[github.com/qeggs-dev/dsh-notice](https://github.com/qeggs-dev/dsh-notice)
