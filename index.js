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
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'notice'
export const inject = ['tools', 'webServer', 'sessionController', 'agents']

/** Route prefix owned by this plugin. Not a public HTTP API. */
const BASE = '/dsh-notice'
const STATE_PATH = `${BASE}/state`
const ACTION_PATH = `${BASE}/action`
const EVENTS_PATH = `${BASE}/events`
const SETTINGS_PATH = `${BASE}/settings`

/** Most unresolved notices kept at once; the oldest is dropped beyond this. */
const MAX_NOTICES = 12
const MAX_TITLE = 120
const MAX_BODY = 4000
const MAX_REPLY = 4000
const MAX_DESCRIPTION = 500
/** Longest accepted auto-close delay, in seconds (7 days). */
const MAX_TIMEOUT = 604800
/** Choice limits: buttons on one card, questions on one card, options per question. */
const MAX_ACTIONS = 4
const MAX_QUESTIONS = 4
const MAX_OPTIONS = 8
const MAX_LABEL = 80
const MAX_PROMPT = 300
/** Per-notice background image: URL length and tunable ranges. */
const MAX_BACKGROUND_IMAGE = 500000
const MAX_BACKGROUND_BLUR = 40
const MIN_BACKGROUND_EXPOSURE = 0.2
const MAX_BACKGROUND_EXPOSURE = 2
/** Body bytes embedded in one Session message. */
const QUOTED_BODY = 800
/** Comment cadence that keeps an idle proxy from dropping the stream. */
const HEARTBEAT_MS = 25000
/** Body limit for one action request. */
const MAX_REQUEST_BYTES = 65536

/** Accent presets. The Client resolves each to a theme token. */
const TONES = new Set(['INFO', 'SUCCESS', 'WARN', 'ERROR'])
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const ACTIONS = new Set(['open', 'dismiss', 'reply', 'action', 'answer'])
/** Only a network URL or an inline image may back a card. */
const BACKGROUND_IMAGE = /^(?:https?:\/\/|data:image\/)/i
const BACKGROUND_FITS = new Set(['stretch', 'cover'])
const BACKGROUND_ALIGNS = new Set([
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
])

/** Card appearance defaults; the Settings page overrides them per Host. */
const SETTINGS_DEFAULTS = Object.freeze({
  shadowAngle: 90,
  shadowDistance: 8,
  shadowAnglePrev: 90,
  shadowDistancePrev: 8,
  shadowSpread: 0,
  shadowBlur: 20,
  shadowOpacity: 0.14,
  glowAngle: 0,
  glowDistance: 0,
  glowAnglePrev: 0,
  glowDistancePrev: 0,
  glowSpread: 0,
  glowBlur: 14,
  glowOpacity: 0.14,
  shadowColor: '',
  glowColor: '',
  cardMaxWidth: 360,
  radius: 14,
  cardPadding: 10,
  gap: 10,
  layerPadding: 14,
  backdropBlur: 40,
  enterMs: 240,
  exitMs: 220,
  timerHeight: 2,
})

/** Accepted range of every tunable. */
const SETTINGS_SPEC = Object.freeze({
  shadowAngle: { min: 0, max: 360, integer: true },
  shadowDistance: { min: 0, max: 64, integer: true },
  shadowAnglePrev: { min: 0, max: 360, integer: true },
  shadowDistancePrev: { min: 0, max: 64, integer: true },
  shadowSpread: { min: -24, max: 24, integer: true },
  shadowBlur: { min: 0, max: 100, integer: true },
  shadowOpacity: { min: 0, max: 1, integer: false },
  glowAngle: { min: 0, max: 360, integer: true },
  glowDistance: { min: 0, max: 64, integer: true },
  glowAnglePrev: { min: 0, max: 360, integer: true },
  glowDistancePrev: { min: 0, max: 64, integer: true },
  glowSpread: { min: -24, max: 24, integer: true },
  glowBlur: { min: 0, max: 100, integer: true },
  glowOpacity: { min: 0, max: 1, integer: false },
  shadowColor: { kind: 'color' },
  glowColor: { kind: 'color' },
  cardMaxWidth: { min: 220, max: 600, integer: true },
  radius: { min: 0, max: 32, integer: true },
  cardPadding: { min: 4, max: 24, integer: true },
  gap: { min: 0, max: 32, integer: true },
  layerPadding: { min: 0, max: 40, integer: true },
  backdropBlur: { min: 0, max: 80, integer: true },
  enterMs: { min: 0, max: 1200, integer: true },
  exitMs: { min: 0, max: 1200, integer: true },
  timerHeight: { min: 1, max: 8, integer: true },
})

/**
 * Clamp one stored/patched settings object into the accepted ranges.
 *
 * @param {unknown} raw - persisted or partial settings.
 * @returns {object} a complete settings object.
 */
function normalizeSettings(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const next = {}
  for (const [key, spec] of Object.entries(SETTINGS_SPEC)) {
    if (spec.kind === 'color') {
      const raw = typeof source[key] === 'string' ? source[key].trim() : ''
      next[key] = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw)
        ? raw
        : SETTINGS_DEFAULTS[key]
      continue
    }
    const candidate = typeof source[key] === 'number' && Number.isFinite(source[key])
      ? source[key]
      : SETTINGS_DEFAULTS[key]
    const clamped = Math.min(spec.max, Math.max(spec.min, candidate))
    next[key] = spec.integer === true ? Math.round(clamped) : Math.round(clamped * 100) / 100
  }
  return next
}

