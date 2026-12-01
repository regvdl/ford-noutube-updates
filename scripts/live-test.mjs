import { HOST_GLOBALS } from './smoke-test.mjs'
import { comparePlayback } from './compare-uassets.mjs'

export async function liveTest(bundle, videos) {
  const report = await comparePlayback(`${HOST_GLOBALS}\n;${bundle}`, videos)
  return {
    ...report,
    detail: `${report.compared} usable ad-bearing controls; ${report.regressions} regressions`,
  }
}
