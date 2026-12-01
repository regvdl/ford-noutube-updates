import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = 'uBlockOrigin/uAssets'
const files = ['filters/quick-fixes.txt', 'filters/filters.txt']
const HOST = 'm.youtube.com'
const mobileRule = 'm.youtube.com##+js(json-edit-fetch-response, ..itemSectionRenderer.contents.*[?.adSlotRenderer], propsToMatch, /get_watch)'
const protectedKeys = new Set(['__proto__', 'prototype', 'constructor'])
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/
export const LIMITS = { paths: 64, fetchRules: 32, pathsPerRule: 32, segments: 12, pattern: 200 }

function validKey(part) {
  return identifier.test(part) && !protectedKeys.has(part)
}

/** Accepts dotted paths of property names plus uBO's [] (every item) and [-] (drop matching item). */
export function validPath(path) {
  const parts = path.split('.')
  if (parts.length > LIMITS.segments || !validKey(parts[parts.length - 1])) return false
  if (parts.filter((part) => part === '[-]').length > 1) return false
  return parts.every((part) => part === '[]' || part === '[-]' || validKey(part))
}

function splitArgs(text) {
  const args = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === ',') { current += ','; i++; continue }
    if (text[i] === ',') { args.push(current.trim()); current = ''; continue }
    current += text[i]
  }
  args.push(current.trim())
  return args
}

function appliesToHost(domains) {
  let match = false
  for (const raw of domains.split(',')) {
    const entry = raw.trim()
    const negated = entry.startsWith('~')
    const name = negated ? entry.slice(1) : entry
    const hit = name === HOST || HOST.endsWith('.' + name) || name === 'youtube.*'
    if (hit && negated) return false
    if (hit) match = true
  }
  return match
}

export function parsePattern(raw) {
  const value = raw.startsWith('url:') ? raw.slice(4) : raw
  if (!value || value.length > LIMITS.pattern || /[\r\n]/.test(value)) return null
  if (value.length > 2 && value.startsWith('/') && value.endsWith('/')) {
    const source = value.slice(1, -1)
    try { new RegExp(source) } catch { return null }
    return { regex: true, source }
  }
  return { regex: false, source: value }
}

export function compileRules(lists, revision, date = '') {
  const prune = new Set()
  const fetchPrune = new Map()
  const setUndefined = new Set()
  const watchKeys = new Set()
  let mobileSections = false
  for (const list of lists) {
    // Do not partially interpret conditional blocks.
    let conditional = 0
    for (const rawLine of list.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith('!#if ')) { conditional++; continue }
      if (line === '!#endif') { conditional = Math.max(0, conditional - 1); continue }
      if (conditional) continue
      if (line === mobileRule) mobileSections = true
      const replace = /^\|\|youtube\.com\/youtubei\/v1\/get_watch\?\$xhr,1p,replace=\/"(adPlacements|adSlots)"\/"no_ads"\/$/.exec(line)
      if (replace) watchKeys.add(replace[1])
      const scriptlet = /^([^#\s]+)##\+js\(([a-z-]+), (.*)\)$/.exec(line)
      if (!scriptlet || !appliesToHost(scriptlet[1])) continue
      const [, , name, argText] = scriptlet
      const args = splitArgs(argText)
      const paths = args[0].split(/\s+/)
      if (name === 'json-prune') {
        if (args.length > 1 || !paths.every(validPath)) continue
        paths.forEach((path) => prune.add(path))
      } else if (name === 'json-prune-fetch-response') {
        if (args.length !== 4 || args[1] !== '' || args[2] !== 'propsToMatch') continue
        const url = parsePattern(args[3])
        if (!url || paths.length > LIMITS.pathsPerRule || !paths.every(validPath)) continue
        fetchPrune.set(JSON.stringify(url), { paths: [...new Set(paths)].sort(), url })
      } else if (name === 'set' || name === 'set-constant') {
        const parts = args[0].split('.')
        if (args.length === 2 && args[1] === 'undefined' && parts.length === 2 && parts.every(validKey)) {
          setUndefined.add(args[0])
        }
      }
    }
  }
  if (lists.some((list) => /(?:^|[\s,])(?:m\.)?youtube\.com[^#\r\n]*#@#\+js\((?:json-prune(?:-fetch-response)?|json-edit-fetch-response|set(?:-constant)?)?(?:[,)]|$)/m.test(list))) {
    throw new Error('Review YouTube scriptlet exceptions before exporting these lists')
  }
  if (!prune.size && !fetchPrune.size && !setUndefined.size && !watchKeys.size && !mobileSections) {
    throw new Error('No compatible uAssets YouTube rules in this revision')
  }
  if (prune.size > LIMITS.paths || setUndefined.size > LIMITS.paths || fetchPrune.size > LIMITS.fetchRules) {
    throw new Error('Too many rules; review the uAssets revision before exporting it')
  }
  return {
    schema: 2,
    revision,
    date,
    prune: [...prune].sort(),
    fetchPrune: [...fetchPrune.values()].sort((a, b) => a.url.source.localeCompare(b.url.source)),
    setUndefined: [...setUndefined].sort(),
    watchKeys: [...watchKeys].sort(),
    mobileSections,
  }
}

/** True when two rule sets apply the same filtering, whatever uAssets revision they came from. */
export function sameFiltering(a, b) {
  const strip = ({ revision, date, ...rules }) => JSON.stringify(rules)
  return strip(a) === strip(b)
}

async function fetchFile(url) {
  const headers = { 'User-Agent': 'ford-youtube-filters' }
  if (process.env.GITHUB_TOKEN && url.startsWith('https://api.github.com/')) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'error', headers })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`)
  return response.text()
}

async function main() {
  const [ref = '--latest', directory = 'out'] = process.argv.slice(2)
  const commit = JSON.parse(await fetchFile(`https://api.github.com/repos/${repo}/commits/${ref === '--latest' ? 'master' : ref}`))
  const revision = commit.sha
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected an immutable 40-character uAssets revision')
  const date = new Date(commit.commit.committer.date).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const base = `https://raw.githubusercontent.com/${repo}/${revision}/`
  const lists = await Promise.all(files.map((file) => fetchFile(base + file)))
  const rules = compileRules(lists, revision, date)
  const license = await fetchFile(base + 'LICENSE')
  const target = resolve(directory)
  await mkdir(target, { recursive: true })
  await writeFile(resolve(target, 'ford-youtube-rules.json'), JSON.stringify(rules, null, 2) + '\n')
  await writeFile(resolve(target, 'uassets-license.txt'), license)
  console.log(`uAssets @ ${revision} (${date}): ${rules.prune.length} JSON paths, ${rules.fetchPrune.length} fetch rules, ` +
    `${rules.setUndefined.length} constants, get_watch=${rules.watchKeys.join(',')}, mobileSections=${rules.mobileSections}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
