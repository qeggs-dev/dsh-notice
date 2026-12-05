# Plugin API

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
page and the `lst_notice` rows. See [Backgrounds](backgrounds.md).

`ctx.notice.list()` returns the unresolved notices (newest first), and
`ctx.notice.dismiss(id)` removes one without a user reaction, resolving its
result as `cancelled`. Omitting `sessionId` keeps the card and the promise but
records nothing in a Session. Invalid options throw synchronously.
