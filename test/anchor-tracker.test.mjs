import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadTrackerFactory() {
  const sandbox = { window: { __ModuleLoader__: { load() {} } } }
  const context = vm.createContext(sandbox)
  vm.runInContext(source, context, { filename: 'client.js' })
  return vm.runInContext('createNoticeAnchorTracker', context)
}

const createNoticeAnchorTracker = loadTrackerFactory()
const rect = (left, top, width, height) => ({ left, top, width, height })

/** Compare rect fields across the vm realm boundary. */
function assertRect(actual, expected) {
  assert.ok(actual !== null && actual !== undefined, 'expected a rectangle')
  assert.equal(actual.left, expected.left)
  assert.equal(actual.top, expected.top)
  assert.equal(actual.width, expected.width)
  assert.equal(actual.height, expected.height)
}

function setup() {
  const listeners = new Map()
  const intervals = []
  const frames = new Map()
  const resizeObservers = []
  const mutationObservers = []
  let nextFrame = 1
  let rafRequests = 0

  class FakeElement {
    constructor(tagName, attrs = {}, box = rect(0, 0, 0, 0)) {
      this.nodeType = 1
      this.tagName = tagName
      this.attrs = attrs
      this.rect = box
      this.parentElement = null
      this.children = []
      this.offsetParent = {}
    }
    get isConnected() {
      let node = this
      while (node !== null) {
        if (node === document.body) return true
        node = node.parentElement
      }
      return false
    }
    getBoundingClientRect() { return this.rect }
    append(child) {
      child.parentElement = this
      this.children.push(child)
      return child
    }
    remove(child) {
      const index = this.children.indexOf(child)
      if (index >= 0) this.children.splice(index, 1)
      child.parentElement = null
    }
    contains(node) {
      let current = node
      while (current !== null && current !== undefined) {
        if (current === this) return true
        current = current.parentElement
      }
      return false
    }
    matches(selector) {
      return selector.split(',').some((part) => matchesSingle(this, part.trim()))
    }
    querySelector(selector) {
      for (const child of this.children) {
        if (child.matches(selector)) return child
        const found = child.querySelector(selector)
        if (found !== null) return found
      }
      return null
    }
    closest(selector) {
      let current = this
      while (current !== null) {
        if (current.matches(selector)) return current
        current = current.parentElement
      }
      return null
    }
  }

  function matchesSingle(element, selector) {
    if (selector === '[data-conversation-content]') {
      return Object.prototype.hasOwnProperty.call(element.attrs, 'data-conversation-content')
    }
    const slot = /^\[data-slot="([^"]+)"\]$/.exec(selector)
    if (slot !== null) return element.attrs['data-slot'] === slot[1]
    throw new Error('unsupported test selector: ' + selector)
  }

  const document = {
    body: new FakeElement('BODY'),
    querySelectorAll(selector) {
      const found = []
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) found.push(child)
          walk(child)
        }
      }
      walk(document.body)
      return found
    },
  }

  const window = {
    HTMLElement: FakeElement,
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback
        this.observed = new Set()
        this.disconnected = false
        resizeObservers.push(this)
      }
      observe(element) { this.observed.add(element) }
      disconnect() { this.observed.clear(); this.disconnected = true }
      trigger() { this.callback([]) }
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback
        this.disconnected = false
        mutationObservers.push(this)
      }
      observe(target, options) { this.target = target; this.options = options }
      disconnect() { this.disconnected = true }
      trigger(records) { this.callback(records) }
    },
    requestAnimationFrame(callback) {
      rafRequests += 1
      const id = nextFrame
      nextFrame += 1
      frames.set(id, callback)
      return id
    },
    cancelAnimationFrame(id) { frames.delete(id) },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      if (listeners.has(type)) listeners.get(type).delete(listener)
    },
    dispatch(type) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ type })
    },
    setInterval(...args) { intervals.push(args); return 0 },
    clearInterval() {},
  }

  // A subagent tab in the right sidebar comes first in the DOM and is larger
  // than the main chat column; it must never be picked as the anchor.
  const sidebar = document.body.append(new FakeElement('ASIDE'))
  const subagentSlot = sidebar.append(new FakeElement('DIV', { 'data-slot': 'sidebar.chat.conversation' }))
  const subagentWrap = subagentSlot.append(new FakeElement('DIV'))
  const subagentContent = subagentWrap.append(new FakeElement('DIV', { 'data-conversation-content': '' }, rect(100, 90, 1400, 1000)))

  const frame = document.body.append(new FakeElement('DIV', {}, rect(0, 0, 1600, 1000)))
  const centerCol = frame.append(new FakeElement('DIV', {}, rect(0, 0, 1600, 1000)))
  const mainPanel = centerCol.append(new FakeElement('DIV', {}, rect(0, 0, 1600, 1000)))
  const mainSlot = mainPanel.append(new FakeElement('DIV', { 'data-slot': 'main' }, rect(0, 0, 1600, 1000)))
  const conversationSlot = mainSlot.append(new FakeElement('DIV', { 'data-slot': 'main.conversation' }, rect(0, 0, 1600, 1000)))
  const conversationRoot = conversationSlot.append(new FakeElement('DIV', {}, rect(240, 80, 1100, 900)))
  const conversationWrap = conversationRoot.append(new FakeElement('DIV', {}, rect(280, 116, 1000, 800)))
  const mainContent = conversationWrap.append(new FakeElement('DIV', { 'data-conversation-content': '' }, rect(280, 116, 1000, 800)))

  const changes = []
  const tracker = createNoticeAnchorTracker({
    document,
    window,
    onChange(next) { changes.push(next) },
  })

  const flush = () => {
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, callback] of pending) callback(1)
  }

  return {
    document, window, tracker, changes, flush, intervals, frames, listeners,
    resizeObservers, mutationObservers,
    rafCount: () => rafRequests,
    nodes: { frame, centerCol, mainPanel, mainSlot, conversationSlot, conversationRoot, conversationWrap, mainContent, subagentSlot, subagentWrap, subagentContent },
    FakeElement, rect,
  }
}

