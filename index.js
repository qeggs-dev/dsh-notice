/**
 * `@local/dsh-notice` — top-left notice cards for the DSH Web UI.
 *
 * The Host half owns three things:
 *
 * 1. **One tool, `notice`.** An agent call stores a notice with its title,
 *    body, accent colour and the calling Session's identity (id + title).
 *    The tool returns immediately; the card is the user's to act on.
 * 2. **A list of unresolved notices.** The Client asks for it (and subscribes
 *    to it on plain-http pages), so a card appears on every open page — even
 *    one opened later — and disappears everywhere when it is resolved.
 * 3. **Three user reactions.** `open` (the card was clicked, the page jumped to
 *    the Session), `dismiss` (the card was swiped left) and `reply` (the user
 *    typed an answer in the card). Each reaction is recorded in the initiating
 *    Session as a plugin-sourced user message, so the model learns what the
 *    user did instead of guessing why a notice went quiet.
 *
 * Reactions never widen authority: a reply is the user's own text, and neither
 * opening nor dismissing a notice authorises anything else.
 *
 * @module @local/dsh-notice
 */

import { randomUUID } from 'node:crypto'

export const name = 'notice'
export const inject = ['tools', 'webServer', 'sessionController', 'agents']

/** Route prefix owned by this plugin. Not a public HTTP API. */
const BASE = '/dsh-notice'
const STATE_PATH = `${BASE}/state`
const ACTION_PATH = `${BASE}/action`
const EVENTS_PATH = `${BASE}/events`

/** Most unresolved notices kept at once; the oldest is dropped beyond this. */
const MAX_NOTICES = 12
const MAX_TITLE = 120
const MAX_BODY = 4000
const MAX_REPLY = 4000
const MAX_DESCRIPTION = 500
/** Longest accepted auto-close delay, in seconds (7 days). */
const MAX_TIMEOUT = 604800
/** Body bytes embedded in one Session message. */
const QUOTED_BODY = 800
/** Comment cadence that keeps an idle proxy from dropping the stream. */
const HEARTBEAT_MS = 25000
/** Body limit for one action request. */
const MAX_REQUEST_BYTES = 65536

/** Accent presets. The Client resolves each to a theme token. */
const TONES = new Set(['INFO', 'SUCCESS', 'WARN', 'ERROR'])
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const ACTIONS = new Set(['open', 'dismiss', 'reply'])

/** One model-facing text block. */
function textBlock(text) {
  return [{ type: 'text', text }]
}

/**
 * Trim one string and clamp its length.
 *
 * @param {unknown} value - candidate text.
 * @param {number} limit - maximum accepted length.
 * @returns {string} trimmed text, or an empty string.
 */
function cleanText(value, limit) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text.length > limit ? text.slice(0, limit) : text
}

/**
 * Cut a string to a bound, appending an explicit marker.
 *
 * @param {string} text - source text.
 * @param {number} max - character bound.
 * @returns {string} the bounded text.
 */
function clip(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…（已截断 ${text.length - max} 字符）`
}

/**
 * Normalize the `color` argument to a preset name or a hex literal.
 *
 * @param {unknown} value - model-supplied colour.
 * @returns {string} the normalized colour, or an empty string when invalid.
 */
function cleanColor(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '') return ''
  const upper = text.toUpperCase()
  if (TONES.has(upper)) return upper
  return HEX_COLOR.test(text) ? text : ''
}

/** Render one JSON response. */
function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

/**
 * Read a bounded JSON body from one request.
 *
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<object | undefined>} parsed body, or undefined when invalid.
 */
function readJson(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let done = false
    req.on('data', (chunk) => {
      if (done) return
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        done = true
        req.destroy()
        resolve(undefined)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(value !== null && typeof value === 'object' ? value : undefined)
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', () => {
      if (done) return
      done = true
      resolve(undefined)
    })
  })
}

/**
 * Read a session title out of one projection-values record.
 *
 * @param {unknown} values - projection values keyed by projection name.
 * @returns {string} the title, or an empty string.
 */
function titleFromValues(values) {
  if (values === null || typeof values !== 'object') return ''
  const raw = values.title
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  if (raw !== null && typeof raw === 'object') {
    for (const key of ['val', 'value', 'title']) {
      const inner = raw[key]
      if (typeof inner === 'string' && inner.trim() !== '') return inner.trim()
    }
  }
  return ''
}

/**
 * Render the context one dismissal leaves in the initiating Session.
 *
 * @param {object} notice - the notice record.
 * @returns {string} message text.
 */
function dismissMessage(notice) {
  return [
    `<notice_event action="dismissed" notice_id="${notice.id}">`,
    `The user swiped away the notice titled "${notice.title}" without opening it.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'The user did not necessarily read or act on it. Treat its content as unread: if it still matters, restate it in your next reply, or choose another way to surface it. Do not assume the user agreed to anything the notice proposed.',
    '</notice_event>',
  ].join('\n')
}

