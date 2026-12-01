// The Ford app's local NouTube optimisations (see third_party/noutube/NOTICE.md in the app).
// Each patch is applied only when upstream code still has the expected shape, so an upstream
// refactor never breaks the build; it just leaves that optimisation out.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PATCHES = [
  {
    name: 'music-only-dialogs',
    file: 'content/main.ts',
    apply: (source) => source.includes("location.host === 'music.youtube.com'")
      ? null
      : source.replace(/^(\s*)handleDialogs\(\)\s*$/m,
        "$1if (location.host === 'music.youtube.com') handleDialogs()"),
  },
  {
    name: 'idle-dislike-observer',
    file: 'content/dislikes.ts',
    apply: (source) => !/function isEnabled\b/.test(source) || /if \(!isEnabled\(\)\) return\n/.test(source)
      ? null
      : source.replace(/(new MutationObserver\(\(\) => \{\n)/, '$1    if (!isEnabled()) return\n'),
  },
  {
    name: 'idle-blocklist-observer',
    file: 'content/blocklist.ts',
    apply: (source) => !/function getBlocklist\b/.test(source) || source.includes('blocklist.keywords.length')
      ? null
      : source.replace(/(new MutationObserver\(\(mutations\) => \{\n)/,
        '$1    const fordBlocklist = getBlocklist()\n' +
        '    if (!fordBlocklist.keywords?.length && !fordBlocklist.channels?.length) return\n'),
  },
]

export function applyPatches(dir) {
  const applied = []
  for (const patch of PATCHES) {
    const path = join(dir, patch.file)
    if (!existsSync(path)) continue
    const source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
    const result = patch.apply(source)
    if (result == null || result === source) continue
    writeFileSync(path, result)
    applied.push(patch.name)
  }
  return applied
}