test('initial measurement picks only the visible main Conversation anchor', () => {
  const h = setup()
  assert.equal(h.changes.length, 1)
  assertRect(h.changes[0], rect(280, 116, 1000, 800))
  assert.equal(h.rafCount(), 1, 'one follow-up frame is scheduled for post-mount layout')

  h.flush()
  assert.equal(h.changes.length, 1, 'an unchanged frame is deduplicated')

  const observer = h.resizeObservers[0]
  assert.ok(observer.observed.has(h.nodes.mainContent))
  assert.ok(observer.observed.has(h.nodes.conversationSlot))
  assert.ok(observer.observed.has(h.nodes.centerCol))
  assert.ok(observer.observed.has(h.nodes.frame))
  assert.equal(observer.observed.has(h.nodes.subagentContent), false)
  assert.equal(h.intervals.length, 0, 'no interval is installed by the tracker')
})

test('sidebar collapse and right-panel toggle update through ResizeObserver', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]

  // Sidebar collapses: the chat column shifts left and widens.
  h.nodes.mainContent.rect = rect(16, 116, 1264, 800)
  observer.trigger()
  assert.equal(h.changes.length, 1, 'updates are deferred to the animation frame')
  h.flush()
  assertRect(h.changes.at(-1), rect(16, 116, 1264, 800))

  // Same rect reported again: no re-render.
  observer.trigger()
  h.flush()
  assert.equal(h.changes.length, 2)

  // Right panel opens: the chat column shrinks and shifts.
  h.nodes.mainContent.rect = rect(16, 116, 760, 800)
  observer.trigger()
  h.flush()
  assertRect(h.changes.at(-1), rect(16, 116, 760, 800))
})

test('window resize and resize bursts coalesce into one animation frame', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const before = h.changes.length
  const framesBefore = h.rafCount()

  h.nodes.mainContent.rect = rect(40, 130, 1180, 860)
  h.window.dispatch('resize')
  h.window.dispatch('resize')
  observer.trigger()
  assert.equal(h.changes.length, before, 'nothing is published synchronously')
  assert.equal(h.rafCount(), framesBefore + 1, 'three events coalesce into one frame')
  assert.equal(h.frames.size, 1)

  h.flush()
  assert.equal(h.changes.length, before + 1)
  assertRect(h.changes.at(-1), rect(40, 130, 1180, 860))
})

test('Session switch / DOM replacement rebinds the observer to the new anchor', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const mutation = h.mutationObservers[0]
  assert.equal(mutation.target, h.document.body)
  assert.equal(mutation.options.childList, true)
  assert.equal(mutation.options.subtree, true)

  // Replace the whole Conversation wrapper with fresh DOM.
  h.nodes.conversationRoot.remove(h.nodes.conversationWrap)
  const newRoot = h.nodes.conversationSlot.append(new h.FakeElement('DIV', {}, rect(240, 80, 1100, 900)))
  const newWrap = newRoot.append(new h.FakeElement('DIV', {}, rect(300, 140, 900, 700)))
  const newContent = newWrap.append(new h.FakeElement('DIV', { 'data-conversation-content': '' }, rect(300, 140, 900, 700)))
  mutation.trigger([{ addedNodes: [newRoot], removedNodes: [h.nodes.conversationWrap] }])

  assert.equal(observer.observed.has(h.nodes.mainContent), true, 'old observation waits for the frame')
  h.flush()
  assertRect(h.changes.at(-1), rect(300, 140, 900, 700))
  assert.ok(observer.observed.has(newContent))
  assert.ok(observer.observed.has(h.nodes.conversationSlot))
  assert.equal(observer.observed.has(h.nodes.mainContent), false)
  assert.equal(observer.observed.has(h.nodes.conversationRoot), false)

  // A sidebar-only DOM addition does not disturb the main anchor.
  const count = h.changes.length
  const extra = h.nodes.subagentSlot.append(new h.FakeElement('DIV'))
  const extraContent = extra.append(new h.FakeElement('DIV', { 'data-conversation-content': '' }, rect(100, 90, 1700, 1000)))
  mutation.trigger([{ addedNodes: [extra], removedNodes: [] }])
  h.flush()
  assert.equal(h.changes.length, count)
  assert.equal(observer.observed.has(extraContent), false)
})

