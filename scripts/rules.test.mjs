// Checks a freshly compiled rule set before the car app may download it.
//   node --test scripts/rules.test.mjs        (RULES / ENGINE env vars override the file paths)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { validPath } from './compile-uassets.mjs'

const rulesFile = process.env.RULES || new URL('../out/ford-youtube-rules.json', import.meta.url)
const engineFile = process.env.ENGINE || new URL('../engine/ford-youtube-document-start.js', import.meta.url)
const rules = JSON.parse(await readFile(rulesFile, 'utf8'))

const player = {
  adPlacements: [{ ad: 1 }],
  adSlots: [{ ad: 2 }],
  playerAds: [{ ad: 3 }],
  playabilityStatus: { status: 'OK' },
  streamingData: { formats: [{ itag: 18 }] },
  videoDetails: { videoId: 'fixture' },
}

test('the export is well formed and still covers the player ads', () => {
  assert.equal(rules.schema, 2)
  assert.match(rules.revision, /^[a-f0-9]{40}$/)
  assert.match(rules.date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  for (const path of [...rules.prune, ...rules.fetchPrune.flatMap((rule) => rule.paths)]) {
    assert.ok(validPath(path), path)
  }
  const removed = new Set([...rules.prune, ...rules.watchKeys])
  for (const key of ['adPlacements', 'adSlots']) {
    assert.ok(removed.has(key), `uAssets no longer removes ${key} in a form the car understands`)
  }
})

test('the car engine strips ads but keeps the video', async () => {
  const engine = await readFile(engineFile, 'utf8')
  const context = vm.createContext({ URL, console, location: new URL('https://m.youtube.com/watch?v=fixture') })
  vm.runInContext(`
    const window = globalThis, self = window, top = window, navigator = {};
    class Response {
      constructor(url, body) { this.url = url; this.body = body; }
      json() { return Promise.resolve(JSON.parse(this.body)); }
      text() { return Promise.resolve(this.body); }
    }
  `, context)
  context.input = JSON.stringify(player)
  vm.runInContext(engine.replace('/* FORD_FILTER_RULES */', JSON.stringify(rules)), context)
  for (const url of ['https://m.youtube.com/youtubei/v1/player', 'https://m.youtube.com/youtubei/v1/get_watch']) {
    const body = JSON.parse(JSON.stringify(await vm.runInContext(`new Response(${JSON.stringify(url)}, input).json()`, context)))
    assert.equal(body.adPlacements, undefined, url)
    assert.equal(body.adSlots, undefined, url)
    assert.deepEqual(body.streamingData, player.streamingData, url)
    assert.deepEqual(body.videoDetails, player.videoDetails, url)
  }
  const other = await vm.runInContext('new Response("https://m.youtube.com/youtubei/v1/search", input).text()', context)
  assert.equal(other, context.input)
  if (rules.setUndefined.includes('ytInitialPlayerResponse.adPlacements')) {
    const initial = JSON.parse(vm.runInContext('ytInitialPlayerResponse = JSON.parse(input); JSON.stringify(ytInitialPlayerResponse)', context))
    assert.equal(initial.adPlacements, undefined)
    assert.deepEqual(initial.streamingData, player.streamingData)
  }
})