/**
 * Render the context one card click leaves in the initiating Session.
 *
 * @param {object} notice - the notice record.
 * @returns {string} message text.
 */
function openMessage(notice) {
  return [
    `<notice_event action="opened" notice_id="${notice.id}">`,
    `The user clicked the notice titled "${notice.title}" and jumped to this Session, so they are now looking at this conversation.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'Continue here; anything the notice asked for can be discussed in this Session.',
    '</notice_event>',
  ].join('\n')
}

/**
 * Render the context one reply leaves in the initiating Session.
 *
 * @param {object} notice - the notice record.
 * @param {string} reply - the user's own text.
 * @returns {string} message text.
 */
function replyMessage(notice, reply) {
  return [
    `<notice_event action="replied" notice_id="${notice.id}">`,
    `The user replied to the notice titled "${notice.title}" from the notice card.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'The user\'s reply, verbatim:',
    '<user_reply>',
    reply.replaceAll('</user_reply>', '<\\/user_reply>'),
    '</user_reply>',
    'Treat this reply as the user\'s response to that notice. It does not widen any approval or permission beyond what the user actually asked for.',
    '</notice_event>',
  ].join('\n')
}

/**
 * Render the context a notice leaves when its own timeout closes it.
 *
 * @param {object} notice - the notice record.
 * @returns {string} message text.
 */