/** Where the Settings page persists card appearance. */
function settingsFile() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-notice.json')
}

/** Read the persisted settings, or an empty object. */
function readPersistedSettings() {
  try {
    const parsed = JSON.parse(readFileSync(settingsFile(), 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Persist settings atomically, best effort. */
function persistSettings(next) {
  try {
    const file = settingsFile()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = file + '.' + String(process.pid) + '.tmp'
    writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    console.warn('[notice] cannot persist settings:', error instanceof Error ? error.message : String(error))
  }
}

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
/**
 * Accept only a hex colour; anything else means "use the default".
 *
 * @param {unknown} value - model-supplied colour.
 * @returns {string} the hex colour, or an empty string.
 */
function cleanHex(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return HEX_COLOR.test(text) ? text : ''
}

function cleanColor(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '') return ''
  const upper = text.toUpperCase()
  if (TONES.has(upper)) return upper
  return HEX_COLOR.test(text) ? text : ''
}

/**
 * Clamp one optional numeric option into a range.
 *
 * Anything that is not a finite number means "use the default", matching the
 * other optional numeric arguments (`timeout`, `backgroundBlur`, ...).
 *
 * @param {unknown} value - candidate number.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @param {number} fallback - value used when the argument is absent or invalid.
 * @returns {number} the clamped value.
 */
function cleanNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.min(max, Math.max(min, value))
  return Math.round(clamped * 100) / 100
}

/**
 * Normalize the per-notice background image options.
 *
 * The image itself must be an http(s) URL or an inline `data:image/...` URL;
 * an empty string means "no image". A non-empty value that cannot be a card
 * background is rejected instead of silently dropped, so the caller learns.
 *
 * @param {Record<string, unknown>} value - tool arguments or `create` options.
 * @param {string} prefix - error prefix, e.g. '' for the tool and 'notice.create: ' for the service.
 * @returns {{ backgroundImage: string, backgroundBlur: number, backgroundExposure: number, backgroundFit: string, backgroundAlign: string }} normalized options.
 * @throws when a non-empty image URL is unsupported or too long.
 */
function cleanBackground(value, prefix) {
  const rawImage = typeof value?.backgroundImage === 'string' ? value.backgroundImage.trim() : ''
  let backgroundImage = ''
  if (rawImage !== '') {
    if (!BACKGROUND_IMAGE.test(rawImage)) {
      throw new Error(`${prefix}\`backgroundImage\` must be an http(s) URL or a data:image/... URL, or an empty string for no image.`)
    }
    if (rawImage.length > MAX_BACKGROUND_IMAGE) {
      throw new Error(`${prefix}\`backgroundImage\` is ${String(rawImage.length)} characters; the limit is ${String(MAX_BACKGROUND_IMAGE)}.`)
    }
    backgroundImage = rawImage
  }
  const backgroundFit = typeof value?.backgroundFit === 'string' && BACKGROUND_FITS.has(value.backgroundFit)
    ? value.backgroundFit
    : 'cover'
  const backgroundAlign = typeof value?.backgroundAlign === 'string' && BACKGROUND_ALIGNS.has(value.backgroundAlign)
    ? value.backgroundAlign
    : 'center'
  return {
    backgroundImage,
    backgroundBlur: cleanNumber(value?.backgroundBlur, 0, MAX_BACKGROUND_BLUR, 0),
    backgroundExposure: cleanNumber(value?.backgroundExposure, MIN_BACKGROUND_EXPOSURE, MAX_BACKGROUND_EXPOSURE, 1),
    backgroundFit,
    backgroundAlign,
  }
}

/**
 * Require the standard `description` purpose argument.
 *
 * @param {unknown} args - tool arguments.
 * @returns {string} the trimmed purpose.
 * @throws when it is missing, empty, or too long.
 */
function requirePurpose(args) {
  const description = typeof args?.description === 'string' ? args.description.trim() : ''
  if (description === '') throw new Error('`description` is required: state the purpose of this call.')
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`\`description\` is ${String(description.length)} characters; the limit is ${String(MAX_DESCRIPTION)}.`)
  }
  return description
}

/**
 * Normalize the optional button list.
 *
 * @param {unknown} raw - model-supplied buttons.
 * @returns {Array<{id: string, label: string, variant: string}>} normalized buttons.
 */
function cleanActions(raw) {
  if (!Array.isArray(raw)) return []
  const actions = []
  for (const [index, item] of raw.entries()) {
    if (item === null || typeof item !== 'object') continue
    const value = /** @type {Record<string, unknown>} */ (item)
    const label = cleanText(value.label, MAX_LABEL)
    if (label === '') continue
    const id = cleanText(value.id, 64) || `action-${String(index + 1)}`
    const variant = value.variant === 'primary' || value.variant === 'danger' ? value.variant : 'default'
    actions.push({ id, label, variant })
    if (actions.length >= MAX_ACTIONS) break
  }
  return actions
}

/**
 * Normalize the optional question list. A question without options is dropped.
 *
 * @param {unknown} raw - model-supplied questions.
 * @returns {Array<{id: string, prompt: string, options: Array<{id: string, label: string}>}>} normalized questions.
 */
