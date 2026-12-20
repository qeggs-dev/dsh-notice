/**
 * Client half of the `notice` plugin.
 *
 * One `shell.overlay` entry owns a fixed top-left stack of notice cards:
 *
 * - it subscribes to the Host's notice list over SSE (with a single snapshot
 *   fallback when EventSource is unavailable), so every page stays in sync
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

/**
 * Event-driven tracker for the main Conversation rectangle.
 *
 * Nothing here is polled. The tracker measures once on start and afterwards
 * only when something that can move the anchor actually changes:
 *
 * - the anchor or one of its ancestors changes size (ResizeObserver), which
 *   covers sidebar collapse/expand, right-panel toggles, conversation width
 *   controls and CSS transitions;
 * - the DOM around the anchor is replaced or a new Conversation body appears
 *   (MutationObserver), which covers Session switches and panel remounts;
 * - the window resizes.
 *
 * Bursts of events are coalesced into one animation frame. Only the main
 * Conversation counts: a subagent tab in the right sidebar renders its own
 * data-conversation-content body and must never move the cards. Published
 * rectangles are deduplicated so an event that does not move the anchor does
 * not re-render the layer.
 *
 * @param {{ document: Document, window: Window, onChange: (rect: { left: number, top: number, width: number, height: number } | null) => void }} options - browser globals and the rect sink.
 * @returns {{ dispose: () => void }} teardown for listeners, observers and pending frames.
 */
const createNoticeAnchorTracker = (options) => {
  const { document, window, onChange } = options
  const HTMLElementCtor = window.HTMLElement
  const ResizeObserverCtor = window.ResizeObserver
  const MutationObserverCtor = window.MutationObserver
  const requestFrame = window.requestAnimationFrame.bind(window)
  const cancelFrame = window.cancelAnimationFrame.bind(window)
  const ANCHOR_SELECTOR = '[data-conversation-content]'
  const MAIN_SLOT_SELECTOR = '[data-slot="main.conversation"]'
  const EPSILON = 0.5

  let disposed = false
  let frame = 0
  let boundTarget = null
  let observedChain = []
  let lastRect = null
  let resizeObserver = null
  let mutationObserver = null

  const sameRect = (a, b) => a !== null && b !== null
    && Math.abs(a.left - b.left) < EPSILON
    && Math.abs(a.top - b.top) < EPSILON
    && Math.abs(a.width - b.width) < EPSILON
    && Math.abs(a.height - b.height) < EPSILON

  const publish = (rect) => {
    if (rect === null) {
      if (lastRect === null) return
      lastRect = null
      onChange(null)
      return
    }
    if (sameRect(lastRect, rect)) return
    lastRect = rect
    onChange(rect)
  }

  /** Only the main Conversation body; sidebar subagent tabs are ignored. */
  const findTarget = () => {
    for (const node of document.querySelectorAll(ANCHOR_SELECTOR)) {
      if (HTMLElementCtor !== undefined && !(node instanceof HTMLElementCtor)) continue
      if (node.offsetParent !== null && node.closest(MAIN_SLOT_SELECTOR) !== null) return node
    }
    return null
  }

  /** The anchor followed by every ancestor, nearest first. */
  const chainOf = (target) => {
    const chain = []
    let node = target
    while (node !== null && node !== undefined) {
      chain.push(node)
      node = node.parentElement
    }
    return chain
  }

  /** Observe the anchor and every ancestor so any layout change wakes us. */
  const bind = (target) => {
    boundTarget = target
    observedChain = []
    if (resizeObserver === null) return
    resizeObserver.disconnect()
    if (target === null) return
    observedChain = chainOf(target)
    for (const node of observedChain) resizeObserver.observe(node)
  }

  /** True when the anchor was moved under a different ancestor chain. */
  const chainChanged = (target) => {
    const chain = chainOf(target)
    if (chain.length !== observedChain.length) return true
    return chain.some((node, index) => node !== observedChain[index])
  }

  const measure = () => {
    frame = 0
    if (disposed) return
    const target = findTarget()
    if (target !== null) {
      if (target !== boundTarget || chainChanged(target)) bind(target)
      const { left, top, width, height } = target.getBoundingClientRect()
      publish(width > 0 && height > 0 ? { left, top, width, height } : null)
      return
    }
    // Keep observing a hidden-but-still-connected anchor: its ResizeObserver
    // fires when it is shown again. A removed one is dropped here.
    if (boundTarget !== null && !boundTarget.isConnected) bind(null)
    publish(null)
  }

  /** Coalesce any burst of layout events into one frame. */
  const schedule = () => {
    if (disposed || frame !== 0) return
    frame = requestFrame(() => {
      frame = 0
      if (!disposed) measure()
    })
  }

  const onResize = () => { schedule() }

  const containsAnchor = (node, target) => {
    if (node === null || node === undefined || target === null) return false
    if (node === target) return true
    return typeof node.contains === 'function' && node.contains(target)
  }

  const touchesAnchor = (records) => {
    if (boundTarget !== null && !boundTarget.isConnected) return true
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node === null || node === undefined || node.nodeType !== 1) continue
        if (typeof node.matches === 'function' && (node.matches(ANCHOR_SELECTOR) || node.matches(MAIN_SLOT_SELECTOR))) return true
        if (typeof node.querySelector === 'function'
          && (node.querySelector(ANCHOR_SELECTOR) !== null || node.querySelector(MAIN_SLOT_SELECTOR) !== null)) return true
      }
      for (const node of record.removedNodes) {
        if (containsAnchor(node, boundTarget)) return true
      }
    }
    return false
  }

  window.addEventListener('resize', onResize)
  if (typeof ResizeObserverCtor === 'function') {
    resizeObserver = new ResizeObserverCtor(() => { schedule() })
  }
  if (typeof MutationObserverCtor === 'function' && document.body !== null) {
    mutationObserver = new MutationObserverCtor((records) => {
      if (!disposed && touchesAnchor(records)) schedule()
    })
    mutationObserver.observe(document.body, { childList: true, subtree: true })
  }

  // First paint gets an exact anchor synchronously; the next frame catches
  // any layout that settles after mount. After that, only events wake us.
  measure()
  schedule()

  return {
    dispose() {
      if (disposed) return
      disposed = true
      if (frame !== 0) cancelFrame(frame)
      frame = 0
      window.removeEventListener('resize', onResize)
      if (resizeObserver !== null) resizeObserver.disconnect()
      if (mutationObserver !== null) mutationObserver.disconnect()
      resizeObserver = null
      mutationObserver = null
      boundTarget = null
      observedChain = []
    },
  }
}

