/**
 * Browser-only renderer for the 576 x 288 glasses canvas.
 *
 * This is deliberately NOT a pixel-accurate emulator. It approximates the
 * firmware font grid (see `ui/tokens.ts`) so layout, copy length, and event
 * logic can be checked without hardware. Always confirm visuals on a real G2.
 */

import type { EvenHubEvent } from '@evenrealities/even_hub_sdk'
import { List_ItemEvent, OsEventTypeList, Sys_ItemEvent, Text_ItemEvent } from '@evenrealities/even_hub_sdk'
import type { Container, ListContainer, PageSpec, TextContainer } from '../core/types'
import { SCREEN, TYPE, truncateVisual, visualWidth } from '../ui/tokens'

export type MockAction = 'click' | 'doubleClick' | 'scrollUp' | 'scrollDown' | 'longPress' | 'longPressRelease'

const BACKGROUND = '#08110b'
const LIT = '125, 255, 158'

/** textColor 0-4 -> perceived brightness. */
const TEXT_ALPHA = [0.14, 0.32, 0.54, 0.76, 1]

function borderAlpha(grey: number): number {
  return Math.min(1, Math.max(0.12, grey / 15))
}

export class MockScreen {
  readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private spec: PageSpec | null = null
  private listeners = new Set<(event: EvenHubEvent) => void>()
  private scroll = new Map<number, number>()
  private selection = new Map<number, number>()
  private clickTimer: number | null = null
  private longPressTimer: number | null = null
  private longPressFired = false
  private pointerDownAt = 0

