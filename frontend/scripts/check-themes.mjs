#!/usr/bin/env node
/**
 * Keeps every colour theme readable, and keeps new code theme-safe.
 *
 *   npm run check:themes
 *
 * 1. Contrast: for each theme in src/styles/themes.css, every text colour must stand out from the
 *    backgrounds it's used on (WCAG: 4.5:1 for text, 3:1 for borders, focus rings and fills).
 * 2. Code guard: colours written straight into components (white, ink as a background, accent as
 *    text, hex values) don't change with the theme. They're only allowed where the background
 *    never changes either (see ALLOWED below).
 *
 * Exits with 1 and a list of problems if anything fails.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const src = join(root, 'src')
const problems = []

// ---------------------------------------------------------------- contrast

const css = readFileSync(join(src, 'styles/themes.css'), 'utf8')
const themes = {}
for (const [, id, body] of css.matchAll(/\[data-theme='([\w-]+)'\]\s*\{([^}]*)\}/g)) {
  themes[id] = Object.fromEntries(
    [...body.matchAll(/--color-([\w-]+):\s*(#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?)/g)].map(([, name, hex]) => [name, hex]),
  )
}

const rgba = (hex) => {
  const value = hex.slice(1)
  const channel = (i) => parseInt(value.slice(i, i + 2), 16)
  return [channel(0), channel(2), channel(4), value.length === 8 ? channel(6) / 255 : 1]
}
/** A see-through colour as it looks on top of `under`. */
const over = (hex, under) => {
  const [r, g, b, a] = rgba(hex)
  const [ur, ug, ub] = rgba(under)
  const mix = (top, bottom) => Math.round(top * a + bottom * (1 - a))
  return `#${[mix(r, ur), mix(g, ug), mix(b, ub)].map((n) => n.toString(16).padStart(2, '0')).join('')}`
}
const luminance = (hex) => {
  const [r, g, b] = rgba(hex).map((n) => n / 255)
  const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const TONES = ['lavender', 'sky', 'peach', 'mint', 'rose', 'neutral', 'sun']
const WHITE = '#FFFFFF'

function pairs(t) {
  const list = []
  const text = (fg, bg, label) => list.push({ fg, bg, min: 4.5, label })
  const ui = (fg, bg, label) => list.push({ fg, bg, min: 3, label })
  for (const ink of ['ink', 'ink-2', 'ink-3', 'muted']) {
    for (const bg of ['page', 'surface', 'field']) text(t[ink], t[bg], `${ink} on ${bg}`)
  }
  for (const tone of TONES) {
    text(t[`${tone}-ink`], t[tone], `${tone}-ink on ${tone}`)
    text(t[`${tone}-ink`], t.surface, `${tone}-ink on surface`)
    text(WHITE, t[`${tone}-solid`], `white on ${tone}-solid`)
  }
  text(WHITE, t.accent, 'white on accent')
  text(WHITE, t['accent-hover'], 'white on accent-hover')
  text(t['night-ink'], t.night, 'night-ink on night')
  text(t['accent-ink'], t.surface, 'accent-ink on surface')
  text(t['accent-ink'], t.page, 'accent-ink on page')
  text(t['accent-ink'], over(t['accent-tint'], t.surface), 'accent-ink on accent-tint')
  text(t.ink, t.lavender, 'ink on lavender (new-row flash)')
  ui(t.focus, t.surface, 'focus outline on surface')
  ui(t.accent, t.surface, 'accent fill against surface')
  for (const n of [1, 2, 3, 4, 5]) ui(t[`chart-${n}`], t.surface, `chart-${n} on surface`)
  text(t.surface, t['chart-1'], 'surface on chart-1 (current person chip)')
  text(t['chart-1'], t.neutral, 'chart-1 on neutral (profile initials)')
  // WhatsApp chats
  for (const bubble of ['bubble-in', 'bubble-out']) {
    text(t['bubble-ink'], t[bubble], `bubble-ink on ${bubble}`)
    text(t['bubble-meta'], t[bubble], `bubble-meta on ${bubble} (time, quotes)`)
    ui(t['tick-read'], t[bubble], `tick-read on ${bubble}`)
  }
  text(WHITE, t['chat-unread'], 'white on chat-unread (unread count)')
  return list
}

const REQUIRED = [
  'page', 'surface', 'field', 'ink', 'ink-2', 'ink-3', 'muted', 'accent', 'accent-hover', 'accent-tint',
  'accent-ink', 'focus', 'night', 'night-ink', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
  'chat-wall', 'chat-pattern', 'bubble-in', 'bubble-out', 'bubble-ink', 'bubble-meta', 'tick-read', 'chat-unread',
  ...TONES.flatMap((tone) => [tone, `${tone}-ink`, `${tone}-solid`]),
]

for (const [id, tokens] of Object.entries(themes)) {
  const missing = REQUIRED.filter((name) => !tokens[name])
  if (missing.length) {
    problems.push(`[${id}] missing tokens: ${missing.join(', ')}`)
    continue
  }
  for (const { fg, bg, min, label } of pairs(tokens)) {
    const ratio = contrast(fg, bg)
    if (ratio < min - 0.005) problems.push(`[${id}] ${label}: ${ratio.toFixed(2)}:1 (needs ${min}:1) — ${fg} on ${bg}`)
  }
}
if (Object.keys(themes).length === 0) problems.push('No themes found in src/styles/themes.css')

// ---------------------------------------------------------------- code guard

// Places whose background never changes with the theme, so fixed colours (white, hex) are fine
// there. The token rules (bg-ink, text-accent) still apply everywhere.
const ALLOWED = [
  'styles/themes.css',
  'index.css',
  'pages/LoginPage.jsx', // pinned to Light
  'pages/distribution/LiveFlow.jsx', // always-dark live console
  'pages/distribution/TeamPeek.jsx',
  'pages/distribution/DistributionEntry.jsx',
  'pages/distribution/distributionFormat.js', // brand colours (dots)
  'components/VfiLogo.jsx',
  'theme/themes.js', // picker swatches
]

const RULES = [
  // bg-ink is fine as an inverted chip (bg-ink text-surface): the pair flips together.
  { pattern: /\bbg-ink\b(?![-/])(?!.*text-(?:surface|page))/, why: 'ink is text: use bg-night (dark chrome) or pair it with text-surface' },
  { pattern: /\bbg-ink\/\d/, why: 'use bg-scrim/… for backdrops' },
  { pattern: /\btext-accent\b(?!-)/, why: 'use text-accent-ink for accent-coloured text' },
  { pattern: /\bbg-white\b/, fixedColour: true, why: 'white doesn’t follow the theme: use bg-surface (or keep it only on a coloured fill and mark // theme-ok)' },
  { pattern: /#[0-9a-fA-F]{6}\b/, fixedColour: true, why: 'hex colour: use a theme token (var(--color-…)) instead' },
]

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(jsx?|css)$/.test(name) ? [path] : []
  })
}

for (const file of walk(src)) {
  const rel = relative(src, file)
  if (rel.startsWith('__') || rel.startsWith('styles/') || rel === 'index.css') continue
  const fixedColoursOk = ALLOWED.includes(rel)
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.includes('theme-ok')) return
      for (const rule of RULES) {
        if (rule.fixedColour && fixedColoursOk) continue
        if (rule.pattern.test(line)) problems.push(`${rel}:${index + 1} ${rule.why}\n    ${line.trim().slice(0, 140)}`)
      }
    })
}

// ---------------------------------------------------------------- report

const themeCount = Object.keys(themes).length
if (problems.length) {
  console.error(`✖ ${problems.length} theme problem(s):\n`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`✓ ${themeCount} themes readable, components theme-safe`)