window.__ModuleLoader__.load({
  id: '@local/dsh-notice',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    const STATE_PATH = '/dsh-notice/state'
    const SETTINGS_PATH = '/dsh-notice/settings'
    const ACTION_PATH = '/dsh-notice/action'
    const EVENTS_PATH = '/dsh-notice/events'
    const NS = 'notice'
    /** Leftward travel, in px, that dismisses a card. */
    const SWIPE_THRESHOLD = 70
    /** Characters turned away from a reply by the textarea. */
    const MAX_REPLY = 4000
    /** Nine-grid crop anchors for a card background, mapped to CSS object-position. */
    const BACKGROUND_POSITIONS = {
      'top-left': 'left top',
      top: 'center top',
      'top-right': 'right top',
      left: 'left center',
      center: 'center center',
      right: 'right center',
      'bottom-left': 'left bottom',
      bottom: 'center bottom',
      'bottom-right': 'right bottom',
    }
    /** Only a network URL or an inline image may back a card. */
    const BACKGROUND_IMAGE = /^(?:https?:\/\/|data:image\/)/i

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
      'settings.section': 'Notice cards',
      'settings.intro': 'Tune the card appearance; changes apply live to every open page.',
      'settings.shadow': 'Light shadow',
      'settings.glow': 'Dark glow',
      'settings.layout': 'Layout & motion',
      'settings.shadowAngle': 'Direction',
      'settings.shadowDistance': 'Distance',
      'settings.shadowSpread': 'Spread',
      'settings.shadowBlur': 'Size (blur)',
      'settings.shadowOpacity': 'Opacity',
      'settings.shadowColor': 'Shadow colour',
      'settings.shadowColorHint': 'Default is black.',
      'settings.glowAngle': 'Direction',
      'settings.glowDistance': 'Distance',
      'settings.glowSpread': 'Spread',
      'settings.glowBlur': 'Size (blur)',
      'settings.glowOpacity': 'Opacity',
      'settings.glowColor': 'Glow colour',
      'settings.glowColorHint': 'Default follows the notice accent.',
      'settings.cardMaxWidth': 'Max width',
      'settings.radius': 'Corner radius',
      'settings.cardPadding': 'Card padding',
      'settings.gap': 'Stack gap',
      'settings.layerPadding': 'Layer padding',
      'settings.backdropBlur': 'Backdrop blur',
      'settings.enterMs': 'Enter (ms)',
      'settings.exitMs': 'Exit (ms)',
      'settings.timerHeight': 'Timer bar height',
      'settings.colorDefault': 'Default',
      'settings.useDefault': 'Default',
      'settings.saved': 'Saved',
      'settings.saving': 'Saving…',
      'settings.loading': 'Loading…',
      'settings.loadFailed': 'Could not load settings',
      'settings.saveFailed': 'Could not save',
      'settings.reset': 'Restore defaults',
      'settings.preview': 'Preview',
      'settings.previewLight': 'Light theme shadow',
      'settings.previewDark': 'Dark theme glow',
      'settings.previewLightStage': 'Light backdrop',
      'settings.previewDarkStage': 'Dark backdrop',
      'settings.dial': 'Direction & distance',
      'settings.angle': 'Angle',
      'settings.distance': 'Distance',
      'settings.dialHint': 'Drag the disc: angle sets the direction, radius the distance. Right-click undoes the last drag.',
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
      'settings.section': '通知卡片',
      'settings.intro': '调整卡片外观，修改会立即应用到所有打开的页面。',
      'settings.shadow': '亮色阴影',
      'settings.glow': '暗色发光',
      'settings.layout': '布局与动效',
      'settings.shadowAngle': '方向',
      'settings.shadowDistance': '距离',
      'settings.shadowSpread': '拓展',
      'settings.shadowBlur': '大小（模糊）',
      'settings.shadowOpacity': '透明度',
      'settings.shadowColor': '阴影颜色',
      'settings.shadowColorHint': '默认黑色。',
      'settings.glowAngle': '方向',
      'settings.glowDistance': '距离',
      'settings.glowSpread': '拓展',
      'settings.glowBlur': '大小（模糊）',
      'settings.glowOpacity': '透明度',
      'settings.glowColor': '发光颜色',
      'settings.glowColorHint': '默认跟随通知强调色。',
      'settings.cardMaxWidth': '最大宽度',
      'settings.radius': '圆角',
      'settings.cardPadding': '卡片内边距',
      'settings.gap': '堆叠间距',
      'settings.layerPadding': '浮层内边距',
      'settings.backdropBlur': '背景模糊',
      'settings.enterMs': '入场（毫秒）',
      'settings.exitMs': '出场（毫秒）',
      'settings.timerHeight': '倒计时条高度',
      'settings.colorDefault': '默认',
      'settings.useDefault': '默认',
      'settings.saved': '已保存',
      'settings.saving': '保存中…',
      'settings.loading': '加载中…',
      'settings.loadFailed': '无法加载设置',
      'settings.saveFailed': '保存失败',
      'settings.reset': '恢复默认',
      'settings.preview': '预览',
      'settings.previewLight': '亮色主题阴影',
      'settings.previewDark': '暗色主题发光',
      'settings.previewLightStage': '浅色背景',
      'settings.previewDarkStage': '深色背景',
      'settings.dial': '方向与距离',
      'settings.angle': '角度',
      'settings.distance': '距离',
      'settings.dialHint': '拖动圆盘：角度定方向，半径定距离；右键撤回上次拖动。',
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

    /** Mirrors the Host defaults; the Host is authoritative and sends the saved values. */
    const SETTINGS_DEFAULTS = {
      shadowAngle: 90, shadowDistance: 8, shadowAnglePrev: 90, shadowDistancePrev: 8,
      shadowSpread: 0, shadowBlur: 20, shadowOpacity: 0.14,
      glowAngle: 0, glowDistance: 0, glowAnglePrev: 0, glowDistancePrev: 0,
      glowSpread: 0, glowBlur: 14, glowOpacity: 0.14,
      shadowColor: '', glowColor: '',
      cardMaxWidth: 360, radius: 14, cardPadding: 10, gap: 10, layerPadding: 14,
      backdropBlur: 40, enterMs: 240, exitMs: 220, timerHeight: 2,
    }

    /** Clamp one settings object into the accepted ranges (Host wins on save). */
    function settingsOf(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const next = {}
      for (const [key, fallback] of Object.entries(SETTINGS_DEFAULTS)) {
        if (typeof fallback === 'string') {
          next[key] = typeof source[key] === 'string' ? source[key] : fallback
          continue
        }
        next[key] = typeof source[key] === 'number' && Number.isFinite(source[key]) ? source[key] : fallback
      }
      return next
    }

    /** '#rgb' / '#rrggbb' to [r, g, b], or undefined. */
    function hexToRgb(value) {
      if (typeof value !== 'string') return undefined
      const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
      if (match === null) return undefined
      let hex = match[1]
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]
    }

    /**
     * Turn the saved numbers into the CSS variables the card reads.
     *
     * Direction + distance become the offset; spread and size keep their CSS
     * meanings. Light gets a three-layer shadow, dark an accent glow.
     */
    function settingsVars(raw, overrides) {
      const s = settingsOf(raw)
      const cardShadow = typeof overrides?.shadowColor === 'string' ? overrides.shadowColor : ''
      const cardGlow = typeof overrides?.glowColor === 'string' ? overrides.glowColor : ''
      const round = (value) => Math.round(value * 10) / 10
      const alpha = (value) => Math.max(0, Math.min(1, Math.round(value * 100) / 100))
      const angle = (deg) => (deg * Math.PI) / 180
      const shadowX = Math.cos(angle(s.shadowAngle)) * s.shadowDistance
      const shadowY = Math.sin(angle(s.shadowAngle)) * s.shadowDistance
      const glowX = Math.cos(angle(s.glowAngle)) * s.glowDistance
      const glowY = Math.sin(angle(s.glowAngle)) * s.glowDistance
      const shadowColor = hexToRgb(cardShadow) !== undefined
        ? cardShadow
        : hexToRgb(s.shadowColor) !== undefined
          ? s.shadowColor
          : '#000000'
      const glowColor = hexToRgb(cardGlow) !== undefined
        ? cardGlow
        : hexToRgb(s.glowColor) !== undefined
          ? s.glowColor
          : 'var(--dsh-notice-accent, var(--dsw-alias-state-business-primary, #2f7fd1))'
      const buildLayers = (x, y, blur, spread, opacity, color, hover) => {
        const factors = hover
          ? [[0.25, 0.15, 0.4, 0.85], [1.15, 1.2, 1.1, 1.25], [2.7, 2.7, 2.2, 0.85]]
          : [[0.2, 0.1, 0.3, 0.7], [1, 1, 1, 1], [2.4, 2.4, 2, 0.7]]
        return factors.map(([df, bf, sf, af]) => {
          const percent = Math.min(100, Math.round(alpha(opacity) * af * 100))
          return round(x * df) + 'px ' + round(y * df) + 'px ' + round(blur * bf) + 'px ' + round(spread * sf) + 'px color-mix(in srgb, ' + color + ' ' + percent + '%, transparent)'
        }).join(', ')
      }
      const shadow = buildLayers(shadowX, shadowY, s.shadowBlur, s.shadowSpread, alpha(s.shadowOpacity), shadowColor, false)
      const shadowHover = buildLayers(shadowX, shadowY, s.shadowBlur, s.shadowSpread, alpha(s.shadowOpacity), shadowColor, true)
      const glow = buildLayers(glowX, glowY, s.glowBlur, s.glowSpread, alpha(s.glowOpacity), glowColor, false)
      const glowHover = buildLayers(glowX, glowY, s.glowBlur, s.glowSpread, alpha(s.glowOpacity), glowColor, true)
      return {
        '--dsh-notice-shadow': shadow,
        '--dsh-notice-shadow-hover': shadowHover,
        '--dsh-notice-glow': glow,
        '--dsh-notice-glow-hover': glowHover,
        '--dsh-notice-card-width': s.cardMaxWidth + 'px',
        '--dsh-notice-radius': s.radius + 'px',
        '--dsh-notice-card-padding': s.cardPadding + 'px',
        '--dsh-notice-gap': s.gap + 'px',
        '--dsh-notice-layer-padding': s.layerPadding + 'px',
        '--dsh-notice-blur': s.backdropBlur + 'px',
        '--dsh-notice-enter': s.enterMs + 'ms',
        '--dsh-notice-exit': s.exitMs + 'ms',
        '--dsh-notice-timer-height': s.timerHeight + 'px',
      }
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
     * Follow the Host's rules for one notice's optional background options.
     *
     * @param {unknown} raw - one wire record.
     * @returns {{ backgroundImage: string, backgroundBlur: number, backgroundExposure: number, backgroundFit: string, backgroundAlign: string }} safe values.
     */
    function backgroundOf(raw) {
      const value = raw !== null && typeof raw === 'object' ? raw : {}
      const image = typeof value.backgroundImage === 'string' ? value.backgroundImage.trim() : ''
      const blur = typeof value.backgroundBlur === 'number' && Number.isFinite(value.backgroundBlur)
        ? Math.min(40, Math.max(0, value.backgroundBlur))
        : 0
      const exposure = typeof value.backgroundExposure === 'number' && Number.isFinite(value.backgroundExposure)
        ? Math.min(2, Math.max(0.2, value.backgroundExposure))
        : 1
      return {
        backgroundImage: BACKGROUND_IMAGE.test(image) ? image : '',
        backgroundBlur: blur,
        backgroundExposure: exposure,
        backgroundFit: value.backgroundFit === 'stretch' ? 'stretch' : 'cover',
        backgroundAlign: Object.prototype.hasOwnProperty.call(BACKGROUND_POSITIONS, value.backgroundAlign) ? value.backgroundAlign : 'center',
      }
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
        shadowColor: typeof value.shadowColor === 'string' ? value.shadowColor : '',
        glowColor: typeof value.glowColor === 'string' ? value.glowColor : '',
        ...backgroundOf(value),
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
  width: min(var(--dsh-notice-card-width, 360px), calc(100vw - 28px));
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
  width: min(var(--dsh-notice-card-width, 360px), 100%);
  margin-bottom: var(--dsh-notice-gap, 10px);
  transition: grid-template-rows var(--dsh-notice-exit, 220ms) ease, margin-bottom var(--dsh-notice-exit, 220ms) ease;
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
  /* The background-image layer sits at z-index -1 inside this context. */
  position: relative;
  isolation: isolate;
  padding: var(--dsh-notice-card-padding, 10px);
  border-radius: var(--dsh-notice-radius, 14px);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff));
  -webkit-backdrop-filter: blur(var(--dsh-notice-blur, 40px)) saturate(150%);
  backdrop-filter: blur(var(--dsh-notice-blur, 40px)) saturate(150%);
  box-shadow: var(--dsh-notice-shadow, 0 1px 2px rgba(15, 23, 42, 0.10), 0 8px 20px rgba(15, 23, 42, 0.14), 0 22px 48px rgba(15, 23, 42, 0.10));
  transition: box-shadow 140ms ease, background 140ms ease;
  animation: dsh-notice-enter var(--dsh-notice-enter, 240ms) cubic-bezier(0.22, 1, 0.36, 1);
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
  box-shadow: var(--dsh-notice-glow, 0 10px 28px rgba(0, 0, 0, 0.5));
  --dsh-notice-info: var(--dsw-alias-state-business-primary);
  --dsh-notice-success: var(--dsw-alias-state-success-primary);
  --dsh-notice-warn: var(--dsw-alias-state-warn-primary);
  --dsh-notice-error: var(--dsw-alias-state-error-primary);
}
.dsh-notice-card:hover {
  background: color-mix(in srgb, var(--dsh-notice-accent, transparent) 3.5%, var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff)));
  box-shadow: var(--dsh-notice-shadow-hover, 0 2px 4px rgba(15, 23, 42, 0.12), 0 12px 28px rgba(15, 23, 42, 0.18), 0 30px 64px rgba(15, 23, 42, 0.12));
}
body[data-ds-dark-theme] .dsh-notice-card:hover {
  box-shadow: var(--dsh-notice-glow-hover, 0 14px 34px rgba(0, 0, 0, 0.55));
}
.dsh-notice-card:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
/* Decorative per-notice background image. The card's own surface stays
   underneath, so a failed load falls back to the normal card. */
