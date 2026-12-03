/**
 * Declarative description of a glasses page.
 *
 * Pages never talk to the SDK directly: they return a `PageSpec` and the
 * bridge adapts it to `CreateStartUpPageContainer` / `RebuildPageContainer`.
 * The same spec drives the browser mock preview.
 *
 * All coordinates are glasses pixels on the 576 x 288 canvas, origin top-left.
 */

export type BorderSpec = {
  /** 0-5. 0 = no border. */
  width?: number
  /** 0-15 greyscale level. */
  color?: number
  /** 0-10. Rounded corners. */
  radius?: number
}

export type BaseContainer = {
  /** Unique per page. */
  id: number
  /** Unique per page, max 16 characters. */
  name: string
  x: number
  y: number
  width: number
  height: number
  border?: BorderSpec
  /** Uniform padding, 0-32. */
  padding?: number
  /** Exactly one container per page must set this. */
  capture?: boolean
  /**
   * Stacking order (larger = front). All-or-nothing per page: either every
   * container sets it, or none do and declaration order decides.
   */
  z?: number
}

export type TextContainer = BaseContainer & {
  kind: 'text'
  content: string
  /** Text brightness 0-4 (0 = dimmest). Defaults to 4 on the device. */
  textColor?: number
}

export type ListContainer = BaseContainer & {
  kind: 'list'
  /** Max 20 items, max 64 characters each. */
  items: string[]
  itemWidth?: number
  /** Highlight the selected row with the firmware border. */
  selectBorder?: boolean
}

export type ImageContainer = BaseContainer & {
  kind: 'image'
  /** Base64 image data. Placeholders are created empty and filled later. */
  data?: string
}

export type Container = TextContainer | ListContainer | ImageContainer

export type MenuItem = {
  /** Non-zero uint32, unique within the menu. */
  id: number
  /** Max 32 UTF-8 bytes. */
  label: string
}

export type PageSpec = {
  containers: Container[]
  /** Optional contextual menu (SDK 0.0.14+). */
  menu?: MenuItem[]
}

export const CANVAS = { width: 576, height: 288 } as const

/**
 * Mirrors the firmware limits the SDK enforces. Running this before a bridge
 * call turns a silent rejection into a readable console error.
 */
export function validatePage(spec: PageSpec): string[] {
  const problems: string[] = []
  const ids = new Set<number>()
  const names = new Set<string>()
  const images = spec.containers.filter((c) => c.kind === 'image').length
  const others = spec.containers.length - images

  if (spec.containers.length < 1 || spec.containers.length > 12) {
    problems.push(`containerTotalNum must be 1-12 (got ${spec.containers.length})`)
  }
  if (images > 4) problems.push(`at most 4 image containers (got ${images})`)
  if (others > 8) problems.push(`at most 8 non-image containers (got ${others})`)

  const captures = spec.containers.filter((c) => c.capture)
  if (captures.length !== 1) {
    problems.push(`exactly one container must capture events (got ${captures.length})`)
  }

  for (const c of spec.containers) {
    if (ids.has(c.id)) problems.push(`duplicate containerID ${c.id}`)
    if (names.has(c.name)) problems.push(`duplicate containerName "${c.name}"`)
    ids.add(c.id)
    names.add(c.name)

    if (c.name.length > 16) problems.push(`containerName "${c.name}" exceeds 16 characters`)
    if (c.x < 0 || c.x > CANVAS.width) problems.push(`${c.name}: xPosition ${c.x} out of range`)
    if (c.y < 0 || c.y > CANVAS.height) problems.push(`${c.name}: yPosition ${c.y} out of range`)
    if (c.width < 0 || c.width > CANVAS.width) problems.push(`${c.name}: width ${c.width} out of range`)
    if (c.height < 0 || c.height > CANVAS.height) problems.push(`${c.name}: height ${c.height} out of range`)
    if ((c.padding ?? 0) < 0 || (c.padding ?? 0) > 32) problems.push(`${c.name}: paddingLength must be 0-32`)
    if ((c.border?.width ?? 0) < 0 || (c.border?.width ?? 0) > 5) problems.push(`${c.name}: borderWidth must be 0-5`)

    if (c.kind === 'text') {
      if (c.content.length > 1000) problems.push(`${c.name}: startup content exceeds 1,000 characters`)
      if (c.textColor !== undefined && (c.textColor < 0 || c.textColor > 4)) {
        problems.push(`${c.name}: textColor must be 0-4 (got ${c.textColor})`)
      }
    }
    if (c.kind === 'list') {
      if (c.items.length > 20) problems.push(`${c.name}: list holds at most 20 items`)
      if (c.items.some((item) => item.length > 64)) problems.push(`${c.name}: list items max 64 characters`)
    }
    if (c.kind === 'image' && (c.width > 288 || c.height > 144)) {
      problems.push(`${c.name}: image containers max 288x144 (got ${c.width}x${c.height})`)
    }
  }

  const withZ = spec.containers.filter((c) => c.z !== undefined)
  if (withZ.length > 0 && withZ.length !== spec.containers.length) {
    problems.push('zOrderIndex is all-or-nothing: set it on every container or none')
  }
  if (new Set(withZ.map((c) => c.z)).size !== withZ.length) {
    problems.push('zOrderIndex values must be unique per page')
  }

  if (spec.menu) {
    if (spec.menu.length > 10) problems.push('menu holds at most 10 items')
    if (spec.menu.some((m) => m.id <= 0)) problems.push('menu itemID must be a non-zero uint32')
    if (new Set(spec.menu.map((m) => m.id)).size !== spec.menu.length) problems.push('menu itemIDs must be unique')
  }

  return problems
}
