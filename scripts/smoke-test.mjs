// Loads the bundle into a simulated m.youtube.com page with the same globals the car app
// injects, and checks that NouTube starts without throwing and still strips player ads.
import { JSDOM, VirtualConsole } from 'jsdom'

export const HOST_GLOBALS = `
window.isAndroid = true;
window.NouTubeToken = 'test';
window.NouTubeBackground = true;
window.NouTubePreferH264 = true;
window.NouTubeNoAdRequests = true;
window.NouTubeHideShorts = true;
window.NouTubeInitialSettings = {};
window.NouTubeI = {
  onMessage: function () {}, notify: function () {}, notifyProgress: function () {},
  canAutoResume: function () { return true; }
};`

export async function smokeTest(bundle) {
  const errors = []
  let closed = false
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => {
    if (!closed) errors.push(error.message)
  })
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="movie_player"></div></body></html>', {
    url: 'https://m.youtube.com/watch?v=jNQXAC9IVRw',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  })
  const { window } = dom
  window.addEventListener('error', (event) => errors.push(event.error?.message || event.message))
  try {
    if (!window.screen.orientation) {
      Object.defineProperty(window.screen, 'orientation', {
        value: { type: 'landscape-primary', angle: 0, addEventListener() {}, removeEventListener() {} },
      })
    }
    // jsdom has no layout engine, so resize notifications cannot be simulated here.
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    window.fetch = () => new Promise(() => {})
    window.eval(HOST_GLOBALS)
    window.eval(bundle)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const nou = window.NouTube
    if (!nou || typeof nou.play !== 'function' || typeof nou.pause !== 'function') {
      return { ok: false, error: 'window.NouTube API missing' }
    }
    if (errors.length) return { ok: false, error: errors[0] }
    // NouTube must still strip ads from the player response the page receives.
    window.ytInitialPlayerResponse = {
      adPlacements: [{ adPlacementRenderer: {} }], adSlots: [{}], playerAds: [{}],
      streamingData: { formats: [{ itag: 18 }] }, videoDetails: { videoId: 'jNQXAC9IVRw' },
    }
    const response = JSON.parse(JSON.stringify(window.ytInitialPlayerResponse ?? null))
    if (!response?.streamingData?.formats?.length || response.videoDetails?.videoId !== 'jNQXAC9IVRw') {
      return { ok: false, error: 'player response damaged' }
    }
    const left = ['adPlacements', 'adSlots', 'playerAds'].filter((key) => key in response)
    if (left.length) return { ok: false, error: `ads not removed: ${left.join(', ')}` }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error.message }
  } finally {
    closed = true
    window.close()
  }
}
