// Builds every trusted NouTube source, tests it and, if a better build than the one already
// published is found, signs it for the Ford car app. Run by .github/workflows/update.yml.
//
//   node scripts/update.mjs [--force] [--skip-live] [--dry-run]
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { unzipSync } from 'fflate'
import { applyPatches } from './patches.mjs'
import { smokeTest } from './smoke-test.mjs'
import { liveTest } from './live-test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WORK = join(ROOT, 'work')
const OUT = join(ROOT, 'out')
const args = new Set(process.argv.slice(2))
const config = JSON.parse(readFileSync(join(ROOT, 'sources.json'), 'utf8'))
const publicKey = readFileSync(join(ROOT, 'public-key.txt'), 'utf8').trim()
const repo = process.env.GITHUB_REPOSITORY || 'regvdl/ford-noutube-updates'

function log(...parts) {
  console.log(...parts)
}

async function request(url, accept) {
  const headers = { 'User-Agent': 'ford-noutube-updates', Accept: accept || 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN && url.startsWith('https://api.github.com/')) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(url, { headers, redirect: 'follow' })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response
}

async function api(path) {
  const response = await request(`https://api.github.com${path}`)
  return response ? response.json() : null
}

async function resolveSource(source) {
  let ref = source.ref
  if (source.kind === 'latest-release') {
    const release = await api(`/repos/${source.repo}/releases/latest`)
    if (!release) return null
    ref = release.tag_name
  }
  const commit = await api(`/repos/${source.repo}/commits/${encodeURIComponent(ref)}`)
  if (!commit) return null
  return {
    name: `${source.name} (${ref})`,
    repo: source.repo,
    ref,
    sha: commit.sha,
    date: commit.commit.committer.date,
  }
}

