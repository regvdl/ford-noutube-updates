// Publishes out/ to rules/ only when the filtering itself changed, not just the uAssets revision.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { sameFiltering } from './compile-uassets.mjs'

const fresh = JSON.parse(readFileSync('out/ford-youtube-rules.json', 'utf8'))
const target = 'rules/ford-youtube-rules.json'
if (existsSync(target) && sameFiltering(fresh, JSON.parse(readFileSync(target, 'utf8')))) {
  console.log(`Filtering unchanged at uAssets ${fresh.revision}; nothing to publish.`)
} else {
  mkdirSync('rules', { recursive: true })
  copyFileSync('out/ford-youtube-rules.json', target)
  copyFileSync('out/uassets-license.txt', 'rules/uassets-license.txt')
  console.log(`Publishing filters from uAssets ${fresh.revision} (${fresh.date}).`)
}
