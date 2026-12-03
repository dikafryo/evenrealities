/**
 * Design tokens for the Even G2 canvas.
 *
 * The glasses have no CSS: text is drawn by firmware with a single font, no
 * size, weight or alignment control. These are the numbers the skeleton lays
 * pages out with, kept in one place so the mock preview and the real pages
 * agree.
 */

import { CANVAS, type TextContainer } from '../core/types'

/** Glasses pixel canvas, one per eye. */
export const SCREEN = CANVAS

/**
 * Approximate firmware metrics. The docs say a full-screen text container
 * holds roughly 400-500 characters, which matches this grid:
 * (576 - 16) / 12 = 46 columns x (288 - 16) / 24 = 11 rows.
 *
 * Only the mock preview uses these to draw. The device wraps on its own.
 */
export const TYPE = {
  fontSize: 20,
  lineHeight: 24,
  charWidth: 12,
  padding: 8,
} as const

/** textColor is 0-4, a brightness scale - not a colour. */
export const BRIGHTNESS = {
  dim: 1,
  muted: 2,
  normal: 3,
  bright: 4,
} as const

/** borderColor is 0-15 greyscale. */
export const GREY = {
  black: 0,
  faint: 3,
  mid: 8,
  strong: 15,
} as const

/** Glyphs that render reliably in the firmware font. */
export const GLYPH = {
  cursor: '>',
  bullet: '·',
  selected: '●',
  unselected: '○',
  up: '▲',
  down: '▼',
  play: '▶',
  back: '◀',
  filled: '█',
  empty: '─',
  line: '━',
} as const

/**
 * Firmware font width in cells: Hangul/CJK/full-width glyphs take two ASCII
 * cells, everything else one. Header/footer alignment must use this rather than
 * `String.length`, or a Korean title pushes the status off the lens.
 */
const WIDE_GLYPH =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/

export function glyphWidth(char: string): number {
  return WIDE_GLYPH.test(char) ? 2 : 1
}

export function visualWidth(text: string): number {
  let width = 0
  for (const char of text) width += glyphWidth(char)
  return width
}

export function truncateVisual(text: string, maxColumns: number, ellipsis = '…'): string {
  if (visualWidth(text) <= maxColumns) return text
  const limit = Math.max(1, maxColumns - glyphWidth(ellipsis))
  let out = ''
  let width = 0
  for (const char of text) {
    const size = glyphWidth(char)
    if (width + size > limit) break
    out += char
    width += size
  }
  return out + ellipsis
}

export const LINE = {
  /** Usable columns inside a container of the given width. */
  columns(width: number, padding = TYPE.padding): number {
    return Math.max(1, Math.floor((width - padding * 2) / TYPE.charWidth))
  },
  /** Usable rows inside a container of the given height. */
  rows(height: number, padding = TYPE.padding): number {
    return Math.max(1, Math.floor((height - padding * 2) / TYPE.lineHeight))
  },
  /** Pad a string so it visually centres inside `columns`. */
  center(text: string, columns: number): string {
    const free = columns - text.length
    if (free <= 0) return text
    const left = Math.floor(free / 2)
    return ' '.repeat(left) + text
  },
  /** Fill a string with spaces up to `columns` (left aligned). */
  pad(text: string, columns: number): string {
    return text.length >= columns ? text.slice(0, columns) : text + ' '.repeat(columns - text.length)
  },
  truncate(text: string, columns: number, ellipsis = '…'): string {
    if (text.length <= columns) return text
    return text.slice(0, Math.max(1, columns - ellipsis.length)) + ellipsis
  },
  wrap(text: string, columns: number): string[] {
    const out: string[] = []
    for (const raw of text.split('\n')) {
      if (raw.length <= columns) {
        out.push(raw)
        continue
      }
      let rest = raw
      while (rest.length > columns) {
        out.push(rest.slice(0, columns))
        rest = rest.slice(columns)
      }
      out.push(rest)
    }
    return out
  },
  /** Segmented progress bar using firmware-safe block glyphs. */
  progress(ratio: number, width: number): string {
    const clamped = Math.min(1, Math.max(0, ratio))
    const filled = Math.round(clamped * width)
    return GLYPH.filled.repeat(filled) + GLYPH.empty.repeat(Math.max(0, width - filled))
  },
} as const

export const LAYOUT = {
  /** Full-bleed single text container. */
  full(overrides: Partial<TextContainer> = {}): TextContainer {
    return {
      kind: 'text',
      id: 1,
      name: 'main',
      x: 0,
      y: 0,
      width: SCREEN.width,
      height: SCREEN.height,
      padding: TYPE.padding,
      content: '',
      capture: true,
      ...overrides,
    }
  },
  /** Text container spanning the full width at a fixed height. */
  band(y: number, height: number, overrides: Partial<TextContainer> = {}): TextContainer {
    return {
      kind: 'text',
      id: 1,
      name: 'band',
      x: 0,
      y,
      width: SCREEN.width,
      height,
      padding: TYPE.padding,
      content: '',
      ...overrides,
    }
  },
} as const