function cleanQuestions(raw) {
  if (!Array.isArray(raw)) return []
  const questions = []
  for (const [index, item] of raw.entries()) {
    if (item === null || typeof item !== 'object') continue
    const value = /** @type {Record<string, unknown>} */ (item)
    const prompt = cleanText(value.prompt, MAX_PROMPT)
    if (prompt === '') continue
    const id = cleanText(value.id, 64) || `q${String(index + 1)}`
    const options = []
    if (Array.isArray(value.options)) {
      for (const [optionIndex, option] of value.options.entries()) {
        if (option === null || typeof option !== 'object') continue
        const label = cleanText(option.label, MAX_LABEL)
        if (label === '') continue
        options.push({
          id: cleanText(option.id, 64) || `option-${String(optionIndex + 1)}`,
          label,
        })
        if (options.length >= MAX_OPTIONS) break
      }
    }
    if (options.length === 0) continue
    questions.push({ id, prompt, options })
    if (questions.length >= MAX_QUESTIONS) break
  }
  return questions
}

/**
 * Summarize the controls a notice offered, for the timeout record.
 *
 * @param {object} notice - the notice record.
 * @returns {string} one line per offered control, or an empty string.
 */
function choicesDigest(notice) {
  const lines = []
  if (notice.actions.length > 0) {
    lines.push(`Buttons: ${notice.actions.map((action) => `"${action.label}"`).join(', ')}`)
  }
  for (const question of notice.questions) {
    lines.push(`Question: ${question.prompt}`)
    lines.push(`Options: ${question.options.map((option) => `"${option.label}"`).join(', ')}`)
  }
  return lines.join('\n')
}

/**
 * Render the context left by a button click.
 *
 * @param {object} notice - the notice record.
 * @param {{id: string, label: string}} action - the clicked button.
 * @returns {string} message text.
 */
function buttonMessage(notice, action) {
  return [
    `<notice_event action="button" notice_id="${notice.id}" button_id="${action.id}">`,
    `The user clicked the "${action.label}" button on the notice titled "${notice.title}".`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'Take this click as the user\'s response to that notice. It does not widen any approval or permission beyond what the button asked for.',
    '</notice_event>',
  ].join('\n')
}

/**
 * Render the context left by submitted question answers.
 *
 * @param {object} notice - the notice record.
 * @param {Array<{prompt: string, label: string}>} answers - one answer per question.
 * @returns {string} message text.
 */