test('opening a subagent tab keeps the cards anchored to the main conversation', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const mutation = h.mutationObservers[0]
  const before = h.changes.length

  // The subagent tab appears and is larger than the main body.
  h.nodes.subagentContent.rect = rect(100, 90, 1800, 1040)
  mutation.trigger([{ addedNodes: [h.nodes.subagentContent], removedNodes: [] }])
  observer.trigger()
  h.flush()
  assert.equal(h.changes.length, before)
  assertRect(h.changes.at(-1), rect(280, 116, 1000, 800))

  // If opening the tab also reflows the chat column, the new main rect wins.
  h.nodes.mainContent.rect = rect(160, 116, 820, 800)
  observer.trigger()
  h.flush()
  assertRect(h.changes.at(-1), rect(160, 116, 820, 800))
})

test('moving the same anchor under new ancestors refreshes the observed chain', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const mutation = h.mutationObservers[0]

  // Reparent the existing Conversation wrapper under a new host element.
  h.nodes.conversationRoot.remove(h.nodes.conversationWrap)
  const newHost = h.nodes.conversationSlot.append(new h.FakeElement('DIV', {}, rect(240, 80, 1100, 900)))
  newHost.append(h.nodes.conversationWrap)
  mutation.trigger([{ addedNodes: [h.nodes.conversationWrap], removedNodes: [h.nodes.conversationWrap] }])
  h.flush()

  assert.ok(observer.observed.has(newHost))
  assert.ok(observer.observed.has(h.nodes.mainContent))
  assert.equal(observer.observed.has(h.nodes.conversationRoot), false)
  assertRect(h.changes.at(-1), rect(280, 116, 1000, 800))
})

test('a hidden main anchor publishes null and recovers when shown again', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const count = h.changes.length

  h.nodes.mainContent.offsetParent = null
  observer.trigger()
  h.flush()
  assert.equal(h.changes.length, count + 1)
  assert.equal(h.changes.at(-1), null)
  assert.ok(observer.observed.has(h.nodes.mainContent), 'a hidden-but-connected anchor stays observed')

  h.nodes.mainContent.offsetParent = {}
  observer.trigger()
  h.flush()
  assertRect(h.changes.at(-1), rect(280, 116, 1000, 800))
})

test('dispose removes listeners, observers and pending frames', () => {
  const h = setup()
  h.flush()
  const observer = h.resizeObservers[0]
  const mutation = h.mutationObservers[0]
  const before = h.changes.length

  h.tracker.dispose()
  assert.equal(observer.disconnected, true)
  assert.equal(observer.observed.size, 0)
  assert.equal(mutation.disconnected, true)
  assert.equal(h.listeners.get('resize')?.size ?? 0, 0)

  h.window.dispatch('resize')
  observer.trigger()
  mutation.trigger([{ addedNodes: [], removedNodes: [h.nodes.mainContent] }])
  h.flush()
  assert.equal(h.changes.length, before)
  assert.equal(h.frames.size, 0)

  // Disposing with a frame in flight cancels it.
  const h2 = setup()
  h2.tracker.dispose()
  assert.equal(h2.frames.size, 0)
})

test('client source keeps no periodic layout poll', () => {
  const calls = [...source.matchAll(/(?:window\.)?setInterval\(([^)]*)\)/g)].map((match) => match[0])
  assert.deepEqual(calls, ['window.setInterval(tick, 250)'], 'only the timed-card countdown may use an interval')
  assert.equal(source.includes('setInterval(measure'), false)
  assert.equal(/setInterval\([^)]*,\s*1000\b/.test(source), false)

  const trackerSource = createNoticeAnchorTracker.toString()
  assert.equal(trackerSource.includes('setInterval'), false)
  assert.equal(trackerSource.includes('setTimeout'), false)
  assert.equal(source.includes('const tracker = createNoticeAnchorTracker('), true)
  assert.equal(source.includes('return () => tracker.dispose()'), true)
})
