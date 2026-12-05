/**
 * Pure validation and normalization shared by the Host half and its tests.
 *
 * Nothing here touches the filesystem, the network, or the DSH runtime, so the
 * module can be unit-tested on its own.
 *
 * @module dsh-notice/options
 */

/** Per-notice background image: URL length and tunable ranges. */
export const MAX_BACKGROUND_IMAGE = 500000
export const MAX_BACKGROUND_BLUR = 40
export const MIN_BACKGROUND_EXPOSURE = 0.2
export const MAX_BACKGROUND_EXPOSURE = 2

/** Accent presets. The Client resolves each to a theme token. */
const TONES = new Set(['INFO', 'SUCCESS', 'WARN', 'ERROR'])
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
/** Only a network URL or an inline image may back a card. */
const BACKGROUND_IMAGE = new RegExp('^(?:https?://|data:image/)', 'i')
const BACKGROUND_FITS = new Set(['stretch', 'cover'])
const BACKGROUND_ALIGNS = new Set([
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
])

/** Card appearance defaults; the Settings page overrides them per Host. */
export const SETTINGS_DEFAULTS = Object.freeze({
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
export const SETTINGS_SPEC = Object.freeze({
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
export function normalizeSettings(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const next = {}
  for (const [key, spec] of Object.entries(SETTINGS_SPEC)) {
    if (spec.kind === 'color') {
      const value = typeof source[key] === 'string' ? source[key].trim() : ''
      next[key] = HEX_COLOR.test(value) ? value : SETTINGS_DEFAULTS[key]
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

/**
 * Accept only a hex colour; anything else means "use the default".
 *
 * @param {unknown} value - model-supplied colour.
 * @returns {string} the hex colour, or an empty string.
 */
export function cleanHex(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return HEX_COLOR.test(text) ? text : ''
}

/**
 * Normalize the color argument to a preset name or a hex literal.
 *
 * @param {unknown} value - model-supplied colour.
 * @returns {string} the normalized colour, or an empty string when invalid.
 */
export function cleanColor(value) {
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
 * other optional numeric arguments (timeout, backgroundBlur, ...).
 *
 * @param {unknown} value - candidate number.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @param {number} fallback - value used when the argument is absent or invalid.
 * @returns {number} the clamped value.
 */
export function cleanNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.min(max, Math.max(min, value))
  return Math.round(clamped * 100) / 100
}

/**
 * Normalize the per-notice background image options.
 *
 * The image itself must be an http(s) URL or an inline data:image URL; an
 * empty string means "no image". A non-empty value that cannot be a card
 * background is rejected instead of silently dropped, so the caller learns.
 *
 * @param {Record<string, unknown>} value - tool arguments or create options.
 * @param {string} prefix - error prefix, e.g. '' for the tool and 'notice.create: ' for the service.
 * @returns {{ backgroundImage: string, backgroundBlur: number, backgroundExposure: number, backgroundFit: string, backgroundAlign: string }} normalized options.
 * @throws when a non-empty image URL is unsupported or too long.
 */
export function cleanBackground(value, prefix) {
  const rawImage = typeof value?.backgroundImage === 'string' ? value.backgroundImage.trim() : ''
  let backgroundImage = ''
  if (rawImage !== '') {
    if (!BACKGROUND_IMAGE.test(rawImage)) {
      throw new Error(prefix + 'backgroundImage must be an http(s) URL or a data:image/... URL, or an empty string for no image.')
    }
    if (rawImage.length > MAX_BACKGROUND_IMAGE) {
      throw new Error(prefix + 'backgroundImage is ' + String(rawImage.length) + ' characters; the limit is ' + String(MAX_BACKGROUND_IMAGE) + '.')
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
