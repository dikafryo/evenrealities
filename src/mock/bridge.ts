import type { EvenHubEvent } from '@evenrealities/even_hub_sdk'
import type { DisplayBridge } from '../core/bridge'
import type { PageSpec } from '../core/types'
import { mountPreview, type Preview } from './preview'

/**
 * In-browser stand-in for the Even App bridge.
 *
 * It emits the same `EvenHubEvent` envelopes as the host, so `core/events.ts`
 * is exercised exactly as it is on hardware. Only the transport differs.
 *
 * Layout: because the real app shows the companion UI on the phone and the
 * result on the glasses, the mock puts both side by side.
 */
export class MockBridge implements DisplayBridge {
  readonly kind = 'mock' as const
  readonly panelHost: HTMLElement
  private readonly preview: Preview

  constructor() {
    const root = document.getElementById('app')
    if (!root) throw new Error('[mock] #app container not found')

    root.textContent = ''
    root.classList.add('er-shell')

    this.panelHost = document.createElement('div')
    this.panelHost.className = 'er-panel'

    const stage = document.createElement('div')
    stage.className = 'er-stage'

    root.append(this.panelHost, stage)
    this.preview = mountPreview(stage)

    console.info('[mock] browser preview active - no glasses attached')
  }

  async createPage(spec: PageSpec): Promise<number> {
    this.preview.showPage(spec)
    return 0
  }

  async rebuildPage(spec: PageSpec): Promise<boolean> {
    this.preview.showPage(spec)
    return true
  }

  async updateText(containerID: number, _containerName: string, content: string, textColor?: number): Promise<boolean> {
    this.preview.screen.updateText(containerID, content, textColor)
    return true
  }

  async shutdown(exitMode: 0 | 1): Promise<boolean> {
    this.preview.showExit(exitMode)
    return true
  }

  onEvent(handler: (event: EvenHubEvent) => void): () => void {
    return this.preview.screen.onEvent(handler)
  }
}