async function fetchSource(candidate, dir) {
  const response = await request(`https://codeload.github.com/${candidate.repo}/zip/${candidate.sha}`, '*/*')
  if (!response) throw new Error('source archive not found')
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
  rmSync(dir, { recursive: true, force: true })
  let count = 0
  for (const [path, data] of Object.entries(files)) {
    const relative = path.slice(path.indexOf('/') + 1)
    if (!/^(content|lib)\/.+[^/]$/.test(relative) && relative !== 'LICENSE') continue
    const target = join(dir, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
    count++
  }
  if (!existsSync(join(dir, 'content', 'main.ts'))) throw new Error('content/main.ts missing upstream')
  return count
}

async function buildBundle(dir) {
  const outfile = join(dir, 'noutube-main.js')
  await build({
    entryPoints: [join(dir, 'content', 'main.ts')],
    outfile,
    bundle: true,
    minify: true,
    legalComments: 'inline',
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    alias: { '@': dir },
    nodePaths: [join(ROOT, 'node_modules')],
    logLevel: 'silent',
  })
  return readFileSync(outfile, 'utf8')
}

async function publishedBuild() {
  const base = `https://github.com/${repo}/releases/latest/download/`
  const manifestResponse = await request(base + 'noutube-manifest.json', '*/*')
  if (!manifestResponse) return null
  const manifest = await manifestResponse.json()
  const scriptResponse = await request(manifest.url, '*/*')
  if (!scriptResponse) return null
  const bundle = await scriptResponse.text()
  if (sha256(bundle) !== manifest.sha256) throw new Error('published bundle does not match its manifest')
  return { manifest, bundle }
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function testBundle(candidate, bundle) {
  candidate.bundle = bundle
  candidate.sha256 = sha256(bundle)
  candidate.smoke = await smokeTest(bundle)
  log(`  smoke: ${candidate.smoke.ok ? 'ok' : 'FAILED ' + candidate.smoke.error}`)
  if (!candidate.smoke.ok) return
  candidate.live = { result: 'skipped' }
  if (!args.has('--skip-live')) {
    try {
      candidate.live = await liveTest(bundle, config.liveTestVideos)
    } catch (error) {
      candidate.live = { result: 'inconclusive', detail: error.message.split('\n')[0] }
    }
  }
  log(`  live: ${candidate.live.result}${candidate.live.detail ? ' - ' + candidate.live.detail : ''}`)
}

// A build with a confirmed live pass wins; otherwise the newest one.
function better(a, b) {
  const pass = (candidate) => (candidate.live.result === 'pass' ? 1 : 0)
  if (pass(a) !== pass(b)) return pass(a) > pass(b)
  return Date.parse(a.date) > Date.parse(b.date)
}

function signBuild(version, digest) {
  const pem = process.env.NOUTUBE_SIGNING_KEY
  if (!pem) throw new Error('NOUTUBE_SIGNING_KEY secret is not set')
  const key = createPrivateKey(pem)
  const derived = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
  if (derived !== publicKey) throw new Error('NOUTUBE_SIGNING_KEY does not match public-key.txt')
  const message = Buffer.from(`ford-noutube|${version}|${digest}`, 'utf8')
  const signature = sign('sha256', message, { key, dsaEncoding: 'der' })
  if (!verify('sha256', message, { key: createPublicKey(key), dsaEncoding: 'der' }, signature)) {
    throw new Error('signature self-check failed')
  }
  return signature.toString('base64')
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
}

async function main() {
  mkdirSync(WORK, { recursive: true })
  const candidates = []

  const published = await publishedBuild()
  if (published) {
    const source = published.manifest.source
    const candidate = { ...source, name: `published v${published.manifest.version}`, published: true }
    log(`Testing ${candidate.name} (${source.repo}@${source.sha.slice(0, 8)})`)
    await testBundle(candidate, published.bundle)
    candidates.push(candidate)
  } else {
    log('Nothing published yet.')
  }

  const seen = new Set(candidates.map((candidate) => candidate.sha))
  for (const source of config.sources) {
    let candidate
    try {
      candidate = await resolveSource(source)
    } catch (error) {
      log(`${source.name}: cannot resolve - ${error.message}`)
      continue
    }
    if (!candidate || seen.has(candidate.sha)) continue
    seen.add(candidate.sha)
    log(`Building ${candidate.name} ${candidate.sha.slice(0, 8)} (${candidate.date})`)
    try {
      const dir = join(WORK, candidate.sha.slice(0, 12))
      log(`  files: ${await fetchSource(candidate, dir)}`)
      candidate.patches = applyPatches(dir)
      log(`  patches: ${candidate.patches.join(', ') || 'none applied'}`)
      let bundle
      try {
        bundle = await buildBundle(dir)
      } catch (error) {
        if (!candidate.patches.length) throw error
        log(`  patched build failed (${error.message}); building unpatched`)
        await fetchSource(candidate, dir)
        candidate.patches = []
        bundle = await buildBundle(dir)
      }
      await testBundle(candidate, bundle)
    } catch (error) {
      candidate.smoke = { ok: false, error: error.message }
      log(`  FAILED: ${error.message}`)
    }
    candidates.push(candidate)
  }

  // Ads are never served to GitHub's servers reliably, so an inconclusive live test does not
  // block a build that passed the offline tests; a live regression does. The car still runs
  // every new build on trial and rolls it back if NouTube does not start.
  const working = candidates.filter((candidate) => candidate.smoke?.ok
    && (['pass', 'inconclusive'].includes(candidate.live.result)
      || (args.has('--dry-run') && candidate.live.result === 'skipped')))
  if (!working.length) {
    log('No working build found; nothing published.')
    output('publish', 'false')
    return
  }
  const best = working.reduce((a, b) => (better(b, a) ? b : a))
  log(`Best: ${best.name}`)
  if (best.published && !args.has('--force')) {
    log('The published build is still the best one; nothing to do.')
    output('publish', 'false')
    return
  }

  const version = Math.floor(Date.now() / 1000)
  const signature = args.has('--dry-run') ? '' : signBuild(version, best.sha256)
  const manifest = {
    version,
    sha256: best.sha256,
    signature,
    url: `https://github.com/${repo}/releases/download/v${version}/noutube-main.js`,
    source: { repo: best.repo, ref: best.ref, sha: best.sha, date: best.date },
    tests: { smoke: 'ok', live: best.live.result },
    patches: best.patches || [],
  }
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, 'noutube-main.js'), best.bundle)
  writeFileSync(join(OUT, 'noutube-manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(OUT, 'notes.md'), [
    `NouTube for the Ford car app, built from [${best.repo}@${best.sha.slice(0, 8)}]` +
      `(https://github.com/${best.repo}/tree/${best.sha}) (${best.ref}, ${best.date}).`,
    '',
    `Tests: smoke ok, live ${best.live.result}${best.live.detail ? ` (${best.live.detail})` : ''}.`,
    `Local patches: ${(best.patches || []).join(', ') || 'none'}.`,
    '',
    'Candidates:',
    ...candidates.map((candidate) => `- ${candidate.name}: smoke ${candidate.smoke?.ok ? 'ok' : 'failed'}` +
      `${candidate.live ? `, live ${candidate.live.result}` : ''}`),
    '',
    'NouTube is licensed under the GNU AGPL v3; the source is linked above.',
  ].join('\n'))
  log(`Prepared v${version} in ${OUT}`)
  output('publish', args.has('--dry-run') ? 'false' : 'true')
  output('tag', `v${version}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