function answeredMessage(notice, answers) {
  const lines = [
    `<notice_event action="answered" notice_id="${notice.id}">`,
    `The user answered the notice titled "${notice.title}" from the notice card.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    'Answers, verbatim:',
    '<answers>',
  ]
  for (const answer of answers) {
    lines.push(`- ${answer.prompt}`)
    lines.push(`  ${answer.label}`)
  }
  lines.push('</answers>')
  lines.push('Take these answers as the user\'s response to the notice. They do not widen any approval or permission beyond what the notice asked for.')
  lines.push('</notice_event>')
  return lines.join('\n')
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
  const digest = choicesDigest(notice)
  return [
    `<notice_event action="timeout" notice_id="${notice.id}" timeout_seconds="${String(notice.timeout)}">`,
    `The notice titled "${notice.title}" was not opened, dismissed, or replied to within ${String(notice.timeout)} seconds, so it closed itself as timed out.`,
    'The notice said:',
    '<notice_body>',
    clip(notice.notice, QUOTED_BODY),
    '</notice_body>',
    ...(digest === '' ? [] : ['The notice offered these controls:', '<choices>', digest, '</choices>']),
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
  /** Latest Host-side navigation request for the Client, and its sequence. */
  let openRequest = null
  let openSeq = 0
  /** Card appearance, loaded from disk and edited by the Settings page. */
  let settings = normalizeSettings(readPersistedSettings())

  /** The payload every page reconciles from: notices, navigation, and appearance. */
  function statePayload() {
    return { notices: listNotices(), openRequest, settings }
  }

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
    const frame = `data: ${JSON.stringify(statePayload())}\n\n`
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
      shadowColor: notice.shadowColor,
      glowColor: notice.glowColor,
      backgroundImage: notice.backgroundImage,
      backgroundBlur: notice.backgroundBlur,
      backgroundExposure: notice.backgroundExposure,
      backgroundFit: notice.backgroundFit,
      backgroundAlign: notice.backgroundAlign,
      sessionId: notice.sessionId,
      sessionTitle: notice.sessionTitle,
      timeout: notice.timeout,
      expiresAt: notice.timeout > 0 ? notice.ts + notice.timeout * 1000 : 0,
      actions: notice.actions,
      questions: notice.questions,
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
   * Session ids that share one notice list: the caller, its tree root, and
   * every descendant of that root. Without the subagents service the scope is
   * just the caller.
   *
   * @param {{id: string}} agent - the exact calling Agent.
   * @returns {Promise<Set<string>>} session ids in the shared scope.
   */
  async function treeSessionIds(agent) {
    const ids = new Set([agent.id])
    const subagents = ctx.get('subagents')
    if (subagents === undefined) return ids
    try {
      const root = subagents.rootOf(agent)
      if (root !== undefined && root !== null) {
        ids.add(root.id)
        const rows = await subagents.listDescendants(root.id)
        for (const row of rows) if (typeof row?.id === 'string') ids.add(row.id)
      }
    } catch {
      // Fall back to the caller's own Session.
    }
    return ids
  }

  /**
   * The unresolved notices in one shared scope, newest first.
   *
   * @param {Set<string>} ids - session ids in the scope.
   * @returns {Array<object>} public notice rows.
   */
  function sharedNotices(ids) {
    return listNotices().filter((notice) => ids.has(notice.sessionId))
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

  /** Allocate the next notice id. */
  function nextNoticeId() {
    sequence += 1
    return `notice-${String(sequence)}`
  }

  /**
   * Resolve the promise the plugin API attached to a notice, exactly once.
   *
   * @param {object} notice - the notice record.
   * @param {object} outcome - outcome fields merged with `noticeId`.
   */
  function settle(notice, outcome) {
    if (typeof notice.resolve !== 'function') return
    const resolve = notice.resolve
    notice.resolve = undefined
    resolve({ noticeId: notice.id, ...outcome })
  }

  /**
   * Store one notice: enforce the cap, arm its timeout, and publish it.
   *
   * @param {object} record - a fully normalized notice record.
   */
  function addNotice(record) {
    notices.set(record.id, record)
    while (notices.size > MAX_NOTICES) {
      const oldest = notices.keys().next()
      if (oldest.done === true) break
      const evicted = notices.get(oldest.value)
      notices.delete(oldest.value)
      clearTimer(oldest.value)
      if (evicted !== undefined) settle(evicted, { action: 'cancelled', reason: 'evicted' })
    }
    if (record.timeout > 0) {
      const timer = setTimeout(() => expire(record.id), record.timeout * 1000)
      timer.unref?.()
      timers.set(record.id, timer)
    }
    broadcast()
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
    settle(notice, { action: 'timeout', timeoutSeconds: notice.timeout })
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
    let chosenAction
    let answers
    if (action === 'reply') {
      reply = cleanText(payload.text, MAX_REPLY)
      if (reply === '') return { ok: false, error: 'A reply needs some text.' }
    } else if (action === 'action') {
      const actionId = cleanText(payload.actionId, 64)
      chosenAction = notice.actions.find((candidate) => candidate.id === actionId)
      if (chosenAction === undefined) return { ok: false, error: 'This notice has no such button.' }
    } else if (action === 'answer') {
      if (!Array.isArray(payload.answers)) return { ok: false, error: '`answers` must be an array.' }
      if (notice.questions.length === 0) return { ok: false, error: 'This notice has no questions.' }
      answers = []
      for (const question of notice.questions) {
        const given = payload.answers.find((item) => item !== null && typeof item === 'object'
          && cleanText(item.questionId, 64) === question.id)
        if (given === undefined) return { ok: false, error: 'Every question needs an answer.' }
        const optionId = cleanText(given.optionId, 64)
        const option = question.options.find((candidate) => candidate.id === optionId)
        if (option === undefined) return { ok: false, error: `Unknown option for question ${question.id}.` }
        answers.push({ questionId: question.id, prompt: question.prompt, optionId: option.id, label: option.label })
      }
    }

    notices.delete(id)
    clearTimer(id)
    broadcast()

    settle(notice, action === 'reply'
      ? { action: 'reply', text: reply }
      : action === 'open'
        ? { action: 'opened' }
        : action === 'action'
          ? { action: 'button', buttonId: chosenAction.id, label: chosenAction.label }
          : action === 'answer'
            ? { action: 'answered', answers }
            : { action: 'dismissed' })

    const text = action === 'reply'
      ? replyMessage(notice, reply)
      : action === 'open'
        ? openMessage(notice)
        : action === 'action'
          ? buttonMessage(notice, chosenAction)
          : action === 'answer'
            ? answeredMessage(notice, answers)
            : dismissMessage(notice)
    const wakes = action === 'reply' || action === 'action' || action === 'answer'
    const delivery = await deliver(notice.sessionId, text, wakes)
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
      sendJson(res, 200, statePayload())
    },
  }), 'notice: state')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SETTINGS_PATH,
    handler(req, res) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }
      if (req.method === 'GET') {
        lastStateAt = Date.now()
        sendJson(res, 200, { settings })
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, POST' })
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
        settings = normalizeSettings({ ...settings, ...payload })
        persistSettings(settings)
        broadcast()
        sendJson(res, 200, { ok: true, settings })
      })
    },
  }), 'notice: settings')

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
      res.write(`data: ${JSON.stringify(statePayload())}\n\n`)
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
    for (const notice of notices.values()) settle(notice, { action: 'cancelled', reason: 'disposed' })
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

Add \`actions\` for a few labelled buttons, or \`questions\` for one-option-per-question choices: clicking a button or submitting answers closes the notice, records the user's response, and wakes this Session so you can continue with it. A notice may also pass \`shadowColor\` or \`glowColor\` (hex) to override the card's effect colours for that one card; omitted they use the global Settings values (black shadow, accent glow).

A card can also carry a custom background image: pass \`backgroundImage\` (an http(s) URL or a data:image/... URL; empty means none) together with optional \`backgroundBlur\` (0-40 px), \`backgroundExposure\` (0.2-2 brightness), \`backgroundFit\` ('cover' keeps the aspect ratio and crops, 'stretch' fills the card and may distort) and \`backgroundAlign\` (top-left, top, top-right, left, center, right, bottom-left, bottom, bottom-right). A theme-aware scrim keeps the title and body readable over a busy image.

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
        shadowColor: {
          type: 'string',
          description: 'Optional shadow colour for this card as a hex value such as #000000. Omit to use the global Settings shadow colour (black unless changed there).',
        },
        glowColor: {
          type: 'string',
          description: 'Optional glow colour for this card as a hex value such as #7aaaff. Omit to use the card accent (the notice colour), which follows the theme.',
        },
        backgroundImage: {
          type: 'string',
          description: `Optional background image for this card: an http(s) URL or an inline data:image/... URL, up to ${String(MAX_BACKGROUND_IMAGE)} characters. An empty string means no image.`,
        },
        backgroundBlur: {
          type: 'number',
          minimum: 0,
          maximum: MAX_BACKGROUND_BLUR,
          description: `Blur of the background image in px (0-${String(MAX_BACKGROUND_BLUR)}, default 0).`,
        },
        backgroundExposure: {
          type: 'number',
          minimum: MIN_BACKGROUND_EXPOSURE,
          maximum: MAX_BACKGROUND_EXPOSURE,
          description: `Brightness of the background image (${String(MIN_BACKGROUND_EXPOSURE)}-${String(MAX_BACKGROUND_EXPOSURE)}, default 1).`,
        },
        backgroundFit: {
          type: 'string',
          enum: ['stretch', 'cover'],
          description: `How the image fills the card: cover (default) keeps the aspect ratio and crops, stretch fills the card and may distort.`,
        },
        backgroundAlign: {
          type: 'string',
          enum: ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'],
          description: `Which part of the image is kept when cover crops it (default center).`,
        },
        timeout: {
          type: 'integer',
          minimum: 0,
          maximum: MAX_TIMEOUT,
          description: `Auto-close the notice after this many seconds without a user reaction (0 or omitted = never, max ${String(MAX_TIMEOUT)}). On expiry the card disappears and a timeout result is recorded in this Session.`,
        },
        actions: {
          type: 'array',
          maxItems: MAX_ACTIONS,
          description: `Custom buttons at the bottom of the card (up to ${String(MAX_ACTIONS)}). Clicking one closes the notice, records the click as the user's response, and wakes this Session.`,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label'],
            properties: {
              id: { type: 'string', description: 'Stable id reported back as `button_id`; defaults to action-1, action-2, …' },
              label: { type: 'string', description: 'Visible button text, up to 80 characters.' },
              variant: { type: 'string', enum: ['default', 'primary', 'danger'], description: 'Button weight; defaults to `default`.' },
            },
          },
        },
        questions: {
          type: 'array',
          maxItems: MAX_QUESTIONS,
          description: `Multiple-choice questions on the card (up to ${String(MAX_QUESTIONS)}, ${String(MAX_OPTIONS)} options each). The user picks one option per question and submits; the answers close the notice, are recorded as the user's response, and wake this Session.`,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['prompt', 'options'],
            properties: {
              id: { type: 'string', description: 'Stable id; defaults to q1, q2, …' },
              prompt: { type: 'string', description: 'Question text, up to 300 characters.' },
              options: {
                type: 'array',
                minItems: 1,
                maxItems: MAX_OPTIONS,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['label'],
                  properties: {
                    id: { type: 'string', description: 'Stable id; defaults to option-1, option-2, …' },
                    label: { type: 'string', description: 'Visible option text, up to 80 characters.' },
                  },
                },
              },
            },
          },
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
          backgroundImage: { type: 'string' },
          backgroundBlur: { type: 'number' },
          backgroundExposure: { type: 'number' },
          backgroundFit: { type: 'string' },
          backgroundAlign: { type: 'string' },
        },
      },
      render: (args, value) => {
        const session = value.sessionTitle === ''
          ? value.sessionId
          : `"${value.sessionTitle}" (${value.sessionId})`
        const head = value.delivered
          ? `Notice ${value.noticeId} is on screen in ${String(value.pages)} open page(s); it was raised by ${session}.`
          : `Notice ${value.noticeId} is queued for ${session}: no DSH page is open right now, so it will appear when one opens.`
        const autoClose = value.timeoutSeconds > 0
          ? `\nIt closes itself and records a timeout if the user does not act within ${String(value.timeoutSeconds)} s.`
          : ''
        const offered = []
        if (Array.isArray(args?.actions) && args.actions.length > 0) offered.push(`${String(args.actions.length)} button(s)`)
        if (Array.isArray(args?.questions) && args.questions.length > 0) offered.push(`${String(args.questions.length)} question(s)`)
        const controls = offered.length === 0
          ? ''
          : `\nIt offers ${offered.join(' and ')}; a click or the submitted answers are recorded as the user's response and wake this Session.`
        const image = typeof value.backgroundImage === 'string' && value.backgroundImage !== ''
          ? `\nIt draws a custom background image (blur ${String(value.backgroundBlur)} px, exposure ${String(value.backgroundExposure)}, ${String(value.backgroundFit)}, aligned ${String(value.backgroundAlign)}).`
          : ''
        return textBlock(`${head}\nThe user can click it to jump here, swipe it left to dismiss it, or right-click it to reply; each is recorded in this Session.${controls}${image}${autoClose}`)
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

      const rawShadow = typeof args?.shadowColor === 'string' ? args.shadowColor.trim() : ''
      const shadowColor = rawShadow === '' ? '' : cleanHex(rawShadow)
      if (rawShadow !== '' && shadowColor === '') {
        throw new Error('`shadowColor` must be a hex colour such as #000000.')
      }
      const rawGlow = typeof args?.glowColor === 'string' ? args.glowColor.trim() : ''
      const glowColor = rawGlow === '' ? '' : cleanHex(rawGlow)
      if (rawGlow !== '' && glowColor === '') {
        throw new Error('`glowColor` must be a hex colour such as #7aaaff.')
      }
      const background = cleanBackground(args, '')
      const title = cleanText(args?.title, MAX_TITLE)
      const rawTimeout = typeof args?.timeout === 'number' && Number.isFinite(args.timeout) ? Math.round(args.timeout) : 0
      const timeout = Math.max(0, Math.min(rawTimeout, MAX_TIMEOUT))
      const actions = cleanActions(args?.actions)
      if (Array.isArray(args?.actions) && args.actions.length > 0 && actions.length === 0) {
        throw new Error('`actions` needs at least one button with a non-empty label.')
      }
      const questions = cleanQuestions(args?.questions)
      if (Array.isArray(args?.questions) && args.questions.length > 0 && questions.length === 0) {
        throw new Error('`questions` needs at least one question with a prompt and one labelled option.')
      }
      const sessionTitle = await titleOf(sessionId, exec.signal)

      const record = {
        id: nextNoticeId(),
        seq: sequence,
        ts: Date.now(),
        title,
        notice: body,
        color,
        shadowColor,
        glowColor,
        ...background,
        sessionId,
        sessionTitle,
        timeout,
        actions,
        questions,
      }
      addNotice(record)

      const pages = pageCount()
      return {
        noticeId: record.id,
        sessionId,
        sessionTitle,
        pages,
        delivered: pages > 0,
        timeoutSeconds: timeout,
        ...background,
      }
    },
  })

  /* ------------------------------------------------------------------ */
  /* Inspection and control tools                                        */
  /* ------------------------------------------------------------------ */

  ctx.tools.register({
    name: 'lst_notice',
    description: `List every unresolved notice raised by this Session or by any Session in its subagent tree. A lead and its subagents share one list, so a subagent sees the lead's notices and the lead sees theirs. Use it before del_notice or operation_notice: notice ids, button ids and option ids come from here.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description'],
      properties: {
        description: {
          type: 'string',
          description: `One-line purpose of this call, at most ${String(MAX_DESCRIPTION)} characters.`,
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['notices'],
        properties: {
          notices: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => {
        if (value.notices.length === 0) return textBlock('No unresolved notices in this Session tree.')
        const lines = value.notices.map((notice) => {
          const title = notice.title === '' ? '(untitled)' : `"${notice.title}"`
          const left = notice.timeout > 0 ? ` · ${String(notice.expiresInSeconds)}s left` : ''
          const body = notice.text.length > 180 ? `${notice.text.slice(0, 180)}…` : notice.text
          const buttons = notice.actions.length === 0
            ? ''
            : `\n  buttons: ${notice.actions.map((action) => `${action.id}=${action.label}`).join(', ')}`
          const questions = notice.questions.length === 0
            ? ''
            : `\n  questions: ${notice.questions.map((question) => `${question.id}: ${question.prompt} [${question.options.map((option) => option.label).join(' / ')}]`).join(' | ')}`
          return `- ${notice.id} · ${title} · ${notice.color} · raised by ${notice.sessionTitle === '' ? notice.sessionId : notice.sessionTitle}${left}\n  ${body}${buttons}${questions}`
        })
        return textBlock([`Unresolved notices in this Session tree (${String(value.notices.length)}):`, ...lines].join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      requirePurpose(args)
      const agent = exec?.agent
      if (agent === undefined) throw new Error('This tool only works inside an agent turn.')
      const ids = await treeSessionIds(agent)
      const rows = sharedNotices(ids).map((notice) => ({
        ...notice,
        ...(notice.timeout > 0
          ? { expiresInSeconds: Math.max(0, Math.round((notice.expiresAt - Date.now()) / 1000)) }
          : {}),
      }))
      return { notices: rows }
    },
  })

  ctx.tools.register({
    name: 'del_notice',
    description: `Remove one unresolved notice from this Session tree's shared list without recording a user reaction. The card disappears from every open page and no Session is woken; a plugin waiting on that notice receives a cancelled result. Only notices raised inside the caller's own tree can be deleted.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'id'],
      properties: {
        description: {
          type: 'string',
          description: `One-line purpose of this call, at most ${String(MAX_DESCRIPTION)} characters.`,
        },
        id: {
          type: 'string',
          description: 'The notice id reported by lst_notice, such as notice-3.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'id'],
        properties: {
          ok: { type: 'boolean' },
          id: { type: 'string' },
          title: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => textBlock(value.ok
        ? `Removed ${value.id}${value.title === '' ? '' : ` ("${value.title}")`}.`
        : `Not removed: ${value.error}`),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      requirePurpose(args)
      const agent = exec?.agent
      if (agent === undefined) throw new Error('This tool only works inside an agent turn.')
      const id = cleanText(args?.id, 64)
      const notice = notices.get(id)
      if (notice === undefined) return { ok: false, id, error: 'No unresolved notice with that id.' }
      const ids = await treeSessionIds(agent)
      if (!ids.has(notice.sessionId)) return { ok: false, id, error: 'That notice belongs to another Session tree.' }
      notices.delete(id)
      clearTimer(id)
      broadcast()
      settle(notice, { action: 'cancelled', reason: 'deleted-by-tool' })
      return { ok: true, id, title: notice.title }
    },
  })

  ctx.tools.register({
    name: 'operation_notice',
    description: `Open or dismiss a notice, or click one of its buttons, on the user's behalf. Every call needs the user's approval: without an allowed-once decision the notice is left unchanged. 'open' also asks the open DSH page to switch to the Session that raised the notice; 'dismiss' removes it silently; 'action' behaves like pressing the named button and wakes the Session with the result. Use lst_notice first.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'id', 'operation'],
      properties: {
        description: {
          type: 'string',
          description: `One-line purpose of this call, at most ${String(MAX_DESCRIPTION)} characters.`,
        },
        id: {
          type: 'string',
          description: 'The notice id from lst_notice, such as notice-3.',
        },
        operation: {
          type: 'string',
          enum: ['open', 'dismiss', 'action'],
          description: 'open = jump to the raising Session and record opened; dismiss = remove and record dismissed; action = click a button.',
        },
        actionId: {
          type: 'string',
          description: 'Button id from lst_notice; required when operation is action.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'id', 'operation'],
        properties: {
          ok: { type: 'boolean' },
          id: { type: 'string' },
          operation: { type: 'string' },
          sessionId: { type: 'string' },
          buttonId: { type: 'string' },
          delivered: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => textBlock(value.ok
        ? `Notice ${value.id}: ${value.operation}${value.buttonId === undefined ? '' : ` (${value.buttonId})`} completed and recorded in ${value.sessionId ?? 'its Session'}.`
        : `Notice ${value.id}: ${value.operation} not performed — ${value.error}`),
    },
    isConcurrencySafe: () => true,
    timeoutMs: 600000,
    async execute(args, exec) {
      requirePurpose(args)
      const agent = exec?.agent
      if (agent === undefined) throw new Error('This tool only works inside an agent turn.')
      const id = cleanText(args?.id, 64)
      const operation = args?.operation
      if (operation !== 'open' && operation !== 'dismiss' && operation !== 'action') {
        throw new Error('`operation` must be open, dismiss, or action.')
      }
      const notice = notices.get(id)
      if (notice === undefined) return { ok: false, id, operation, error: 'No unresolved notice with that id.' }
      const ids = await treeSessionIds(agent)
      if (!ids.has(notice.sessionId)) return { ok: false, id, operation, error: 'That notice belongs to another Session tree.' }

      let chosen
      if (operation === 'action') {
        const actionId = cleanText(args?.actionId, 64)
        if (actionId === '') return { ok: false, id, operation, error: '`actionId` is required when operation is action.' }
        chosen = notice.actions.find((candidate) => candidate.id === actionId)
        if (chosen === undefined) {
          const available = notice.actions.map((candidate) => candidate.id).join(', ')
          return { ok: false, id, operation, error: `This notice has no button "${actionId}". Available: ${available === '' ? 'none' : available}.` }
        }
      }

      const approval = ctx.get('approval')
      if (approval === undefined || typeof approval.request !== 'function') {
        return { ok: false, id, operation, error: 'The approval service is unavailable; the notice is unchanged.' }
      }
      const title = notice.title === '' ? notice.id : `"${notice.title}"`
      let outcome
      try {
        outcome = await approval.request({
          agent,
          toolName: 'operation_notice',
          reason: `Act on notice ${notice.id}: ${operation}${chosen === undefined ? '' : ` (${chosen.label})`}`,
          displayReason: {
            en: `Act on notice ${title}: ${operation}${chosen === undefined ? '' : ` (${chosen.label})`}`,
            zh: `操作通知${title}：${operation === 'open' ? '跳转' : operation === 'dismiss' ? '取消' : '点击按钮'}${chosen === undefined ? '' : `（${chosen.label}）`}`,
          },
          signal: exec.signal,
        })
      } catch (error) {
        return { ok: false, id, operation, error: `Approval failed: ${error instanceof Error ? error.message : String(error)}` }
      }
      if (outcome !== 'allowed-once') {
        return { ok: false, id, operation, error: `Not approved (${outcome}); the notice is unchanged.` }
      }

      notices.delete(id)
      clearTimer(id)
      if (operation === 'open') {
        openSeq += 1
        openRequest = { seq: openSeq, sessionId: notice.sessionId, ts: Date.now() }
      }
      broadcast()
      settle(notice, operation === 'action'
        ? { action: 'button', buttonId: chosen.id, label: chosen.label }
        : { action: operation === 'open' ? 'opened' : 'dismissed' })
      const text = operation === 'open'
        ? openMessage(notice)
        : operation === 'dismiss' ? dismissMessage(notice) : buttonMessage(notice, chosen)
      const delivery = await deliver(notice.sessionId, text, operation === 'action')
      return {
        ok: true,
        id,
        operation,
        sessionId: notice.sessionId,
        ...(chosen === undefined ? {} : { buttonId: chosen.id }),
        delivered: delivery.delivered,
      }
    },
  })

  /* ------------------------------------------------------------------ */
  /* Plugin interface                                                    */
  /* ------------------------------------------------------------------ */

  /**
   * Create a notice from another plugin and wait for its outcome.
   *
   * The returned `result` promise settles exactly once with
   * `{ action: 'button' | 'answered' | 'opened' | 'dismissed' | 'reply' | 'timeout' | 'cancelled' }`
   * plus `noticeId` and the action-specific fields. Pass `sessionId` to have
   * reactions recorded in that Session like the `notice` tool does; without it
   * the notice is still shown and the promise still resolves.
   *
   * @param {object} options - notice content and behaviour.
   * @param {string} options.notice - card body (required).
   * @param {string} [options.title] - card title.
   * @param {string} [options.color] - INFO | SUCCESS | WARN | ERROR | #rrggbb.
   * @param {string} [options.shadowColor] - optional per-card shadow colour (hex).
   * @param {string} [options.glowColor] - optional per-card glow colour (hex).
   * @param {string} [options.backgroundImage] - optional background image: http(s) or data:image URL; '' = none.
   * @param {number} [options.backgroundBlur] - background blur in px, 0-40 (default 0).
   * @param {number} [options.backgroundExposure] - background brightness, 0.2-2 (default 1).
   * @param {'stretch'|'cover'} [options.backgroundFit] - image fit; 'cover' (default) crops, 'stretch' fills and may distort.
   * @param {'top-left'|'top'|'top-right'|'left'|'center'|'right'|'bottom-left'|'bottom'|'bottom-right'} [options.backgroundAlign] - crop anchor (default 'center').
   * @param {number} [options.timeout] - seconds before it closes itself.
   * @param {Array<object>} [options.actions] - custom buttons.
   * @param {Array<object>} [options.questions] - one-option-per-question choices.
   * @param {string} [options.sessionId] - Session that reactions are recorded in.
   * @param {string} [options.sessionTitle] - display title for that Session.
   * @param {string} [options.source] - caller label kept on the record.
   * @returns {{ id: string, result: Promise<object> }} handle; `result` resolves once.
   */
  function createNotice(options) {
    const value = options ?? {}
    const body = cleanText(value.notice, MAX_BODY)
    if (body === '') throw new Error('notice.create: `notice` must be a non-empty string.')
    const title = cleanText(value.title, MAX_TITLE)
    const rawColor = typeof value.color === 'string' ? value.color.trim() : ''
    const color = rawColor === '' ? 'INFO' : cleanColor(rawColor)
    if (color === '') throw new Error('notice.create: `color` must be a preset or a hex colour.')
    const rawTimeout = typeof value.timeout === 'number' && Number.isFinite(value.timeout) ? Math.round(value.timeout) : 0
    const timeout = Math.max(0, Math.min(rawTimeout, MAX_TIMEOUT))
    const rawShadow = typeof value.shadowColor === 'string' ? value.shadowColor.trim() : ''
    const shadowColor = rawShadow === '' ? '' : cleanHex(rawShadow)
    if (rawShadow !== '' && shadowColor === '') {
      throw new Error('notice.create: `shadowColor` must be a hex colour.')
    }
    const rawGlow = typeof value.glowColor === 'string' ? value.glowColor.trim() : ''
    const glowColor = rawGlow === '' ? '' : cleanHex(rawGlow)
    if (rawGlow !== '' && glowColor === '') {
      throw new Error('notice.create: `glowColor` must be a hex colour.')
    }
    const background = cleanBackground(value, 'notice.create: ')
    const actions = cleanActions(value.actions)
    if (Array.isArray(value.actions) && value.actions.length > 0 && actions.length === 0) {
      throw new Error('notice.create: `actions` needs at least one button with a non-empty label.')
    }
    const questions = cleanQuestions(value.questions)
    if (Array.isArray(value.questions) && value.questions.length > 0 && questions.length === 0) {
      throw new Error('notice.create: `questions` needs at least one question with a prompt and one labelled option.')
    }
    const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : ''
    const sessionTitle = cleanText(value.sessionTitle, MAX_TITLE)

    let resolve
    const result = new Promise((settleResult) => { resolve = settleResult })
    const record = {
      id: nextNoticeId(),
      seq: sequence,
      ts: Date.now(),
      title,
      notice: body,
      color,
      shadowColor,
      glowColor,
      ...background,
      sessionId,
      sessionTitle,
      timeout,
      actions,
      questions,
      resolve,
      source: cleanText(value.source, 80),
    }
    addNotice(record)
    if (sessionId !== '' && sessionTitle === '') {
      void titleOf(sessionId).then((resolved) => {
        if (resolved === '') return
        const live = notices.get(record.id)
        if (live === undefined) return
        live.sessionTitle = resolved
        broadcast()
      })
    }
    return { id: record.id, result }
  }

  ctx.provide('notice', {
    create: createNotice,
    /** The unresolved notices, newest first. */
    list: () => listNotices(),
    /**
     * Remove a notice without a user reaction.
     *
     * @param {string} id - notice id.
     * @returns {boolean} whether it was still unresolved.
     */
    dismiss(id) {
      const notice = notices.get(cleanText(id, 64))
      if (notice === undefined) return false
      notices.delete(notice.id)
      clearTimer(notice.id)
      broadcast()
      settle(notice, { action: 'cancelled', reason: 'dismissed-by-caller' })
      return true
    },
  })
}
