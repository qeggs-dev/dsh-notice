/**
 * Client half of the `notice` plugin.
 *
 * One `shell.overlay` entry owns a fixed top-left stack of notice cards:
 *
 * - it subscribes to the Host's notice list (SSE on an http(s) page, a 1.5 s
 *   poll everywhere, so a `dsh-app://app` page still stays in sync),
 * - a click opens the Session that raised the notice and reports `open`,
 * - a leftward pointer drag removes the card and reports `dismiss`,
 * - a right-click turns the card into a small reply box; Enter sends,
 *   Shift+Enter breaks the line, Esc cancels, and the text goes back as `reply`,
 * - every card names its Session (title and id), and disappears from all pages
 *   once it is resolved.
 *
 * Reporting is the whole point: the Host records the reaction in the Session
 * that raised the notice, so the model learns what the user did with it.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-notice',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    const STATE_PATH = '/dsh-notice/state'
    const ACTION_PATH = '/dsh-notice/action'
    const EVENTS_PATH = '/dsh-notice/events'
    const NS = 'notice'
    /** Leftward travel, in px, that dismisses a card. */
    const SWIPE_THRESHOLD = 70
    /** Characters turned away from a reply by the textarea. */
    const MAX_REPLY = 4000

    const EN = {
      defaultTitle: 'Notice',
      region: 'Notices',
      from: 'From',
      untitled: 'Untitled session',
      hint: 'Click to open · drag left to dismiss · right-click to reply',
      replyPlaceholder: 'Reply to this notice…',
      send: 'Send',
      sending: 'Sending…',
      cancel: 'Cancel',
      dismiss: 'Dismiss this notice',
      open: 'Open the session that raised this notice',
      delete: 'Dismiss',
      timeoutProgress: 'Time left before this notice closes',
      secondsSuffix: 's',
      sendAnswers: 'Submit answers',
    }
    const ZH = {
      defaultTitle: '通知',
      region: '通知',
      from: '来自',
      untitled: '未命名会话',
      hint: '点击跳转 · 左划忽略 · 右键回复',
      replyPlaceholder: '回复这条通知…',
      send: '发送',
      sending: '发送中…',
      cancel: '取消',
      dismiss: '忽略这条通知',
      open: '打开发起这条通知的会话',
      delete: '忽略',
      timeoutProgress: '距离自动关闭的剩余时间',
      secondsSuffix: ' 秒',
      sendAnswers: '提交答案',
    }

    /**
     * Register this plugin's own strings and bind a translator, falling back to
     * a local dictionary when the locale service is unavailable.
     *
     * @param {object} ctx - the Client plugin context.
     * @returns {(key: string) => string} translator.
     */
    function makeTranslator(ctx) {
      let bound = null
      try {
        ctx?.locale?.register(NS, 'en', EN)
        ctx?.locale?.register(NS, 'zh', ZH)
        bound = ctx?.locale?.bind(NS) ?? null
      } catch {
        bound = null
      }
      let zh = false
      try {
        zh = (navigator.language || 'en').toLowerCase().startsWith('zh')
      } catch {
        zh = false
      }
      const fallback = zh ? ZH : EN
      return (key) => {
        try {
          const value = bound?.(key)
          if (typeof value === 'string' && value !== '' && value !== key) return value
        } catch {
          // Fall through to the local dictionary.
        }
        return fallback[key] ?? key
      }
    }

    /**
     * Preset accents, resolved by CSS per theme.
     *
     * The light palette lightens the state colour toward white (the user wants
     * quiet presets on a light surface); dark keeps the host state colour as
     * is. A HEX accent bypasses this and stays exact.
     */
    const TONES = {
      INFO: 'var(--dsh-notice-info, var(--dsw-alias-state-business-primary, #2f7fd1))',
      SUCCESS: 'var(--dsh-notice-success, var(--dsw-alias-state-success-primary, #2f9e68))',
      WARN: 'var(--dsh-notice-warn, var(--dsw-alias-state-warn-primary, #d29404))',
      ERROR: 'var(--dsh-notice-error, var(--dsw-alias-state-error-primary, #d24b4b))',
    }

    /**
     * Resolve the notice accent: a literal hex, or a preset theme token.
     *
     * @param {string} color - wire colour.
     * @returns {string} a CSS colour.
     */
    function accentOf(color) {
      if (typeof color === 'string' && color.startsWith('#')) return color
      return TONES[color] ?? TONES.INFO
    }

    /**
     * Coerce one wire record into a notice this component can render.
     *
     * @param {unknown} raw - one list item.
     * @returns {object|null} notice or null.
     */
    function noticeOf(raw) {
      if (raw === null || typeof raw !== 'object') return null
      const value = /** @type {Record<string, unknown>} */ (raw)
      if (typeof value.id !== 'string' || value.id === '') return null
      return {
        id: value.id,
        seq: typeof value.seq === 'number' ? value.seq : 0,
        ts: typeof value.ts === 'number' ? value.ts : 0,
        title: typeof value.title === 'string' ? value.title : '',
        text: typeof value.text === 'string' ? value.text : '',
        color: typeof value.color === 'string' ? value.color : 'INFO',
        sessionId: typeof value.sessionId === 'string' ? value.sessionId : '',
        sessionTitle: typeof value.sessionTitle === 'string' ? value.sessionTitle : '',
        timeout: typeof value.timeout === 'number' ? value.timeout : 0,
        expiresAt: typeof value.expiresAt === 'number' ? value.expiresAt : 0,
        actions: Array.isArray(value.actions)
          ? value.actions
            .filter((action) => action !== null && typeof action === 'object' && typeof action.label === 'string' && action.label !== '')
            .map((action, index) => ({
              id: typeof action.id === 'string' && action.id !== '' ? action.id : `action-${String(index + 1)}`,
              label: action.label,
              variant: action.variant === 'primary' || action.variant === 'danger' ? action.variant : 'default',
            }))
          : [],
        questions: Array.isArray(value.questions)
          ? value.questions
            .filter((question) => question !== null && typeof question === 'object' && typeof question.prompt === 'string')
            .map((question, index) => ({
              id: typeof question.id === 'string' && question.id !== '' ? question.id : `q${String(index + 1)}`,
              prompt: question.prompt,
              options: Array.isArray(question.options)
                ? question.options
                  .filter((option) => option !== null && typeof option === 'object' && typeof option.label === 'string' && option.label !== '')
                  .map((option, optionIndex) => ({
                    id: typeof option.id === 'string' && option.id !== '' ? option.id : `option-${String(optionIndex + 1)}`,
                    label: option.label,
                  }))
                : [],
            }))
            .filter((question) => question.options.length > 0)
          : [],
      }
    }

    /** Styles are scoped by class; only host theme tokens and literal accents. */
    const CSS = `
.dsh-notice-layer {
  position: fixed;
  top: 14px;
  left: 14px;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  box-sizing: border-box;
  width: min(360px, calc(100vw - 28px));
  max-height: calc(100vh - 28px);
  /* The clip is the Conversation's left edge, so a card slides in from behind
     the sidebar and leaves behind it again instead of painting over it. */
  overflow: hidden;
  pointer-events: none;
}
.dsh-notice-slot {
  display: grid;
  /* One bounded column: an implicit auto track would size to the card's
     max-content width and push the card past the 344px stack. */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 1fr;
  width: min(360px, 100%);
  margin-bottom: 10px;
  transition: grid-template-rows 220ms ease, margin-bottom 220ms ease;
}
.dsh-notice-slot:last-child {
  margin-bottom: 0;
}
.dsh-notice-slot.is-leaving {
  grid-template-rows: 0fr;
  margin-bottom: 0;
}
.dsh-notice-slot-inner {
  min-width: 0;
  min-height: 0;
}
.dsh-notice-slot.is-leaving > .dsh-notice-slot-inner {
  /* Clips the card while its row collapses, so the cards below slide up. */
  overflow: hidden;
}
.dsh-notice-card {
  --dsh-notice-info: color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, #ffffff);
  --dsh-notice-success: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, #ffffff);
  --dsh-notice-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, #ffffff);
  --dsh-notice-error: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, #ffffff);
  pointer-events: auto;
  outline: none;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.10),
    0 8px 20px rgba(15, 23, 42, 0.14),
    0 22px 48px rgba(15, 23, 42, 0.10);
  transition: box-shadow 140ms ease, background 140ms ease;
  animation: dsh-notice-enter 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes dsh-notice-enter {
  from {
    transform: translateX(-120%);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}
/* Dark keeps the host state colours unchanged; only the light palette softens. */
body[data-ds-dark-theme] .dsh-notice-card {
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 22%, transparent),
    inset 0 0 22px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 10%, transparent),
    0 0 14px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 14%, transparent),
    0 10px 28px rgba(0, 0, 0, 0.5);
  --dsh-notice-info: var(--dsw-alias-state-business-primary);
  --dsh-notice-success: var(--dsw-alias-state-success-primary);
  --dsh-notice-warn: var(--dsw-alias-state-warn-primary);
  --dsh-notice-error: var(--dsw-alias-state-error-primary);
}
.dsh-notice-card:hover {
  background: color-mix(in srgb, var(--dsh-notice-accent, transparent) 3.5%, var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff)));
  box-shadow:
    0 2px 4px rgba(15, 23, 42, 0.12),
    0 12px 28px rgba(15, 23, 42, 0.18),
    0 30px 64px rgba(15, 23, 42, 0.12);
}
body[data-ds-dark-theme] .dsh-notice-card:hover {
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 30%, transparent),
    inset 0 0 28px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 14%, transparent),
    0 0 22px color-mix(in srgb, var(--dsh-notice-accent, #7aaaff) 20%, transparent),
    0 14px 34px rgba(0, 0, 0, 0.55);
}
.dsh-notice-card:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.dsh-notice-timer {
  position: relative;
  height: 2px;
  margin: 0 -12px -10px;
  background: var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  overflow: hidden;
}
.dsh-notice-timer-fill {
  position: absolute;
  inset: 0 auto 0 0;
  height: 100%;
  transition: width 250ms linear;
}
@media (prefers-reduced-motion: reduce) {
  .dsh-notice-timer-fill { transition: none; }
}
.dsh-notice-icon-button {
  flex: none;
  width: 20px;
  height: 20px;
  margin: 0 -2px 0 0;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.6;
}
.dsh-notice-icon-button:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
  color: var(--dsw-alias-label-primary);
  opacity: 1;
}
.dsh-notice-icon-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}
.dsh-notice-reply {
  width: 100%;
  box-sizing: border-box;
  min-height: 38px;
  max-height: 120px;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  resize: none;
  overflow-y: auto;
  user-select: text;
}
.dsh-notice-reply:focus {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 0;
  border-color: transparent;
}
.dsh-notice-button {
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 18px;
  padding: 3px 11px;
  border-radius: 8px;
  cursor: pointer;
}
.dsh-notice-button[aria-disabled="true"] {
  cursor: default;
  opacity: 0.55;
}
.dsh-notice-button-secondary {
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-primary);
}
.dsh-notice-button-secondary:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
}
.dsh-notice-button-primary {
  border: 1px solid var(--dsw-alias-state-business-primary, #2f7fd1);
  background: var(--dsw-alias-state-business-primary, #2f7fd1);
  color: var(--dsw-alias-bg-base, #fff);
}
.dsh-notice-button-accent {
  border: 1px solid color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 55%, transparent);
  background: color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 14%, transparent);
  color: var(--dsw-alias-label-primary);
}
.dsh-notice-button-accent:hover {
  background: color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 20%, transparent);
}
.dsh-notice-button-danger {
  border: 1px solid var(--dsw-alias-state-error-primary, #d24b4b);
  background: var(--dsw-alias-state-error-primary, #d24b4b);
  color: var(--dsw-static-neutral-00, #ffffff);
}
@media (prefers-reduced-motion: reduce) {
  .dsh-notice-card { animation: none !important; }
  .dsh-notice-slot { transition: none !important; }
}
`

    /** A small bell that inherits `currentColor`. */
    function BellGlyph({ color }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          'aria-hidden': true,
          style: { display: 'block', flex: 'none', color },
        },
        h('path', {
          d: 'M8 1.9a3.6 3.6 0 0 0-3.6 3.6v2.4c0 .6-.2 1.2-.6 1.7l-.5.7c-.3.4 0 .9.5.9h8.4c.5 0 .8-.5.5-.9l-.5-.7a2.7 2.7 0 0 1-.6-1.7V5.5A3.6 3.6 0 0 0 8 1.9Z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M6.3 12.9a1.8 1.8 0 0 0 3.4 0',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
      )
    }

    /**
     * One notice card: title, body, sender, and the three interactions.
     *
     * @param {object} props - card props supplied by the layer.
     * @returns {object} React element.
     */
    function NoticeCard({ card, t, onOpen, onDismiss, onReply, onToggleReply, onDraft, onAction, onAnswer, openSession }) {
      const [offset, setOffset] = useState(0)
      const [dragging, setDragging] = useState(false)
      const [answers, setAnswers] = useState({})
      const drag = useRef(null)
      const suppressClickUntil = useRef(0)
      const replyRef = useRef(null)
      const notice = card.notice
      const accent = accentOf(notice.color)
      const title = notice.title === '' ? t('defaultTitle') : notice.title
      const sessionTitle = notice.sessionTitle === '' ? t('untitled') : notice.sessionTitle
      const timed = notice.timeout > 0 && notice.expiresAt > 0
      const totalMs = notice.timeout * 1000
      const [remainingMs, setRemainingMs] = useState(() => timed
        ? Math.max(0, Math.min(totalMs, notice.expiresAt - Date.now()))
        : 0)

      // Recompute the countdown from the Host's deadline so the bar is right even
      // for a page that joined late; the Host owns the actual close.
      useEffect(() => {
        if (!(notice.timeout > 0) || !(notice.expiresAt > 0)) return undefined
        const total = notice.timeout * 1000
        const tick = () => setRemainingMs(Math.max(0, Math.min(total, notice.expiresAt - Date.now())))
        tick()
        const timer = window.setInterval(tick, 250)
        return () => window.clearInterval(timer)
      }, [notice.timeout, notice.expiresAt])

      const secondsLeft = Math.ceil(remainingMs / 1000)
      const progress = timed && totalMs > 0 ? remainingMs / totalMs : 0
      const allAnswered = notice.questions.every((question) => answers[question.id] !== undefined)

      /** Send one answer per question and close the card. */
      const submitAnswers = () => {
        if (!allAnswered || card.busy) return
        const submitted = notice.questions.map((question) => ({
          questionId: question.id,
          optionId: answers[question.id],
        }))
        onAnswer(card, submitted)
      }

      useEffect(() => {
        if (!card.replyOpen) return undefined
        const element = replyRef.current
        if (element === null) return undefined
        element.focus()
        try {
          element.setSelectionRange(element.value.length, element.value.length)
        } catch {
          // Selection is a nicety.
        }
        return undefined
      }, [card.replyOpen])

      /** True for the card's own controls, which must not start a drag or click. */
      function isControl(target) {
        return target instanceof window.Element &&
          target.closest('button, a, input, textarea, select') !== null
      }

      const onPointerDown = (event) => {
        if (event.button !== 0 || card.replyOpen || card.busy || card.leaving) return
        if (isControl(event.target)) return
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        setDragging(true)
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Capture is a nicety; the card's own listeners still see the drag.
        }
      }

      const onPointerMove = (event) => {
        const current = drag.current
        if (current === null || current.pointerId !== event.pointerId) return
        const dx = event.clientX - current.x
        const dy = event.clientY - current.y
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) current.moved = true
        // Only leftward travel moves the card; a right drag leaves it in place.
        setOffset(Math.min(0, dx))
      }

      const endDrag = (event) => {
        const current = drag.current
        if (current === null || current.pointerId !== event.pointerId) return
        drag.current = null
        setDragging(false)
        const dx = event.clientX - current.x
        const dy = event.clientY - current.y
        if (current.moved) suppressClickUntil.current = Date.now() + 260
        if (dx <= -SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
          setOffset(-420)
          onDismiss(card)
          return
        }
        setOffset(0)
      }

      const onClick = (event) => {
        if (card.replyOpen || card.busy || card.leaving) return
        if (isControl(event.target)) return
        if (Date.now() < suppressClickUntil.current) return
        openSession(notice.sessionId)
        onOpen(card)
      }

      const onContextMenu = (event) => {
        event.preventDefault()
        if (card.replyOpen || card.busy || card.leaving) return
        onToggleReply(card)
      }

      const onKeyDown = (event) => {
        if (card.replyOpen || isControl(event.target)) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openSession(notice.sessionId)
          onOpen(card)
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          onDismiss(card)
        }
        if (event.key === 'r' || event.key === 'R') {
          event.preventDefault()
          onToggleReply(card)
        }
      }

      const onTextKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onToggleReply(card)
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          if (!card.busy && card.draft.trim() !== '') onReply(card)
        }
      }

      const onTextInput = (event) => {
        const element = event.currentTarget
        element.style.height = 'auto'
        element.style.height = `${String(Math.min(element.scrollHeight, 120))}px`
      }

      const style = {
        display: 'flex',
        flexDirection: 'column',
        gap: 7,
        boxSizing: 'border-box',
        padding: '10px 12px 10px',
        borderRadius: 14,
        color: 'var(--dsw-alias-label-primary, #1f1f1f)',
        // The surface, border and elevation come from the theme (see CSS):
        // `--dsw-alias-bg-overlay` is an overlay scrim, not a surface, and is a
        // mid grey in the dark palette. Only the accent is per notice.
        '--dsh-notice-accent': accent,
        transform: card.leaving ? 'translateX(-120%)' : `translateX(${String(offset)}px)`,
        opacity: card.leaving ? 0 : 1,
        transition: dragging ? 'none' : 'transform 200ms ease, opacity 200ms ease',
        cursor: card.replyOpen ? 'default' : dragging ? 'grabbing' : 'pointer',
        userSelect: card.replyOpen ? 'text' : 'none',
        touchAction: 'pan-y',
        font: 'inherit',
        overflow: 'hidden',
      }

      return h(
        'div',
        {
          className: 'dsh-notice-card',
          role: 'button',
          tabIndex: 0,
          'aria-label': `${title} — ${t('open')}`,
          title: t('hint'),
          style,
          onClick,
          onContextMenu,
          onKeyDown,
          onPointerDown,
          onPointerMove,
          onPointerUp: endDrag,
          onPointerCancel: endDrag,
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
          h(
            'span',
            {
              'aria-hidden': true,
              style: {
                flex: 'none',
                width: 22,
                height: 22,
                borderRadius: 7,
                display: 'grid',
                placeItems: 'center',
                background: `color-mix(in srgb, ${accent} 14%, transparent)`,
                color: accent,
              },
            },
            h(BellGlyph, { color: accent }),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                minWidth: 0,
                fontSize: 13,
                fontWeight: 600,
                letterSpacing: '0.01em',
                lineHeight: '18px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            },
            title,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-notice-icon-button',
              title: t('dismiss'),
              'aria-label': t('dismiss'),
              onClick: (event) => {
                event.stopPropagation()
                onDismiss(card)
              },
              onPointerDown: (event) => event.stopPropagation(),
            },
            '✕',
          ),
        ),
        h(
          'div',
          {
            style: {
              fontSize: 12.5,
              lineHeight: 1.5,
              color: 'var(--dsw-alias-label-secondary, #555555)',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              maxHeight: '6.2em',
              overflowY: 'auto',
              userSelect: 'text',
            },
          },
          notice.text,
        ),
        notice.questions.length > 0
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  paddingTop: 1,
                  maxHeight: '38vh',
                  overflowY: 'auto',
                },
                onClick: (event) => event.stopPropagation(),
                onPointerDown: (event) => event.stopPropagation(),
              },
              notice.questions.map((question) => h(
                'div',
                { key: question.id, style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                h('div', {
                  style: { fontSize: 12.5, fontWeight: 600, lineHeight: 1.45, overflowWrap: 'anywhere' },
                }, question.prompt),
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
                  question.options.map((option) => {
                    const picked = answers[question.id] === option.id
                    return h('button', {
                      key: option.id,
                      type: 'button',
                      'aria-pressed': picked,
                      onClick: (event) => {
                        event.stopPropagation()
                        setAnswers((current) => ({ ...current, [question.id]: option.id }))
                      },
                      style: {
                        font: 'inherit',
                        fontSize: 11.5,
                        lineHeight: '18px',
                        padding: '3px 9px',
                        borderRadius: 999,
                        cursor: 'pointer',
                        border: `1px solid ${picked ? accent : 'var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3))'}`,
                        background: picked
                          ? `color-mix(in srgb, ${accent} 16%, var(--dsw-specific-menu, #ffffff))`
                          : 'transparent',
                        color: 'var(--dsw-alias-label-primary, #1f1f1f)',
                        fontWeight: picked ? 600 : 400,
                      },
                    }, picked ? `✓ ${option.label}` : option.label)
                  }),
                ),
              )),
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: 1 } },
                h('button', {
                  type: 'button',
                  className: 'dsh-notice-button dsh-notice-button-accent',
                  'aria-disabled': !allAnswered || card.busy ? 'true' : 'false',
                  onClick: (event) => {
                    event.stopPropagation()
                    submitAnswers()
                  },
                }, t('sendAnswers')),
              ),
            )
          : null,
        notice.actions.length > 0
          ? h(
              'div',
              {
                style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, paddingTop: 1 },
                onClick: (event) => event.stopPropagation(),
                onPointerDown: (event) => event.stopPropagation(),
              },
              notice.actions.map((action) => h('button', {
                key: action.id,
                type: 'button',
                className: `dsh-notice-button ${action.variant === 'primary'
                  ? 'dsh-notice-button-primary'
                  : action.variant === 'danger'
                    ? 'dsh-notice-button-danger'
                    : 'dsh-notice-button-secondary'}`,
                'aria-disabled': card.busy ? 'true' : 'false',
                onClick: (event) => {
                  event.stopPropagation()
                  if (!card.busy) onAction(card, action)
                },
              }, action.label)),
            )
          : null,
        card.replyOpen
          ? h(
              'div',
              {
                style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 1 },
                onClick: (event) => event.stopPropagation(),
                onPointerDown: (event) => event.stopPropagation(),
              },
              h('textarea', {
                ref: replyRef,
                className: 'dsh-notice-reply',
                value: card.draft,
                maxLength: MAX_REPLY,
                rows: 2,
                placeholder: t('replyPlaceholder'),
                'aria-label': t('replyPlaceholder'),
                onChange: (event) => onDraft(card, event.target.value),
                onInput: onTextInput,
                onKeyDown: onTextKeyDown,
              }),
              card.error === ''
                ? null
                : h(
                    'div',
                    {
                      role: 'alert',
                      style: { fontSize: 11, lineHeight: 1.4, color: 'var(--dsw-alias-state-error-primary, #d24b4b)' },
                    },
                    card.error,
                  ),
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-notice-button dsh-notice-button-secondary',
                    onClick: () => onToggleReply(card),
                  },
                  t('cancel'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-notice-button dsh-notice-button-primary',
                    'aria-disabled': card.busy || card.draft.trim() === '' ? 'true' : 'false',
                    onClick: () => {
                      if (!card.busy && card.draft.trim() !== '') onReply(card)
                    },
                  },
                  card.busy ? t('sending') : t('send'),
                ),
              ),
            )
          : null,
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              minWidth: 0,
              fontSize: 10.5,
              lineHeight: 1.4,
              color: 'var(--dsw-alias-label-secondary, #666666)',
            },
          },
          h('span', { style: { flex: 'none', opacity: 0.75 } }, t('from')),
          h(
            'span',
            {
              style: {
                minWidth: 0,
                flex: '1 1 auto',
                fontWeight: 500,
                color: 'var(--dsw-alias-label-primary, #1f1f1f)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              title: sessionTitle,
            },
            sessionTitle,
          ),
          h('span', { style: { flex: 'none', opacity: 0.35 } }, '·'),
          h(
            'span',
            {
              style: {
                minWidth: 0,
                flex: '0 1 auto',
                maxWidth: '46%',
                fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
                fontSize: 10,
                opacity: 0.8,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              title: notice.sessionId,
            },
            notice.sessionId,
          ),
          timed
            ? h('span', {
                style: {
                  flex: 'none',
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--dsw-alias-label-primary, #1f1f1f)',
                },
                title: t('timeoutProgress'),
              }, `${String(secondsLeft)}${t('secondsSuffix')}`)
            : null,
        ),
        timed
          ? h(
              'div',
              {
                className: 'dsh-notice-timer',
                role: 'progressbar',
                'aria-label': t('timeoutProgress'),
                'aria-valuemin': 0,
                'aria-valuemax': notice.timeout,
                'aria-valuenow': secondsLeft,
                'aria-valuetext': `${String(secondsLeft)}${t('secondsSuffix')} / ${String(notice.timeout)}${t('secondsSuffix')}`,
              },
              h('div', {
                className: 'dsh-notice-timer-fill',
                style: { width: `${String(Math.round(progress * 100))}%`, background: accent },
              }),
            )
          : null,
      )
    }

    /**
     * The overlay entry: keeps the notice list in sync and owns user actions.
     *
     * @param {{ t: (key: string) => string, openSession: (sessionId: string) => void }} props - injected dependencies.
     * @returns {object} React element.
     */
    function NoticeLayer({ t, openSession }) {
      const [cards, setCards] = useState([])
      /**
       * The Conversation content rectangle. The cards belong inside the chat
       * column, not at the window's top-left, so the layer is anchored to the
       * body the Conversation package marks with `data-conversation-content`.
       * That body persists across Session switches and does not scroll itself
       * (its child does), so a fixed layer tracks it without following scroll.
       */
      const [anchor, setAnchor] = useState(null)

      useLayoutEffect(() => {
        let observer = null
        let observed = null

        /** Re-read the main Conversation body and publish its rect. */
        const measure = () => {
          // Only the main Conversation counts. A subagent tab in the right
          // sidebar renders its own `data-conversation-content` body, which can
          // be larger than the chat column; picking the largest visible one
          // moves the cards into that pane instead of the main Session.
          const target = [...document.querySelectorAll('[data-conversation-content]')]
            .find((node) => node instanceof HTMLElement
              && node.offsetParent !== null
              && node.closest('[data-slot="main.conversation"]') !== null)
          if (target === undefined) {
            setAnchor((previous) => (previous === null ? previous : null))
            return
          }
          const { left, top, width, height } = target.getBoundingClientRect()
          if (width <= 0 || height <= 0) {
            setAnchor((previous) => (previous === null ? previous : null))
            return
          }
          // Follow the user's conversation-width control immediately instead
          // of waiting for the periodic position fallback below.
          if (observer !== null && observed !== target) {
            observer.disconnect()
            observer.observe(target)
            observed = target
          }
          setAnchor((previous) => {
            if (previous !== null
              && Math.abs(previous.left - left) < 0.5
              && Math.abs(previous.top - top) < 0.5
              && Math.abs(previous.width - width) < 0.5
              && Math.abs(previous.height - height) < 0.5) return previous
            return { left, top, width, height }
          })
        }

        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => measure())
        }
        measure()
        const frame = window.requestAnimationFrame(measure)
        // Sidebar collapse, panel toggles, and window moves are not all resize
        // events of this element, so a cheap periodic rect read keeps up.
        const timer = window.setInterval(measure, 1000)
        window.addEventListener('resize', measure)
        return () => {
          window.cancelAnimationFrame(frame)
          window.clearInterval(timer)
          window.removeEventListener('resize', measure)
          if (observer !== null) observer.disconnect()
        }
      }, [])

      /** Reconcile the Host's list, keeping per-card UI state for surviving ids. */
      const lastOpenSeq = useRef(0)
      const apply = useCallback((payload) => {
        const list = Array.isArray(payload?.notices) ? payload.notices : []
        // `operation_notice` can ask the page to jump; ignore a stale request
        // so a page opened long afterwards does not navigate on its own.
        const request = payload?.openRequest
        if (request !== null && typeof request === 'object'
          && typeof request.seq === 'number' && request.seq > lastOpenSeq.current) {
          lastOpenSeq.current = request.seq
          if (typeof request.ts !== 'number' || Date.now() - request.ts < 10000) {
            openSession(typeof request.sessionId === 'string' ? request.sessionId : '')
          }
        }
        setCards((previous) => {
          const previousById = new Map(previous.map((card) => [card.id, card]))
          const next = []
          for (const raw of list) {
            const notice = noticeOf(raw)
            if (notice === null) continue
            const existing = previousById.get(notice.id)
            next.push(existing === undefined
              ? { id: notice.id, notice, replyOpen: false, draft: '', busy: false, error: '', leaving: false }
              : { ...existing, notice })
          }
          // A card that is already animating out stays until its timer removes
          // it; a card the Host resolved (timeout, or another page's action)
          // plays the same exit instead of vanishing mid-air.
          for (const card of previous) {
            if (next.some((entry) => entry.id === card.id)) continue
            if (card.leaving) {
              next.push(card)
              continue
            }
            next.push({ ...card, leaving: true })
            window.setTimeout(() => {
              setCards((current) => current.filter((entry) => entry.id !== card.id))
            }, 260)
          }
          return next
        })
      }, [openSession])

      useEffect(() => {
        let disposed = false
        let stream = null

        // Event-driven only: the Host pushes the complete state on connect and
        // after every change. EventSource retries on its own, and each reconnect
        // begins with a fresh full state, so there is nothing to poll. A page
        // without EventSource still gets one snapshot instead of a blank list.
        if (typeof window.EventSource === 'function') {
          try {
            stream = new window.EventSource(EVENTS_PATH, { withCredentials: true })
            stream.onmessage = (event) => {
              try {
                const payload = JSON.parse(event.data)
                if (!disposed) apply(payload)
              } catch {
                // A malformed frame is not fatal for the stream.
              }
            }
            stream.onerror = () => {
              // EventSource reconnects by itself; the next open replays state.
            }
          } catch {
            stream = null
          }
        }
        if (stream === null) {
          void fetch(STATE_PATH, { cache: 'no-store', credentials: 'include' })
            .then((response) => (response.ok ? response.json() : undefined))
            .then((payload) => {
              if (!disposed && payload !== undefined) apply(payload)
            })
            .catch(() => {})
        }

        return () => {
          disposed = true
          if (stream !== null) stream.close()
        }
      }, [apply])

      /** Send one reaction to the Host; resolves to its acknowledgement. */
      const post = useCallback(async (body) => {
        const response = await fetch(ACTION_PATH, {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: true,
        })
        let payload
        try {
          payload = await response.json()
        } catch {
          payload = undefined
        }
        if (!response.ok || payload?.ok !== true) {
          throw new Error(payload?.error ?? `HTTP ${String(response.status)}`)
        }
        return payload
      }, [])

      const remove = useCallback((id) => {
        setCards((previous) => previous.filter((card) => card.id !== id))
      }, [])

      const update = useCallback((id, patch) => {
        setCards((previous) => previous.map((card) => (card.id === id ? { ...card, ...patch } : card)))
      }, [])

      /**
       * Play the exit (slide left + collapse) and drop the card once it ends.
       * The Host has already forgotten it, so the local timer owns removal.
       */
      const retire = useCallback((id) => {
        update(id, { leaving: true })
        window.setTimeout(() => remove(id), 260)
      }, [remove, update])

      const open = useCallback((card) => {
        retire(card.id)
        openSession(card.notice.sessionId)
        void post({ id: card.id, action: 'open' }).catch(() => {})
      }, [openSession, post, retire])

      const dismiss = useCallback((card) => {
        retire(card.id)
        void post({ id: card.id, action: 'dismiss' }).catch(() => {})
      }, [post, retire])

      const chooseAction = useCallback((card, action) => {
        retire(card.id)
        void post({ id: card.id, action: 'action', actionId: action.id }).catch(() => {})
      }, [post, retire])

      const answer = useCallback((card, answers) => {
        retire(card.id)
        void post({ id: card.id, action: 'answer', answers }).catch(() => {})
      }, [post, retire])

      const toggleReply = useCallback((card) => {
        update(card.id, { replyOpen: !card.replyOpen, error: '' })
      }, [update])

      const reply = useCallback((card) => {
        const text = card.draft.trim()
        if (text === '') return
        update(card.id, { busy: true, error: '' })
        post({ id: card.id, action: 'reply', text })
          .then(() => retire(card.id))
          .catch((error) => update(card.id, {
            busy: false,
            error: error instanceof Error ? error.message : String(error),
          }))
      }, [post, retire, update])

      const layerStyle = anchor === null
        ? undefined
        : {
            top: Math.round(anchor.top),
            left: Math.round(anchor.left),
            width: Math.round(anchor.width),
            height: Math.round(anchor.height),
            padding: 14,
          }

      return h(
        React.Fragment,
        null,
        h('style', { key: 'dsh-notice-style' }, CSS),
        h(
          'div',
          {
            className: 'dsh-notice-layer',
            role: 'region',
            'aria-label': t('region'),
            'aria-live': 'polite',
            style: layerStyle,
          },
          cards.map((card) => h(
            'div',
            {
              key: card.id,
              className: `dsh-notice-slot${card.leaving ? ' is-leaving' : ''}`,
            },
            h(
              'div',
              { className: 'dsh-notice-slot-inner' },
              h(NoticeCard, {
                card,
                t,
                openSession,
                onOpen: open,
                onDismiss: dismiss,
                onReply: reply,
                onToggleReply: toggleReply,
                onAction: chooseAction,
                onAnswer: answer,
                onDraft: (current, value) => update(current.id, { draft: value }),
              }),
            ),
          )),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = makeTranslator(ctx)
        const openSession = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return
          try {
            ctx.get('uiWorkspace')?.openSession(sessionId)
          } catch {
            // The Host still records the click even if navigation is unavailable.
          }
        }
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'notice', order: 910 },
          () => h(NoticeLayer, { t, openSession }),
        ))
      },
    }
  },
})
