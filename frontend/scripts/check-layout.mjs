#!/usr/bin/env node
/**
 * Keeps the app shell from scrolling as a whole.
 *
 *   npm run check:layout
 *
 * On desktop only the content area (<main>) may scroll; the sidebar stays put. That breaks if <main>
 * is not a positioned box: an absolutely positioned element inside a long page (Tailwind's `sr-only`
 * table captions and labels are `position: absolute`) then belongs to the whole document and
 * stretches it, so the page scrolls under the sidebar (seen on WhatsApp → AI assistant, 2026-12-18).
 *
 * The top bar (AppHeader) must stay outside <main>, above it: inside, it would scroll away with the page.
 *
 * Exits with 1 if <main> in AppLayout.jsx has lost `relative` or `overflow-y-auto`, or if the header
 * has moved inside <main>.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('../src/layouts/AppLayout.jsx', import.meta.url))
const source = readFileSync(file, 'utf8')
// The element itself (`<main` and a space), not the word "<main>" in a comment.
const main = source.match(/<main\s[\s\S]*?>/)?.[0] ?? ''
const className = main.match(/className="([^"]*)"/)?.[1] ?? ''
const classes = className.split(/\s+/)

const problems = []
if (!classes.includes('relative')) problems.push('<main> needs `relative` so absolutely positioned content stays inside its scroll area')
if (!classes.includes('overflow-y-auto')) problems.push('<main> needs `overflow-y-auto`: it is the only thing that scrolls')
const headerAt = source.search(/<AppHeader\s/)
const mainAt = source.search(/<main\s/)
const mainEnd = source.indexOf('</main>')
if (headerAt === -1) problems.push('the top bar <AppHeader> is missing from the shell')
else if (headerAt > mainAt && headerAt < mainEnd) problems.push('<AppHeader> must sit above <main>, not inside it, so it never scrolls')

if (problems.length) {
  console.error(`✗ src/layouts/AppLayout.jsx\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
  process.exit(1)
}
console.log('✓ app shell: only the content area scrolls; the top bar stays put')
