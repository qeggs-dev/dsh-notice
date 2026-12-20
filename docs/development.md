# Development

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
| `lib/options.js` | Pure validation and settings normalization (unit-tested) |
| `client.js` | Client: `shell.overlay` card stack, click/drag/reply/buttons/choices interactions, event-driven `createNoticeAnchorTracker` |
| `test/` | `node:test` unit tests for `lib/options.js` and the anchor tracker |
| `cordis.patch.yml` | Inserts the `notice` row |
| `locale/*.json` | Plugin Manager title and description |
| `icon.svg` | Plugin icon |

## Icon

`icon.svg` is an original bell-with-unread-badge drawn for this feature. To use
a different mark, replace `icon.svg` — no code change is needed.