  constructor() {
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'er-lens'
    this.canvas.width = SCREEN.width * 2
    this.canvas.height = SCREEN.height * 2
    const ctx = this.canvas.getContext('2d')
    if (!ctx) throw new Error('[mock] canvas 2d context unavailable')
    this.ctx = ctx

    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e))
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e))
    this.canvas.addEventListener('pointercancel', () => this.cancelPress())
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
  }

  onEvent(handler: (event: EvenHubEvent) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  setPage(spec: PageSpec | null): void {
    this.spec = spec
    // A rebuild resets firmware focus, so the mock forgets scroll/selection too.
    this.scroll.clear()
    this.selection.clear()
    this.render()
  }

  updateText(containerID: number, content: string, textColor?: number): void {
    const container = this.spec?.containers.find((c) => c.id === containerID)
    if (container?.kind !== 'text') return
    container.content = content
    if (textColor !== undefined) container.textColor = textColor
    this.render()
  }

  render(): void {
    const { ctx } = this
    const scale = 2
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, SCREEN.width, SCREEN.height)
    ctx.fillStyle = BACKGROUND
    ctx.fillRect(0, 0, SCREEN.width, SCREEN.height)

    if (!this.spec) return

    // Larger z renders in front. Without z, declaration order wins.
    const ordered = this.spec.containers
      .map((container, index) => ({ container, index }))
      .sort((a, b) => (a.container.z ?? 0) - (b.container.z ?? 0) || a.index - b.index)

    for (const { container } of ordered) this.drawContainer(container)
  }

  /** Drives input without a pointer - used by the control buttons and CI. */
  input(action: MockAction): void {
    const container = this.captureContainer()
    if (!container) return

    if (action === 'scrollUp' || action === 'scrollDown') {
      this.scrollBy(container, action === 'scrollUp' ? -1 : 1)
      this.render()
      return
    }

    // Buttons act on the focused row, the way a temple tap does, rather than
    // guessing from a pointer position.
    if (container.kind === 'list') {
      this.emit(container, action, this.selection.get(container.id) ?? 0)
    } else {
      this.emit(container, action)
    }
    this.render()
  }

  private captureContainer(): Container | undefined {
    return this.spec?.containers.find((c) => c.capture)
  }

  private drawContainer(container: Container): void {
    if (container.border?.width) {
      const radius = container.border.radius ?? 0
      this.ctx.save()
      this.ctx.strokeStyle = `rgba(${LIT}, ${borderAlpha(container.border.color ?? 15)})`
      this.ctx.lineWidth = container.border.width
      this.ctx.beginPath()
      this.roundRect(container.x + 0.5, container.y + 0.5, container.width - 1, container.height - 1, radius)
      this.ctx.stroke()
      this.ctx.restore()
    }

    if (container.kind === 'text') this.drawText(container)
    else if (container.kind === 'list') this.drawList(container)
  }

  private drawText(container: TextContainer): void {
    const padding = container.padding ?? 0
    const columns = Math.max(1, Math.floor((container.width - padding * 2) / TYPE.charWidth))
    const lines = wrap(container.content, columns)
    const visible = Math.max(1, Math.floor((container.height - padding * 2) / TYPE.lineHeight))
    const offset = Math.min(this.scroll.get(container.id) ?? 0, Math.max(0, lines.length - visible))
    const alpha = TEXT_ALPHA[clamp(container.textColor ?? 4, 0, 4)]

    this.ctx.save()
    clipRect(this.ctx, container, padding)
    this.ctx.font = `${TYPE.fontSize}px "DejaVu Sans Mono", ui-monospace, monospace`
    this.ctx.textBaseline = 'top'
    this.ctx.fillStyle = `rgba(${LIT}, ${alpha})`

    for (let row = 0; row < visible; row += 1) {
      const line = lines[offset + row]
      if (line === undefined) break
      this.ctx.fillText(line, container.x + padding, container.y + padding + row * TYPE.lineHeight)
    }
    this.ctx.restore()
  }

  private drawList(container: ListContainer): void {
    const padding = container.padding ?? 0
    const rowHeight = TYPE.lineHeight + 4
    const visible = Math.max(1, Math.floor((container.height - padding * 2) / rowHeight))
    const selected = this.selection.get(container.id) ?? 0
    const offset = Math.min(this.scroll.get(container.id) ?? 0, Math.max(0, container.items.length - visible))

    this.ctx.save()
    clipRect(this.ctx, container, padding)
    this.ctx.font = `${TYPE.fontSize}px "DejaVu Sans Mono", ui-monospace, monospace`
    this.ctx.textBaseline = 'top'

    for (let row = 0; row < visible; row += 1) {
      const index = offset + row
      const item = container.items[index]
      if (item === undefined) break
      const y = container.y + padding + row * rowHeight
      const active = index === selected
      this.ctx.fillStyle = `rgba(${LIT}, ${active ? TEXT_ALPHA[4] : TEXT_ALPHA[2]})`
      const label = (active ? '● ' : '○ ') + item
      this.ctx.fillText(truncateVisual(label, Math.floor((container.width - padding * 2) / TYPE.charWidth)), container.x + padding, y)

      if (active) {
        this.ctx.strokeStyle = `rgba(${LIT}, 0.9)`
        this.ctx.lineWidth = 1
        this.ctx.beginPath()
        this.roundRect(
          container.x + padding + 1,
          y - 2,
          container.width - padding * 2 - 2,
          rowHeight - 2,
          3,
        )
        this.ctx.stroke()
      }
    }
    this.ctx.restore()
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    this.canvas.setPointerCapture(event.pointerId)
    this.pointerDownAt = performance.now()
    this.longPressFired = false
    this.longPressTimer = window.setTimeout(() => {
      this.longPressTimer = null
      this.longPressFired = true
      this.emitAtPoint(event.clientX, event.clientY, 'longPress')
    }, 600)
  }

  private onPointerUp(event: PointerEvent): void {
    const held = performance.now() - this.pointerDownAt

    if (this.longPressTimer !== null) {
      window.clearTimeout(this.longPressTimer)
      this.longPressTimer = null
    }

    if (this.longPressFired) {
      this.emitAtPoint(event.clientX, event.clientY, 'longPressRelease')
      return
    }
    if (held > 600) return

    // Delay single taps so a second tap can be recognised as a double-tap,
    // matching firmware behaviour (a double-tap does not also emit a click).
    if (this.clickTimer !== null) {
      window.clearTimeout(this.clickTimer)
      this.clickTimer = null
      this.emitAtPoint(event.clientX, event.clientY, 'doubleClick')
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = null
      this.emitAtPoint(point.x, point.y, 'click')
    }, 220)
  }

  private cancelPress(): void {
    if (this.longPressTimer !== null) window.clearTimeout(this.longPressTimer)
    this.longPressTimer = null
    this.longPressFired = false
  }

  private onWheel(event: WheelEvent): void {
    const container = this.captureContainer()
    if (!container) return
    event.preventDefault()
    this.scrollBy(container, event.deltaY > 0 ? 1 : -1)
    this.render()
  }

  private scrollBy(container: Container, delta: number): void {
    const key = container.id
    const current = this.scroll.get(key) ?? 0
    const next = Math.max(0, current + delta)
    this.scroll.set(key, next)

    if (container.kind === 'list') {
      const selection = Math.max(0, Math.min(container.items.length - 1, (this.selection.get(key) ?? 0) + delta))
      this.selection.set(key, selection)
      this.emit(container, delta < 0 ? 'scrollUp' : 'scrollDown', selection)
      return
    }
    this.emit(container, delta < 0 ? 'scrollUp' : 'scrollDown')
  }

  private emitAt(container: Container, y: number, action: MockAction): void {
    if (container.kind === 'list') {
      const index = this.indexAt(container, y)
      this.selection.set(container.id, index)
      this.emit(container, action, index)
      return
    }
    this.emit(container, action)
  }

  private indexAt(container: ListContainer, y: number): number {
    const padding = container.padding ?? 0
    const rowHeight = TYPE.lineHeight + 4
    const offset = this.scroll.get(container.id) ?? 0
    const raw = offset + Math.floor((y - container.y - padding) / rowHeight)
    return Math.max(0, Math.min(container.items.length - 1, raw))
  }

  private emitAtPoint(clientX: number, clientY: number, action: MockAction): void {
    const container = this.captureContainer()
    if (!container) return
    const rect = this.canvas.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * SCREEN.width
    const y = ((clientY - rect.top) / rect.height) * SCREEN.height

    if (x < container.x || x > container.x + container.width || y < container.y || y > container.y + container.height) {
      return
    }
    this.emitAt(container, y, action)
    this.render()
  }

  private emit(container: Container, action: MockAction, itemIndex?: number): void {
    const eventType = EVENT_TYPE[action]

    // Firmware delivers long press on sysEvent and never on the capturing
    // container's textEvent/listEvent.
    if (action === 'longPress' || action === 'longPressRelease') {
      const envelope: EvenHubEvent = {
        sysEvent: new Sys_ItemEvent({
          eventType,
        }),
      }
      for (const listener of this.listeners) listener(envelope)
      return
    }

    // Match firmware: click is 0 and is often omitted on the wire.
    const wireType = eventType === OsEventTypeList.CLICK_EVENT ? undefined : eventType

    const envelope: EvenHubEvent =
      container.kind === 'list'
        ? {
            listEvent: new List_ItemEvent({
              containerID: container.id,
              containerName: container.name,
              currentSelectItemIndex: itemIndex,
              currentSelectItemName: itemIndex === undefined ? undefined : container.items[itemIndex],
              eventType: wireType,
            }),
          }
        : {
            textEvent: new Text_ItemEvent({
              containerID: container.id,
              containerName: container.name,
              eventType: wireType,
            }),
          }

    for (const listener of this.listeners) listener(envelope)
  }

  private roundRect(x: number, y: number, width: number, height: number, radius: number): void {
    const r = Math.min(radius, width / 2, height / 2)
    this.ctx.moveTo(x + r, y)
    this.ctx.arcTo(x + width, y, x + width, y + height, r)
    this.ctx.arcTo(x + width, y + height, x, y + height, r)
    this.ctx.arcTo(x, y + height, x, y, r)
    this.ctx.arcTo(x, y, x + width, y, r)
    this.ctx.closePath()
  }
}

const EVENT_TYPE: Record<MockAction, OsEventTypeList> = {
  click: OsEventTypeList.CLICK_EVENT,
  doubleClick: OsEventTypeList.DOUBLE_CLICK_EVENT,
  scrollUp: OsEventTypeList.SCROLL_TOP_EVENT,
  scrollDown: OsEventTypeList.SCROLL_BOTTOM_EVENT,
  longPress: OsEventTypeList.LONG_PRESS_EVENT,
  longPressRelease: OsEventTypeList.LONG_PRESS_RELEASE_EVENT,
}

function wrap(text: string, columns: number): string[] {
  const out: string[] = []
  for (const raw of text.split('\n')) {
    if (visualWidth(raw) <= columns) {
      out.push(raw)
      continue
    }
    let line = ''
    let width = 0
    for (const char of raw) {
      const size = visualWidth(char)
      if (width + size > columns) {
        out.push(line)
        line = ''
        width = 0
      }
      line += char
      width += size
    }
    out.push(line)
  }
  return out
}

function clipRect(ctx: CanvasRenderingContext2D, container: Container, padding: number): void {
  ctx.beginPath()
  ctx.rect(container.x + padding, container.y + padding, container.width - padding * 2, container.height - padding * 2)
  ctx.clip()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