.dsh-notice-bg {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
.dsh-notice-bg-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center center;
  transform-origin: center;
}
/* A subtle theme-aware scrim keeps the title and body readable on a busy
   image: the surface colour fades in toward the bottom of the card. */
.dsh-notice-bg-scrim {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff)) 52%, transparent) 0%,
    color-mix(in srgb, var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #ffffff)) 78%, transparent) 100%
  );
}
.dsh-notice-timer {
  position: relative;
  height: var(--dsh-notice-timer-height, 2px);
  margin: 0 calc(-1 * var(--dsh-notice-card-padding, 10px)) calc(-1 * var(--dsh-notice-card-padding, 10px));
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
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 18px;
  padding: 3px 11px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease, filter 120ms ease, transform 80ms ease;
}
.dsh-notice-button:active {
  transform: translateY(1px) scale(0.99);
}
.dsh-notice-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}
.dsh-notice-button[aria-disabled="true"] {
  cursor: default;
  opacity: 0.55;
}
.dsh-notice-button-secondary {
  border: 1px solid var(--dsw-alias-border-l2);
  background: color-mix(in srgb, var(--dsh-notice-accent, #2f7fd1) 7%, transparent);
  color: var(--dsw-alias-label-primary);
}
.dsh-notice-button-secondary:hover {
  background: color-mix(in srgb, var(--dsh-notice-accent, #2f7fd1) 13%, transparent);
  border-color: color-mix(in srgb, var(--dsh-notice-accent, #2f7fd1) 35%, var(--dsw-alias-border-l2));
}
.dsh-notice-button-primary {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f7fd1) 85%, #000000);
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f7fd1) 90%, #ffffff), var(--dsw-alias-state-business-primary, #2f7fd1));
  color: var(--dsw-alias-bg-base, #fff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.18);
}
.dsh-notice-button-primary:hover {
  filter: brightness(1.04);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.2);
}
.dsh-notice-button-accent {
  border: 1px solid color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 45%, transparent);
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 18%, transparent), color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 10%, transparent));
  color: var(--dsw-alias-label-primary);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
}
.dsh-notice-button-accent:hover {
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 24%, transparent), color-mix(in srgb, var(--dsh-notice-accent, var(--dsw-alias-state-business-primary)) 14%, transparent));
}
.dsh-notice-button-danger {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d24b4b) 85%, #000000);
  background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-state-error-primary, #d24b4b) 88%, #ffffff), var(--dsw-alias-state-error-primary, #d24b4b));
  color: var(--dsw-static-neutral-00, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.16);
}
.dsh-notice-chip {
  transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
}
.dsh-notice-chip:hover {
  filter: brightness(1.03);
}
.dsh-notice-chip:active {
  transform: translateY(1px) scale(0.99);
}
/* The number beside a slider: a quiet readout until clicked, then a text field. */
.dsh-notice-value {
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  min-width: 56px;
  padding: 1px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: text;
  text-align: right;
  line-height: 18px;
}
.dsh-notice-value:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));
  border-color: var(--dsw-alias-border-l2);
}
.dsh-notice-value:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dsh-notice-value-input {
  width: 64px;
  box-sizing: border-box;
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-bg-layer-1);
}
.dsh-notice-value-wrap {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}
.dsh-notice-value-suffix {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
}
@media (prefers-reduced-motion: reduce) {
  .dsh-notice-card { animation: none !important; }
  .dsh-notice-slot { transition: none !important; }
}
`

    /** A small bell that inherits `currentColor`. */
    function BellGlyph({ color, size = 14 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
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
    function NoticeCard({ card, settings, t, onOpen, onDismiss, onReply, onToggleReply, onDraft, onAction, onAnswer, openSession }) {
      const [offset, setOffset] = useState(0)
      const [dragging, setDragging] = useState(false)
      const [answers, setAnswers] = useState({})
      const drag = useRef(null)
      const suppressClickUntil = useRef(0)
      const replyRef = useRef(null)
      const notice = card.notice
      const accent = accentOf(notice.color)
      const themeVars = settingsVars(settings, notice)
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
        color: 'var(--dsw-alias-label-primary, #1f1f1f)',
        // The surface, border and elevation come from the theme (see CSS):
        // `--dsw-alias-bg-overlay` is an overlay scrim, not a surface, and is a
        // mid grey in the dark palette. Only the accent is per notice.
        '--dsh-notice-accent': accent,
        '--dsh-notice-shadow': themeVars['--dsh-notice-shadow'],
        '--dsh-notice-shadow-hover': themeVars['--dsh-notice-shadow-hover'],
        '--dsh-notice-glow': themeVars['--dsh-notice-glow'],
        '--dsh-notice-glow-hover': themeVars['--dsh-notice-glow-hover'],
        transform: card.leaving ? 'translateX(-120%)' : `translateX(${String(offset)}px)`,
        opacity: card.leaving ? 0 : 1,
        transition: dragging ? 'none' : 'transform var(--dsh-notice-exit, 200ms) ease, opacity var(--dsh-notice-exit, 200ms) ease',
        cursor: card.replyOpen ? 'default' : dragging ? 'grabbing' : 'pointer',
        userSelect: card.replyOpen ? 'text' : 'none',
        touchAction: 'pan-y',
        font: 'inherit',
        overflow: 'hidden',
      }

      const background = notice.backgroundImage === ''
        ? null
        : h(
            'div',
            { className: 'dsh-notice-bg', 'aria-hidden': true },
            h('img', {
              className: 'dsh-notice-bg-image',
              src: notice.backgroundImage,
              alt: '',
              draggable: false,
              decoding: 'async',
              // A broken URL must not show a broken-image glyph over the card.
              onError: (event) => { event.currentTarget.style.display = 'none' },
              style: {
                objectFit: notice.backgroundFit === 'stretch' ? 'fill' : 'cover',
                objectPosition: BACKGROUND_POSITIONS[notice.backgroundAlign] ?? 'center center',
                filter: `blur(${String(notice.backgroundBlur)}px) brightness(${String(notice.backgroundExposure)})`,
                transform: notice.backgroundBlur > 0 ? `scale(${(1 + notice.backgroundBlur / 80).toFixed(3)})` : 'none',
              },
            }),
            h('div', { className: 'dsh-notice-bg-scrim' }),
          )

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
        background,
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
                      className: 'dsh-notice-chip',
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
     * A rounded track with decorative ticks; drag anywhere on it to set the value.
     *
     * @param {{ label: string, value: number, min: number, max: number, step: number, onChange: (value: number) => void }} props - range description and writer.
     * @returns {object} React element.
     */
    function SettingTrack({ label, value, min, max, step, onChange }) {
      const ref = useRef(null)
      const [dragging, setDragging] = useState(false)
      const [focused, setFocused] = useState(false)
      const ratio = max === min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)))
      const percent = ratio * 100
      const quantize = (raw) => Math.min(max, Math.max(min, Math.round(raw / step) * step))
      const apply = (clientX) => {
        const node = ref.current
        if (node === null) return
        const rect = node.getBoundingClientRect()
        onChange(quantize(min + ((clientX - rect.left) / rect.width) * (max - min)))
      }
      const start = (event) => {
        event.preventDefault()
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          // Synthetic pointers have no capture target.
        }
        setDragging(true)
        apply(event.clientX)
      }
      const move = (event) => {
        if (dragging) apply(event.clientX)
      }
      const stop = () => setDragging(false)
      const press = (event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); onChange(quantize(value - step)) }
        else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); onChange(quantize(value + step)) }
        else if (event.key === 'Home') { event.preventDefault(); onChange(min) }
        else if (event.key === 'End') { event.preventDefault(); onChange(max) }
      }
      const ticks = 21
      const tickColor = 'color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 45%, transparent)'
      return h('div', {
        ref,
        role: 'slider',
        tabIndex: 0,
        'aria-label': label,
        'aria-valuemin': min,
        'aria-valuemax': max,
        'aria-valuenow': value,
        onPointerDown: start,
        onPointerMove: move,
        onPointerUp: stop,
        onPointerCancel: stop,
        onKeyDown: press,
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        style: {
          position: 'relative', flex: 1, height: 20, borderRadius: 10,
          cursor: dragging ? 'grabbing' : 'pointer', touchAction: 'none', outline: 'none', overflow: 'hidden',
          background: 'color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 13%, transparent)',
          boxShadow: focused
            ? '0 0 0 2px color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 55%, transparent)'
            : 'inset 0 1px 2px rgba(0, 0, 0, 0.06)',
        },
      },
      h('div', {
        style: {
          position: 'absolute', left: 0, top: 0, bottom: 0, width: percent + '%',
          borderRadius: 10,
          background: 'linear-gradient(90deg, color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 36%, #000000), color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 50%, #000000))',
        },
      }),
      h('div', {
        style: {
          position: 'absolute', left: 8, right: 8, top: 6, bottom: 6,
          display: 'flex', justifyContent: 'space-between', pointerEvents: 'none',
        },
      },
      Array.from({ length: ticks }, (_, index) => h('div', {
        key: index,
        style: { width: 1, borderRadius: 1, background: tickColor },
      }))),
      h('div', {
        style: {
          position: 'absolute', top: 3, bottom: 3,
          left: 'clamp(1px, calc(' + percent + '% - 7px), calc(100% - 15px))',
          width: 14, borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)',
          pointerEvents: 'none',
        },
      }))
    }

    /**
     * A quiet numeric readout that becomes a text field on click.
     *
     * Enter commits, Escape reverts, and blur commits. Values are clamped to
     * the range and rounded to the step, so typing "0,2" and "0.2" both work.
     *
     * @param {{ label: string, value: number, min: number, max: number, step: number, onChange: (value: number) => void }} props - current value, range and writer.
     * @returns {object} React element.
     */
    function EditableNumber({ label, value, min, max, step, onChange, suffix }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const inputRef = useRef(null)
      const draftRef = useRef('')
      const skipBlur = useRef(false)
      const commit = () => {
        if (skipBlur.current) {
          skipBlur.current = false
          return
        }
        const text = draftRef.current.trim().replace(',', '.')
        const parsed = Number(text)
        if (text !== '' && Number.isFinite(parsed)) {
          const clamped = Math.min(max, Math.max(min, parsed))
          const stepped = Math.round(clamped / step) * step
          const next = Math.round(stepped * 10000) / 10000
          if (next !== value) onChange(next)
        }
        skipBlur.current = true
        setEditing(false)
      }
      const cancel = () => {
        skipBlur.current = true
        setEditing(false)
      }
      const commitRef = useRef(commit)
      commitRef.current = commit
      const cancelRef = useRef(cancel)
      cancelRef.current = cancel
      useEffect(() => {
        if (!editing) return
        const node = inputRef.current
        if (node === null) return
        node.focus()
        node.select()
        // Native listeners: Escape must not close the Settings dialog, and a
        // blur must commit even when React's delegated focusout is missing.
        const onKeyDown = (event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitRef.current()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            cancelRef.current()
          }
        }
        const commitOutside = (event) => {
          if (event !== undefined && node.contains(event.target)) return
          commitRef.current()
        }
        node.addEventListener('keydown', onKeyDown)
        node.addEventListener('focusout', () => commitOutside())
        document.addEventListener('pointerdown', commitOutside, true)
        return () => {
          node.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', commitOutside, true)
        }
      }, [editing])
      if (!editing) {
        return h('button', {
          type: 'button',
          className: 'dsh-notice-value',
          'aria-label': label + ': ' + String(value) + (suffix ?? '') + '. Click to type a value.',
          onClick: () => {
            skipBlur.current = false
            const text = String(value)
            draftRef.current = text
            setDraft(text)
            setEditing(true)
          },
        }, String(value) + (suffix ?? ''))
      }
      const field = h('input', {
        ref: inputRef,
        className: 'dsh-notice-value dsh-notice-value-input',
        type: 'text',
        inputMode: 'decimal',
        value: draft,
        'aria-label': label,
        onChange: (event) => {
          draftRef.current = event.target.value
          setDraft(event.target.value)
        },
      })
      if (suffix === undefined || suffix === '') return field
      return h('span', { className: 'dsh-notice-value-wrap' },
        field,
        h('span', { className: 'dsh-notice-value-suffix' }, suffix))
    }

    /** One labelled track; the number next to the label is click-to-type. */
    function SettingRow({ label, value, min, max, step, onChange }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 } },
          h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, label),
          h(EditableNumber, { label, value, min, max, step, onChange }),
        ),
        h(SettingTrack, { label, value, min, max, step, onChange }),
      )
    }

    /** One optional colour field with a "use default" action. */
    function ColorRow({ label, hint, value, fallback, onChange, onDefault, t }) {
      const shown = value === '' ? fallback : value
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 } },
          h('span', { style: { flex: 1, color: 'var(--dsw-alias-label-primary)' } }, label),
          h('input', {
            type: 'color', value: shown,
            onChange: (event) => onChange(event.target.value),
            style: { width: 34, height: 24, padding: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'transparent', cursor: 'pointer' },
            'aria-label': label,
          }),
          h('span', { style: { width: 70, fontSize: 11, color: 'var(--dsw-alias-label-secondary)', fontFamily: 'ui-monospace, monospace' } },
            value === '' ? t('settings.colorDefault') : value),
          h('button', {
            type: 'button',
            onClick: onDefault,
            style: { font: 'inherit', fontSize: 11, padding: '2px 8px', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)' },
          }, t('settings.useDefault')),
        ),
        h('div', { style: { fontSize: 10.5, color: 'var(--dsw-alias-label-secondary)', opacity: 0.8 } }, hint),
      )
    }

    /** One titled card on the settings page. */
    function SettingGroup({ title, children }) {
      return h('section', {
        style: {
          display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 12,
          border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
        },
      },
      h('h3', { style: { margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, title),
      children)
    }

    /**
     * A radial pad: drag the handle to set direction (angle) and distance
     * (radius) in one gesture.
     *
     * @param {{ label: string, angle: number, distance: number, max: number, onChange: (angle: number, distance: number) => void }} props - current values and the writer.
     * @returns {object} React element.
     */
    function DialPad({ label, t, angle, distance, max, onChange, onRelease, onUndo }) {
      const ref = useRef(null)
      const [dragging, setDragging] = useState(false)
      const startValue = useRef({ angle, distance })
      const latest = useRef({ angle, distance })
      latest.current = { angle, distance }
      const size = 136
      const radius = 52
      const center = size / 2
      const radians = (angle * Math.PI) / 180
      const ratio = max === 0 ? 0 : Math.min(1, Math.max(0, distance / max))
      const handleX = center + Math.cos(radians) * radius * ratio
      const handleY = center + Math.sin(radians) * radius * ratio
      const apply = (clientX, clientY) => {
        const node = ref.current
        if (node === null) return
        const rect = node.getBoundingClientRect()
        const dx = clientX - (rect.left + rect.width / 2)
        const dy = clientY - (rect.top + rect.height / 2)
        const length = Math.sqrt(dx * dx + dy * dy)
        const nextDistance = Math.round((Math.min(length, radius) / radius) * max)
        const nextAngle = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360)
        onChange(nextAngle, Math.max(0, Math.min(max, nextDistance)))
      }
      const start = (event) => {
        event.preventDefault()
        if (event.pointerType === 'mouse' && event.button !== 0) return
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          // Synthetic pointers (tests) have no active capture target.
        }
        startValue.current = { angle: latest.current.angle, distance: latest.current.distance }
        setDragging(true)
        apply(event.clientX, event.clientY)
      }
      const move = (event) => {
        if (!dragging) return
        apply(event.clientX, event.clientY)
      }
      const stop = () => {
        if (!dragging) return
        setDragging(false)
        if (latest.current.angle !== startValue.current.angle || latest.current.distance !== startValue.current.distance) {
          onRelease(startValue.current.angle, startValue.current.distance)
        }
      }
      const press = (event) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); onChange((angle + 355) % 360, distance) }
        else if (event.key === 'ArrowRight') { event.preventDefault(); onChange((angle + 5) % 360, distance) }
        else if (event.key === 'ArrowUp') { event.preventDefault(); onChange(angle, Math.min(max, distance + 1)) }
        else if (event.key === 'ArrowDown') { event.preventDefault(); onChange(angle, Math.max(0, distance - 1)) }
      }
      const setAngle = (next) => {
        if (next === angle) return
        onRelease(angle, distance)
        onChange(next, distance)
      }
      const setDistance = (next) => {
        if (next === distance) return
        onRelease(angle, distance)
        onChange(angle, next)
      }
      const grid = 'color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 22%, transparent)'
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' } }, label),
        h('div', {
          ref,
          role: 'application',
          tabIndex: 0,
          'aria-label': label,
          onPointerDown: start,
          onPointerMove: move,
          onPointerUp: stop,
          onPointerCancel: stop,
          onKeyDown: press,
          onContextMenu: (event) => {
            event.preventDefault()
            onUndo()
          },
          style: {
            position: 'relative', width: size, height: size, borderRadius: '50%',
            cursor: dragging ? 'grabbing' : 'pointer', touchAction: 'none', outline: 'none',
            background: 'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 8%, transparent), transparent 70%), var(--dsw-alias-bg-layer-1)',
            border: '1px solid var(--dsw-alias-border-l2)',
            boxShadow: 'inset 0 1px 4px rgba(0, 0, 0, 0.08)',
          },
        },
        h('div', { style: { position: 'absolute', inset: 14, borderRadius: '50%', border: '1px dashed ' + grid, pointerEvents: 'none' } }),
        h('div', { style: { position: 'absolute', left: center, top: 10, bottom: 10, width: 1, background: grid, pointerEvents: 'none' } }),
        h('div', { style: { position: 'absolute', top: center, left: 10, right: 10, height: 1, background: grid, pointerEvents: 'none' } }),
        h('div', {
          style: {
            position: 'absolute',
            left: center + Math.cos(radians) * (radius + 8) - 3,
            top: center + Math.sin(radians) * (radius + 8) - 3,
            width: 6, height: 6, borderRadius: '50%', pointerEvents: 'none',
            background: 'color-mix(in srgb, var(--dsw-alias-label-secondary, #6b7280) 45%, transparent)',
          },
        }),
        ratio <= 0.02 ? null : h('div', {
          style: {
            position: 'absolute', left: center, top: center - 1, width: radius * ratio, height: 2,
            borderRadius: 2, background: 'var(--dsw-alias-label-secondary, #6b7280)',
            transformOrigin: '0 50%', transform: 'rotate(' + angle + 'deg)', pointerEvents: 'none',
          },
        }),
        h('div', {
          style: {
            position: 'absolute', left: handleX, top: handleY, width: 16, height: 16, marginLeft: -8, marginTop: -8,
            borderRadius: '50%', background: '#ffffff',
            border: '3px solid var(--dsw-alias-label-secondary, #6b7280)',
            boxShadow: '0 1px 4px rgba(0, 0, 0, 0.25)', pointerEvents: 'none',
          },
        })),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
          h(EditableNumber, { label: t('settings.angle'), value: angle, min: 0, max: 360, step: 1, suffix: '°', onChange: setAngle }),
          h('span', { style: { opacity: 0.6 } }, '·'),
          h(EditableNumber, { label: t('settings.distance'), value: distance, min: 0, max, step: 1, suffix: 'px', onChange: setDistance })),
      )
    }

    /** Settings → Notice cards: live preview plus every tunable. */
    function SettingsSection({ t }) {
      const [draft, setDraft] = useState(null)
      const [status, setStatus] = useState('idle')
      const [error, setError] = useState('')
      const draftRef = useRef(null)
      const timer = useRef(null)

      useEffect(() => {
        let alive = true
        fetch(SETTINGS_PATH, { cache: 'no-store', credentials: 'include' })
          .then((response) => response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status)))
          .then((payload) => {
            if (!alive) return
            const next = settingsOf(payload?.settings)
            draftRef.current = next
            setDraft(next)
          })
          .catch((cause) => {
            if (alive) setError(t('settings.loadFailed') + ': ' + (cause instanceof Error ? cause.message : String(cause)))
          })
        return () => {
          alive = false
          if (timer.current !== null) clearTimeout(timer.current)
        }
      }, [t])

      const post = (next) => {
        setStatus('saving')
        fetch(SETTINGS_PATH, {
          method: 'POST', cache: 'no-store', credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(next),
        }).then(async (response) => {
          const payload = await response.json().catch(() => undefined)
          if (!response.ok || payload?.ok !== true) throw new Error(payload?.error ?? 'HTTP ' + response.status)
          const saved = settingsOf(payload.settings)
          draftRef.current = saved
          setDraft(saved)
          setStatus('saved')
          setError('')
          setTimeout(() => setStatus((current) => current === 'saved' ? 'idle' : current), 1400)
        }).catch((cause) => {
          setStatus('idle')
          setError(t('settings.saveFailed') + ': ' + (cause instanceof Error ? cause.message : String(cause)))
        })
      }

      const schedule = () => {
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => post(draftRef.current), 250)
      }

      const update = (key, value) => {
        const next = { ...(draftRef.current ?? SETTINGS_DEFAULTS), [key]: value }
        draftRef.current = next
        setDraft(next)
        schedule()
      }

      const updateMany = (patch) => {
        const next = { ...(draftRef.current ?? SETTINGS_DEFAULTS), ...patch }
        draftRef.current = next
        setDraft(next)
        schedule()
      }

      const reset = () => {
        draftRef.current = { ...SETTINGS_DEFAULTS }
        setDraft({ ...SETTINGS_DEFAULTS })
        post({ ...SETTINGS_DEFAULTS })
      }

      if (draft === null) {
        return h('div', { style: { padding: 12, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
          error === '' ? t('settings.loading') : error)
      }

      const vars = settingsVars(draft)
      const row = (key, min, max, step) => h(SettingRow, {
        key,
        label: t('settings.' + key),
        value: draft[key],
        min, max, step,
        onChange: (value) => update(key, value),
      })
      const preview = (dark) => h('div', {
        style: {
          padding: 12, borderRadius: 12, overflow: 'hidden',
          background: dark ? '#151517' : '#f1f2f4',
          border: '1px solid ' + (dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.06)'),
          display: 'flex', flexDirection: 'column', gap: 8,
        },
      },
      h('div', {
        style: {
          width: 208, padding: '10px 12px', borderRadius: vars['--dsh-notice-radius'],
          background: dark ? '#232324' : '#ffffff',
          color: dark ? '#f5f5f5' : '#1f1f1f',
          border: '1px solid ' + (dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)'),
          boxShadow: dark ? vars['--dsh-notice-glow'] : vars['--dsh-notice-shadow'],
          '--dsh-notice-accent': 'var(--dsw-alias-label-secondary, #8a8f98)',
        },
      },
      h('div', { style: { fontSize: 13, fontWeight: 600 } }, t('settings.preview')),
      h('div', { style: { fontSize: 12, opacity: 0.7, marginTop: 4 } }, dark ? t('settings.previewDark') : t('settings.previewLight'))),
      h('div', { style: { fontSize: 10.5, color: dark ? '#8b9198' : '#6b7280' } },
        dark ? t('settings.previewDarkStage') : t('settings.previewLightStage')))

      const resetStyle = {
        font: 'inherit', fontSize: 12, padding: '3px 10px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', {
          style: {
            position: 'sticky', top: 0, zIndex: 3,
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
            paddingBottom: 12,
            display: 'flex', flexDirection: 'column', gap: 10,
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
            h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, t('settings.intro')),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flex: 'none' } },
              status === 'idle' ? null : h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
                status === 'saving' ? t('settings.saving') : t('settings.saved')),
              h('button', { type: 'button', onClick: reset, style: resetStyle }, t('settings.reset')),
            ),
          ),
          error === '' ? null : h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, error),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' } },
            preview(false), preview(true)),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 } },
          h(SettingGroup, { title: t('settings.shadow') },
            h(ColorRow, {
              label: t('settings.shadowColor'), hint: t('settings.shadowColorHint'),
              value: draft.shadowColor, fallback: '#000000', t,
              onChange: (value) => update('shadowColor', value),
              onDefault: () => update('shadowColor', ''),
            }),
            h(DialPad, {
              label: t('settings.dial'), t, angle: draft.shadowAngle, distance: draft.shadowDistance, max: 64,
              onChange: (angle, distance) => updateMany({ shadowAngle: angle, shadowDistance: distance }),
              onRelease: (angle, distance) => updateMany({ shadowAnglePrev: angle, shadowDistancePrev: distance }),
              onUndo: () => updateMany({ shadowAngle: draft.shadowAnglePrev, shadowDistance: draft.shadowDistancePrev }),
            }),
            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('settings.dialHint')),
            row('shadowSpread', -24, 24, 1), row('shadowBlur', 0, 100, 1),
            row('shadowOpacity', 0, 1, 0.01)),
          h(SettingGroup, { title: t('settings.glow') },
            h(ColorRow, {
              label: t('settings.glowColor'), hint: t('settings.glowColorHint'),
              value: draft.glowColor, fallback: '#8a8f98', t,
              onChange: (value) => update('glowColor', value),
              onDefault: () => update('glowColor', ''),
            }),
            h(DialPad, {
              label: t('settings.dial'), t, angle: draft.glowAngle, distance: draft.glowDistance, max: 64,
              onChange: (angle, distance) => updateMany({ glowAngle: angle, glowDistance: distance }),
              onRelease: (angle, distance) => updateMany({ glowAnglePrev: angle, glowDistancePrev: distance }),
              onUndo: () => updateMany({ glowAngle: draft.glowAnglePrev, glowDistance: draft.glowDistancePrev }),
            }),
            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('settings.dialHint')),
            row('glowSpread', -24, 24, 1), row('glowBlur', 0, 100, 1),
            row('glowOpacity', 0, 1, 0.01)),
          h('div', { style: { gridColumn: '1 / -1' } },
            h(SettingGroup, { title: t('settings.layout') },
              row('cardMaxWidth', 220, 600, 1), row('radius', 0, 32, 1),
              row('cardPadding', 4, 24, 1), row('gap', 0, 32, 1),
              row('layerPadding', 0, 40, 1), row('backdropBlur', 0, 80, 1),
              row('enterMs', 0, 1200, 10), row('exitMs', 0, 1200, 10),
              row('timerHeight', 1, 8, 1))),
        ),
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
      const [settings, setSettings] = useState(null)
      /**
       * The Conversation content rectangle. The cards belong inside the chat
       * column, not at the window's top-left, so the layer is anchored to the
       * body the Conversation package marks with `data-conversation-content`.
       * That body persists across Session switches and does not scroll itself
       * (its child does), so a fixed layer tracks it without following scroll.
       */
      const [anchor, setAnchor] = useState(null)

      useLayoutEffect(() => {
        // Event-driven: initial measurement plus ResizeObserver on the anchor
        // and its ancestors, MutationObserver for replaced Conversation bodies,
        // and window resize. No periodic timer reads layout.
        const tracker = createNoticeAnchorTracker({
          document,
          window,
          onChange(rect) {
            setAnchor(rect)
          },
        })
        return () => tracker.dispose()
      }, [])

      /** Reconcile the Host's list, keeping per-card UI state for surviving ids. */
      const lastOpenSeq = useRef(0)
      const apply = useCallback((payload) => {
        const list = Array.isArray(payload?.notices) ? payload.notices : []
        if (payload?.settings !== null && typeof payload?.settings === 'object') setSettings(payload.settings)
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

      const layerStyle = {
        ...settingsVars(settings),
        padding: 'var(--dsh-notice-layer-padding, 14px)',
        ...(anchor === null ? {} : {
          top: Math.round(anchor.top),
          left: Math.round(anchor.left),
          width: Math.round(anchor.width),
          height: Math.round(anchor.height),
        }),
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
                settings,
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
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'notice-cards', order: 30, label: () => t('settings.section') },
          () => h(SettingsSection, { t }),
        ))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
          { name: 'settings.section.icon', id: 'notice-cards', order: 30, label: () => t('settings.section') },
          () => h(BellGlyph, { color: 'currentColor', size: 16 }),
        ))
      },
    }
  },
})
