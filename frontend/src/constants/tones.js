/**
 * Soft-palette tones from index.css. Components take a tone name (e.g. <Pill tone="mint">)
 * and look up the classes here. Classes are written out in full so Tailwind can find them.
 */
export const TONE_CLASSES = {
  lavender: 'bg-lavender text-lavender-ink',
  sky: 'bg-sky text-sky-ink',
  peach: 'bg-peach text-peach-ink',
  mint: 'bg-mint text-mint-ink',
  rose: 'bg-rose text-rose-ink',
  neutral: 'bg-neutral text-neutral-ink',
  sun: 'bg-sun text-sun-ink',
  plain: 'bg-surface text-ink-2',
}

/** Rotating tones for people's initials (avatars), in the design's order. */
export const AVATAR_TONES = ['lavender', 'mint', 'peach', 'sky']

export const SOURCE_TONE = {
  Meta: 'lavender',
  Google: 'peach',
  Website: 'mint',
}

/** Solid source colours for charts and legend dots. */
export const SOURCE_COLOR = {
  Meta: 'bg-src-meta',
  Google: 'bg-src-google',
  Website: 'bg-src-web',
}

export const STATUS_TONE = {
  New: 'sky',
  Contacted: 'lavender',
  'Visit booked': 'peach',
  Converted: 'mint',
  Lost: 'neutral',
}

/** Change badges: good news is mint, bad news is rose. */
export const CHANGE_TONE = {
  positive: 'mint',
  negative: 'rose',
  neutral: 'neutral',
}
