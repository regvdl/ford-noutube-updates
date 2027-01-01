import test from 'node:test'
import assert from 'node:assert/strict'
import { smokeTest } from './smoke-test.mjs'

const setup = `
  const observer = new ResizeObserver(() => {})
  observer.observe(document.body)
  observer.unobserve(document.body)
  observer.disconnect()
  window.NouTube = { play() {}, pause() {} }
  Object.defineProperty(window, 'ytInitialPlayerResponse', {
    set(value) {
      delete value.adPlacements
      delete value.adSlots
      delete value.playerAds
      this.response = value
    },
    get() { return this.response },
  })
`

test('smoke test supports ResizeObserver while checking the player response', async () => {
  assert.deepEqual(await smokeTest(setup), { ok: true })
})

test('smoke test still reports bundle errors', async () => {
  assert.deepEqual(await smokeTest(`${setup}\nthrow new Error('test failure')`), {
    ok: false,
    error: 'test failure',
  })
})

test('smoke test still rejects ads in the player response', async () => {
  assert.deepEqual(await smokeTest('window.NouTube = { play() {}, pause() {} }'), {
    ok: false,
    error: 'ads not removed: adPlacements, adSlots, playerAds',
  })
})