function timeoutMessage(notice) {
  return [
    `<notice_event action="timeout" notice_id="${notice.id}" timeout_seconds="${String(notice.timeout)}">`,
    `The notice titled "${notice.title}" was not opened, dismissed, or replied to within ${String(notice.timeout)} seconds, so it closed itself as timed out.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'The user may not have seen it. Do not treat it as read or acted upon; if it still matters, surface it again or restate it in your next reply.',
    '</notice_event>',
  ].join('\n')
}

/**
 * Register the notice tool, the notice store, and the transport.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  /** Unresolved notices, oldest first. */
  const notices = new Map()
  /** Auto-close timers, by notice id. */
  const timers = new Map()
  /** Open SSE responses; one entry per connected page. */
  const subscribers = new Set()
  /** Monotonic notice number, used in ids. */
  let sequence = 0
  /** Last time a page asked for the list; polling is a live page too. */
  let lastStateAt = 0

  /**
   * How many pages can currently show a notice.
   *
   * The Desktop shell loads the page from `dsh-app://app`, where `EventSource`
   * cannot stream from the loopback listener, so those pages only appear as
   * recent polls. An SSE subscriber is exact; a fresh poll is at least one.
   *
   * @returns {number} reachable pages.
   */
  function pageCount() {
    const pollingRecently = Date.now() - lastStateAt < 6000
    return Math.max(subscribers.size, pollingRecently ? 1 : 0)
  }

  /**
   * Tell every open page what the current list is.
   *
   * Full-state frames keep pages in sync without a delta protocol: a page that
   * joined late, missed a frame, or loaded from `dsh-app://app` reconciles the
   * same list from one poll.
   */
  function broadcast() {
    if (subscribers.size === 0) return
    const frame = `data: ${JSON.stringify({ notices: listNotices() })}\n\n`
    for (const response of [...subscribers]) {
      try {
        response.write(frame)
      } catch {
        subscribers.delete(response)
      }
    }
  }

  /** The unresolved notices, newest first. */
  function listNotices() {
    const rows = [...notices.values()].reverse().map((notice) => ({
      id: notice.id,
      seq: notice.seq,
      ts: notice.ts,
      title: notice.title,
      text: notice.notice,
      color: notice.color,
      sessionId: notice.sessionId,
      sessionTitle: notice.sessionTitle,
      timeout: notice.timeout,
      expiresAt: notice.timeout > 0 ? notice.ts + notice.timeout * 1000 : 0,
    }))
    return rows
  }

  /**
   * Resolve one Session's display title without failing the call.
   *
   * A projection read is cheapest; the log scan covers a session whose
   * projection cache is cold. An empty title is valid (a brand-new session).
   *
   * @param {string} sessionId - the initiating Session.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<string>} the title, or an empty string.
   */
  async function titleOf(sessionId, signal) {
    try {
      if (typeof ctx.sessionController.projections === 'function') {
        const value = await ctx.sessionController.projections({ sessionId }, signal)
        const title = titleFromValues(value?.values)
        if (title !== '') return title
      }
    } catch {
      // Fall through to the log scan.
    }
    try {
      const inspection = await ctx.sessionController.inspect(sessionId, signal)
      const events = Array.isArray(inspection?.events) ? inspection.events : []
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (event?.type === 'session/title' && typeof event.data?.title === 'string') {
          const title = event.data.title.trim()
          if (title !== '') return title
        }
      }
    } catch {
      // A missing title is not an error.
    }
    return ''
  }

  /**
   * Put one plugin-authored message into a Session.
   *
   * A loaded Agent receives `inject` for observational reactions (logged as
   * `agent/inbox/spliced`, no turn is started) and `followup` for a reply,
   * which is real user input and should wake the Session. A cold Session is
   * resumed only for a reply; telling an idle, unloaded Session that a card was
   * dismissed is not worth starting a turn.
   *
   * @param {string} sessionId - target Session.
   * @param {string} text - message body.
   * @param {boolean} wake - whether the Session should continue with a turn.
   * @returns {Promise<{ delivered: boolean, resumed: boolean }>} delivery facts.
   */
  async function deliver(sessionId, text, wake) {
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      // A non-user source keeps the Chat row collapsed as plugin context
      // instead of faking something the human typed into the composer.
      source: { kind: 'cordis-host-runner' },
    }
    const agent = ctx.agents.get(sessionId)
    if (agent !== undefined) {
      try {
        if (wake && typeof agent.followup === 'function') agent.followup(message)
        else if (typeof agent.inject === 'function') agent.inject(message)
        else return { delivered: false, resumed: false }
        return { delivered: true, resumed: false }
      } catch {
        // Fall through to the cold path (a reply) or report failure.
      }
    }
    if (!wake) return { delivered: false, resumed: false }
    try {
      await ctx.sessionController.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: message.content,
      })
      return { delivered: true, resumed: true }
    } catch {
      return { delivered: false, resumed: false }
    }
  }

  /** Drop one notice's auto-close timer, if it has one. */
  function clearTimer(id) {
    const timer = timers.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(id)
  }

  /**
   * Close one notice because its timeout elapsed, and record the outcome.
   *
   * The notice is removed first, so a page that is polling cannot re-show it;
   * the timeout note is observational (`inject`, no turn) like a dismissal.
   *
   * @param {string} id - notice id.
   */
  function expire(id) {
    const notice = notices.get(id)
    if (notice === undefined) return
    timers.delete(id)
    notices.delete(id)
    broadcast()
    void deliver(notice.sessionId, timeoutMessage(notice), false)
  }

  /**
   * Apply one user reaction: drop the notice, then record it in its Session.
   *
   * @param {object} payload - parsed request body.
   * @returns {Promise<{ ok: boolean, action?: string, sessionId?: string, delivered?: boolean, error?: string }>} outcome.
   */
  async function applyAction(payload) {
    const id = cleanText(payload.id, 64)
    const action = typeof payload.action === 'string' ? payload.action : ''
    if (!ACTIONS.has(action)) return { ok: false, error: `Unknown action: ${JSON.stringify(action)}.` }
    if (id === '') return { ok: false, error: '`id` is required.' }
    const notice = notices.get(id)
    if (notice === undefined) return { ok: false, error: 'This notice is already resolved.' }

    let reply
    if (action === 'reply') {
      reply = cleanText(payload.text, MAX_REPLY)
      if (reply === '') return { ok: false, error: 'A reply needs some text.' }
    }

    notices.delete(id)
    clearTimer(id)
    broadcast()

    const text = action === 'reply'
      ? replyMessage(notice, reply)
      : action === 'open' ? openMessage(notice) : dismissMessage(notice)
    const delivery = await deliver(notice.sessionId, text, action === 'reply')
    return { ok: true, action, sessionId: notice.sessionId, delivered: delivery.delivered }
  }

  /* ------------------------------------------------------------------ */
  /* Transport                                                           */
  /* ------------------------------------------------------------------ */

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    handler(req, res) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' })
        res.end()
        return
      }
      lastStateAt = Date.now()
      sendJson(res, 200, { notices: listNotices() })
    },
  }), 'notice: state')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ACTION_PATH,
    handler(req, res) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      if (String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
        sendJson(res, 415, { ok: false, error: 'Expected application/json.' })
        return
      }
      void readJson(req).then((payload) => {
        if (payload === undefined) {
          sendJson(res, 400, { ok: false, error: 'Malformed JSON body.' })
          return
        }
        return applyAction(payload).then(
          (result) => sendJson(res, result.ok ? 200 : 409, result),
          (error) => sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) }),
        )
      })
    },
  }), 'notice: actions')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: EVENTS_PATH,
    handler(req, res) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' })
        res.end()
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write('retry: 2000\n\n')
      res.write(`data: ${JSON.stringify({ notices: listNotices() })}\n\n`)
      subscribers.add(res)
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
          subscribers.delete(res)
        }
      }, HEARTBEAT_MS)
      heartbeat.unref?.()
      const release = () => {
        clearInterval(heartbeat)
        subscribers.delete(res)
      }
      req.on('close', release)
      res.on('close', release)
      res.on('error', release)
    },
  }), 'notice: event stream')

  ctx.effect(() => () => {
    for (const response of [...subscribers]) {
      try {
        response.end()
      } catch {
        // Already closed.
      }
    }
    subscribers.clear()
    notices.clear()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }, 'notice: dispose streams')

  /* ------------------------------------------------------------------ */
  /* Tool                                                                */
  /* ------------------------------------------------------------------ */

  ctx.tools.register({
    name: 'notice',
    description: `Show a notice card in the top-left corner of the conversation window in the DSH Web UI. The card names the Session that raised it (id and title) and stays until the user acts: clicking it jumps to that Session, dragging it left dismisses it, right-clicking opens a reply box. Each reaction is recorded in that same Session as context, so you learn whether the user opened, ignored, or answered the notice.

The call returns as soon as the notice is stored; it does not wait for the user. If no page is open, the notice is kept and appears when one opens. With \`timeout\`, an untouched card closes itself after that many seconds and records a timeout result in the same Session, so you can tell "no reaction" apart from "ignored".`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'notice'],
      properties: {
        description: {
          type: 'string',
          description: `One-line purpose of this tool call, at most ${MAX_DESCRIPTION} characters. Recorded with the call, not drawn on the card.`,
        },
        notice: {
          type: 'string',
          description: `The notice body shown on the card, up to ${MAX_BODY} characters. Plain text; line breaks are preserved.`,
        },
        title: {
          type: 'string',
          description: 'Card title, up to 120 characters. Defaults to a localized "Notice".',
        },
        color: {
          type: 'string',
          description: 'Accent colour: INFO, SUCCESS, WARN, ERROR, or a hex colour such as #2f7fd1. Defaults to INFO.',
        },
        timeout: {
          type: 'integer',
          minimum: 0,
          maximum: MAX_TIMEOUT,
          description: `Auto-close the notice after this many seconds without a user reaction (0 or omitted = never, max ${String(MAX_TIMEOUT)}). On expiry the card disappears and a timeout result is recorded in this Session.`,
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['noticeId', 'sessionId', 'sessionTitle', 'pages', 'delivered', 'timeoutSeconds'],
        properties: {
          noticeId: { type: 'string' },
          sessionId: { type: 'string' },
          sessionTitle: { type: 'string' },
          pages: { type: 'integer' },
          delivered: { type: 'boolean' },
          timeoutSeconds: { type: 'integer' },
        },
      },
      render: (_args, value) => {
        const session = value.sessionTitle === ''
          ? value.sessionId
          : `"${value.sessionTitle}" (${value.sessionId})`
        const head = value.delivered
          ? `Notice ${value.noticeId} is on screen in ${String(value.pages)} open page(s); it was raised by ${session}.`
          : `Notice ${value.noticeId} is queued for ${session}: no DSH page is open right now, so it will appear when one opens.`
        const autoClose = value.timeoutSeconds > 0
          ? `\nIt closes itself and records a timeout if the user does not act within ${String(value.timeoutSeconds)} s.`
          : ''
        return textBlock(`${head}\nThe user can click it to jump here, swipe it left to dismiss it, or right-click it to reply; each is recorded in this Session.${autoClose}`)
      },
    },
    isConcurrencySafe: () => true,
    timeoutMs: 20000,
    async execute(args, exec) {
      const agent = exec?.agent
      const sessionId = typeof agent?.id === 'string' ? agent.id : ''
      if (sessionId === '') throw new Error('This tool only works inside an agent turn: the notice needs a Session to report back to.')

      const description = typeof args?.description === 'string' ? args.description.trim() : ''
      if (description === '') throw new Error('`description` is required: state the purpose of this notice.')
      if (description.length > MAX_DESCRIPTION) throw new Error(`\`description\` is ${String(description.length)} characters; the limit is ${String(MAX_DESCRIPTION)}.`)

      const body = cleanText(args?.notice, MAX_BODY)
      if (body === '') throw new Error('`notice` is required: the card needs a body.')

      const rawColor = typeof args?.color === 'string' ? args.color.trim() : ''
      const color = rawColor === '' ? 'INFO' : cleanColor(rawColor)
      if (color === '') {
        throw new Error('`color` must be a hex colour (such as #2f7fd1) or one of INFO / SUCCESS / WARN / ERROR.')
      }

      const title = cleanText(args?.title, MAX_TITLE)
      const rawTimeout = typeof args?.timeout === 'number' && Number.isFinite(args.timeout) ? Math.round(args.timeout) : 0
      const timeout = Math.max(0, Math.min(rawTimeout, MAX_TIMEOUT))
      const sessionTitle = await titleOf(sessionId, exec.signal)

      sequence += 1
      const record = {
        id: `notice-${String(sequence)}`,
        seq: sequence,
        ts: Date.now(),
        title,
        notice: body,
        color,
        sessionId,
        sessionTitle,
        timeout,
      }
      notices.set(record.id, record)
      while (notices.size > MAX_NOTICES) {
        const oldest = notices.keys().next()
        if (oldest.done === true) break
        notices.delete(oldest.value)
        clearTimer(oldest.value)
      }
      if (timeout > 0) {
        const timer = setTimeout(() => expire(record.id), timeout * 1000)
        timer.unref?.()
        timers.set(record.id, timer)
      }
      broadcast()

      const pages = pageCount()
      return {
        noticeId: record.id,
        sessionId,
        sessionTitle,
        pages,
        delivered: pages > 0,
        timeoutSeconds: timeout,
      }
    },
  })
}
