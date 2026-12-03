/**
 * Minimal page router.
 *
 * One page on screen at a time. Navigation rebuilds the page (layout change),
 * while live values use `textContainerUpgrade` so the display does not flicker.
 *
 * Double-tap is owned by the router because the OS treats it as back/exit:
 * internal pages pop, the root page raises the system exit dialog with mode 1.
 */

import type { EvenHubEvent } from '@evenrealities/even_hub_sdk'
import type { DisplayBridge } from './bridge'
import { normalizeEvent, type AppEvent } from './events'
import { validatePage, type PageSpec } from './types'

export type PageContext = {
  readonly bridge: DisplayBridge
  navigate(page: Page): Promise<void>
  back(): Promise<void>
  /** Flicker-free update of a text container declared on the current page. */
  updateText(containerID: number, content: string, textColor?: number): Promise<void>
  /** Root exit: mode 1 shows the system confirmation dialog. */
  exit(): Promise<void>
}

export type Page = {
  id: string
  title: string
  build(): PageSpec
  onEvent?(event: AppEvent, ctx: PageContext): void | Promise<void>
  /** Set true if the page wants double-tap itself instead of back/exit. */
  captureDoubleClick?: boolean
}

export class EvenApp {
  private stack: Page[] = []
  private spec: PageSpec | null = null
  private unsubscribe: (() => void) | null = null
  private readonly ctx: PageContext

  constructor(private readonly bridge: DisplayBridge) {
    this.ctx = {
      bridge,
      navigate: (page) => this.navigate(page),
      back: () => this.back(),
      updateText: (id, content, textColor) => this.updateText(id, content, textColor),
      exit: () => this.exit(),
    }
  }

  get current(): Page {
    const page = this.stack[this.stack.length - 1]
    if (!page) throw new Error('[even] router has no active page')
    return page
  }

  get depth(): number {
    return this.stack.length
  }

  get currentID(): string {
    return this.current.id
  }

  /** Drop pages pushed on top of the root (sources, citation details, ...). */
  async popToRoot(): Promise<void> {
    if (this.stack.length <= 1) return
    this.stack = [this.stack[0]]
    await this.render()
  }

  async start(root: Page): Promise<void> {
    this.stack = [root]
    const spec = this.prepare(root)
    const result = await this.bridge.createPage(spec)
    if (result !== 0) {
      const reasons = ['success', 'invalid parameters', 'oversize', 'out of memory']
      throw new Error(`[even] createStartUpPageContainer failed: ${reasons[result] ?? result}`)
    }
    this.spec = spec
    this.unsubscribe = this.bridge.onEvent((event) => void this.handle(event))
    console.info(`[even] started on "${root.id}" (${this.bridge.kind} bridge)`)
  }

  async navigate(page: Page): Promise<void> {
    this.stack.push(page)
    await this.render()
  }

  async back(): Promise<void> {
    if (this.stack.length > 1) {
      this.stack.pop()
      await this.render()
      return
    }
    await this.exit()
  }

  async render(): Promise<void> {
    const spec = this.prepare(this.current)
    const ok = await this.bridge.rebuildPage(spec)
    if (!ok) console.error(`[even] rebuildPageContainer failed on "${this.current.id}"`)
    this.spec = spec
  }

  async updateText(containerID: number, content: string, textColor?: number): Promise<void> {
    const container = this.spec?.containers.find((c) => c.id === containerID)
    if (!container || container.kind !== 'text') {
      console.warn(`[even] updateText: no text container #${containerID} on "${this.current.id}"`)
      return
    }
    // Keep local state so a later rebuild reproduces the latest value.
    container.content = content
    if (textColor !== undefined) container.textColor = textColor
    const ok = await this.bridge.updateText(containerID, container.name, content, textColor)
    if (!ok) console.warn(`[even] textContainerUpgrade failed for "${container.name}"`)
  }

  async exit(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = null
    await this.bridge.shutdown(1)
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  private prepare(page: Page): PageSpec {
    const spec = page.build()
    const problems = validatePage(spec)
    if (problems.length > 0) {
      console.error(`[even] page "${page.id}" violates firmware limits:\n  - ${problems.join('\n  - ')}`)
    }
    return spec
  }

  private async handle(raw: EvenHubEvent): Promise<void> {
    const event = normalizeEvent(raw)
    if (!event) return

    const page = this.current

    switch (event.type) {
      case 'systemExit':
      case 'abnormalExit':
        this.dispose()
        return
      case 'foregroundEnter':
      case 'foregroundExit':
        return
      case 'doubleClick':
        if (!page.captureDoubleClick) {
          await this.back()
          return
        }
        break
    }

    try {
      await page.onEvent?.(event, this.ctx)
    } catch (error) {
      console.error(`[even] "${page.id}" failed handling ${event.type}`, error)
    }
  }
}
