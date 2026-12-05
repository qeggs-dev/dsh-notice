import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_BACKGROUND_IMAGE,
  SETTINGS_DEFAULTS,
  cleanBackground,
  cleanColor,
  cleanHex,
  cleanNumber,
  normalizeSettings,
} from '../lib/options.js'

const HEX = /^#[0-9a-f]{6}$/i

test('normalizeSettings fills every field from empty input', () => {
  const settings = normalizeSettings({})
  assert.deepEqual(settings, SETTINGS_DEFAULTS)
  assert.match(settings.shadowColor, /^$/)
  assert.match(settings.glowColor, /^$/)
})

test('normalizeSettings clamps and rounds numeric fields', () => {
  const settings = normalizeSettings({
    shadowBlur: 999,
    shadowSpread: -900,
    shadowOpacity: 2,
    radius: -4,
    cardMaxWidth: 100,
    timerHeight: '3',
    unknownKey: 'ignored',
  })
  assert.equal(settings.shadowBlur, 100)
  assert.equal(settings.shadowSpread, -24)
  assert.equal(settings.shadowOpacity, 1)
  assert.equal(settings.radius, 0)
  assert.equal(settings.cardMaxWidth, 220)
  assert.equal(settings.timerHeight, SETTINGS_DEFAULTS.timerHeight)
  assert.equal(Object.hasOwn(settings, 'unknownKey'), false)
})

test('normalizeSettings keeps valid hex colours and drops invalid ones', () => {
  const settings = normalizeSettings({ shadowColor: '#a1b2c3', glowColor: 'teal' })
  assert.equal(settings.shadowColor, '#a1b2c3')
  assert.equal(settings.glowColor, '')
  assert.equal(normalizeSettings({ shadowColor: '#abc' }).shadowColor, '#abc')
  assert.equal(normalizeSettings({ shadowColor: '#12345g' }).shadowColor, '')
})

test('cleanBackground returns no image and neutral defaults', () => {
  assert.deepEqual(cleanBackground({}, ''), {
    backgroundImage: '',
    backgroundBlur: 0,
    backgroundExposure: 1,
    backgroundFit: 'cover',
    backgroundAlign: 'center',
  })
  assert.deepEqual(cleanBackground(undefined, 'notice.create: ').backgroundImage, '')
})

test('cleanBackground accepts http(s) and inline images', () => {
  assert.equal(cleanBackground({ backgroundImage: 'https://example.com/bg.png' }, '').backgroundImage, 'https://example.com/bg.png')
  assert.equal(cleanBackground({ backgroundImage: 'http://example.com/bg.png' }, '').backgroundImage, 'http://example.com/bg.png')
  assert.equal(cleanBackground({ backgroundImage: 'data:image/png;base64,AAAA' }, '').backgroundImage, 'data:image/png;base64,AAAA')
})

test('cleanBackground clamps blur and exposure and validates enums', () => {
  const high = cleanBackground({ backgroundImage: 'https://example.com/bg.png', backgroundBlur: 80, backgroundExposure: 9, backgroundFit: 'stretch', backgroundAlign: 'top-left' }, '')
  assert.equal(high.backgroundBlur, 40)
  assert.equal(high.backgroundExposure, 2)
  assert.equal(high.backgroundFit, 'stretch')
  assert.equal(high.backgroundAlign, 'top-left')

  const low = cleanBackground({ backgroundBlur: -5, backgroundExposure: 0.01, backgroundFit: 'contain', backgroundAlign: 'middle' }, '')
  assert.equal(low.backgroundBlur, 0)
  assert.equal(low.backgroundExposure, 0.2)
  assert.equal(low.backgroundFit, 'cover')
  assert.equal(low.backgroundAlign, 'center')
})

test('cleanBackground rejects unsupported schemes', () => {
  for (const value of ['javascript:alert(1)', 'ftp://example.com/bg.png', 'file:///tmp/bg.png']) {
    assert.throws(() => cleanBackground({ backgroundImage: value }, ''), /http\(s\) URL or a data:image/)
    assert.throws(() => cleanBackground({ backgroundImage: value }, 'notice.create: '), /^Error: notice\.create: /)
  }
})

test('cleanBackground rejects an oversized image', () => {
  const image = 'data:image/png;base64,' + 'A'.repeat(MAX_BACKGROUND_IMAGE)
  assert.throws(() => cleanBackground({ backgroundImage: image }, ''), new RegExp(String(MAX_BACKGROUND_IMAGE)))
})

test('cleanHex and cleanColor normalize model input', () => {
  assert.equal(cleanHex('  #AABBCC '), '#AABBCC')
  assert.equal(cleanHex('red'), '')
  assert.equal(cleanHex(null), '')

  assert.equal(cleanColor('info'), 'INFO')
  assert.equal(cleanColor(' #abc '), '#abc')
  assert.equal(cleanColor('teal'), '')
  assert.equal(cleanColor(''), '')
  assert.equal(cleanColor(42), '')
})

test('cleanNumber clamps, rounds, and falls back for non-numbers', () => {
  assert.equal(cleanNumber(12.345, 0, 100, 0), 12.35)
  assert.equal(cleanNumber(-4, 0, 100, 9), 0)
  assert.equal(cleanNumber(400, 0, 100, 9), 100)
  assert.equal(cleanNumber('12', 0, 100, 9), 9)
  assert.equal(cleanNumber(Number.NaN, 0, 100, 9), 9)
})

test('the defaults are internally consistent', () => {
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    assert.equal(typeof SETTINGS_DEFAULTS[key], typeof (key.endsWith('Color') ? '' : 0))
  }
  assert.ok(HEX.test('#000000'))
})
