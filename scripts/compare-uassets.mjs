import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

export function assess(pairs) {
  const usable = ({ blocked, antiAdblock, contentSeconds }) => !blocked && !antiAdblock && contentSeconds >= 10
  const compared = pairs.filter(({ control, candidate }) => usable(control) && usable(candidate) && control.ads)
  const regressions = pairs.filter(({ control, candidate }) =>
    candidate.antiAdblock || (!candidate.blocked && candidate.ads)
      || (usable(control) && !candidate.blocked && !usable(candidate)))
  return {
    result: regressions.length ? 'fail'
      : new Set(compared.map(({ video }) => video)).size >= 2 ? 'pass' : 'inconclusive',
    compared: compared.length,
    regressions: regressions.length,
  }
}

async function trial(browser, video, injected) {
  const context = await browser.newContext({
    viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36',
  })
  const page = await context.newPage()
  let ads = false
  let contentSeconds = 0
  let previous = null
  let requestedPlay = false
  try {
    if (injected) await page.addInitScript({ content: injected })
    await page.goto(`https://m.youtube.com/watch?v=${video}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const deadline = Date.now() + 55000
    do {
      const state = await page.evaluate((start) => {
        const player = document.getElementById('movie_player')
        const text = document.body?.innerText || ''
        const control = /not a bot|sign in to confirm|unusual traffic/i.test(text)
          || location.host.startsWith('consent.')
        const antiAdblock = /ad blockers (?:are not allowed|violate)|disable your ad blocker/i.test(text)
        const isAd = !!player?.matches('.ad-showing,.ad-interrupting')
        if (!control && start && typeof player?.playVideo === 'function') {
          player.mute?.()
          player.playVideo()
        }
        return {
          blocked: control,
          antiAdblock,
          isAd,
          videoId: player?.getVideoData?.()?.video_id,
          state: player?.getPlayerState?.(),
          time: player?.getCurrentTime?.() || 0,
          started: typeof player?.playVideo === 'function',
        }
      }, !requestedPlay)
      requestedPlay ||= state.started
      if (state.blocked) return { ads, contentSeconds, blocked: true }
      if (state.antiAdblock) return { ads, contentSeconds, blocked: false, antiAdblock: true }
      ads ||= state.isAd
      if (!state.isAd && state.videoId === video && state.state === 1) {
        if (previous !== null && state.time > previous && state.time - previous < 1.5) {
          contentSeconds += state.time - previous
        }
        previous = state.time
        if (contentSeconds >= 12) break
      } else {
        previous = null
      }
      await page.waitForTimeout(300)
    } while (Date.now() < deadline)
    return { ads, contentSeconds: Number(contentSeconds.toFixed(2)), blocked: false }
  } catch (error) {
    return { ads, contentSeconds, blocked: true, error: error.message.split('\n')[0] }
  } finally {
    await context.close()
  }
}

export async function comparePlayback(script, videos) {
  if (!Array.isArray(videos) || new Set(videos).size < 2
      || !videos.every((id) => /^[\w-]{11}$/.test(id))) {
    throw new Error('At least two different valid YouTube video IDs are required')
  }
  const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
  const pairs = []
  try {
    for (const [index, video] of videos.entries()) {
      const controlFirst = index % 2 === 0
      const first = await trial(browser, video, controlFirst ? null : script)
      const second = await trial(browser, video, controlFirst ? script : null)
      const pair = { video, control: controlFirst ? first : second, candidate: controlFirst ? second : first }
      pairs.push(pair)
      console.log(JSON.stringify(pair))
    }
  } finally {
    await browser.close()
  }
  return { ...assess(pairs), pairs }
}

async function main() {
  const [rulesPath, hostPath, ...videos] = process.argv.slice(2)
  if (!rulesPath || !hostPath) throw new Error('Provide rules JSON, document-start JS and YouTube video IDs')
  const rules = JSON.parse(await readFile(rulesPath, 'utf8'))
  const host = await readFile(hostPath, 'utf8')
  const script = host.replace('/* FORD_FILTER_RULES */', JSON.stringify(rules))
  const report = { revision: rules.revision, ...await comparePlayback(script, videos) }
  await writeFile(resolve(rulesPath, '../comparison.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`A/B: ${report.result}; usable pairs with observed control ads: ${report.compared}`)
  if (report.result !== 'pass') process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
