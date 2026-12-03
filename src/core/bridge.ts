/**
 * The only place that knows about `@evenrealities/even_hub_sdk`.
 *
 * Everything above this file (pages, router, tokens) speaks `PageSpec` and
 * `EvenHubEvent`. That keeps the app testable in a browser and makes an SDK
 * upgrade a one-file change.
 */

import {
  CreateStartUpPageContainer,
  EvenAppBridge,
  ImageContainerProperty,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'
import type { PageSpec } from './types'

export type BridgeKind = 'even' | 'mock'

export interface DisplayBridge {
  readonly kind: BridgeKind
  /**
   * Where the phone companion UI should render. The mock splits the page into
   * a phone column and a glasses column and returns its phone column; the real
   * bridge leaves this undefined and the app uses the whole page.
   */
  readonly panelHost?: HTMLElement
  /** First page of the session. Returns the SDK result code (0 = success). */
  createPage(spec: PageSpec): Promise<number>
  /** Full redraw. Use only when the layout changes. */
  rebuildPage(spec: PageSpec): Promise<boolean>
  /** Flicker-free in-place text update. */
  updateText(containerID: number, containerName: string, content: string, textColor?: number): Promise<boolean>
  /** exitMode 1 shows the system exit-confirmation dialog (required on the root page). */
  shutdown(exitMode: 0 | 1): Promise<boolean>
  onEvent(handler: (event: EvenHubEvent) => void): () => void
}

function toSdkPage(spec: PageSpec): CreateStartUpPageContainer {
  const textObject = spec.containers
    .filter((c) => c.kind === 'text')
    .map(
      (c) =>
        new TextContainerProperty({
          xPosition: c.x,
          yPosition: c.y,
          width: c.width,
          height: c.height,
          borderWidth: c.border?.width ?? 0,
          borderColor: c.border?.color ?? 0,
          borderRadius: c.border?.radius ?? 0,
          paddingLength: c.padding ?? 0,
          containerID: c.id,
          containerName: c.name,
          content: c.content,
          textColor: c.textColor,
          isEventCapture: c.capture ? 1 : 0,
          zOrderIndex: c.z,
        }),
    )

  const listObject = spec.containers
    .filter((c) => c.kind === 'list')
    .map(
      (c) =>
        new ListContainerProperty({
          xPosition: c.x,
          yPosition: c.y,
          width: c.width,
          height: c.height,
          borderWidth: c.border?.width ?? 0,
          borderColor: c.border?.color ?? 0,
          borderRadius: c.border?.radius ?? 0,
          paddingLength: c.padding ?? 0,
          containerID: c.id,
          containerName: c.name,
          isEventCapture: c.capture ? 1 : 0,
          zOrderIndex: c.z,
          itemContainer: new ListItemContainerProperty({
            itemCount: c.items.length,
            itemName: c.items,
            itemWidth: c.itemWidth ?? c.width,
            isItemSelectBorderEn: c.selectBorder === false ? 0 : 1,
          }),
        }),
    )

  // Image containers are created empty on purpose - pixels go in later via
  // updateImageRawData, which this skeleton does not wrap yet.
  const imageObject = spec.containers
    .filter((c) => c.kind === 'image')
    .map(
      (c) =>
        new ImageContainerProperty({
          xPosition: c.x,
          yPosition: c.y,
          width: c.width,
          height: c.height,
          containerID: c.id,
          containerName: c.name,
          zOrderIndex: c.z,
        }),
    )

  const menuObject = spec.menu
    ? new MenuContainerProperty({
        menuItems: spec.menu.map((m) => new MenuItemProperty({ itemName: m.label, itemID: m.id })),
      })
    : undefined

  return new CreateStartUpPageContainer({
    containerTotalNum: spec.containers.length,
    textObject,
    listObject,
    imageObject,
    menuObject,
  })
}

class EvenBridge implements DisplayBridge {
  readonly kind = 'even' as const

  constructor(private readonly bridge: EvenAppBridge) {}

  createPage(spec: PageSpec): Promise<number> {
    return this.bridge.createStartUpPageContainer(toSdkPage(spec))
  }

  rebuildPage(spec: PageSpec): Promise<boolean> {
    const page = toSdkPage(spec)
    return this.bridge.rebuildPageContainer(
      new RebuildPageContainer({
        containerTotalNum: page.containerTotalNum,
        textObject: page.textObject,
        listObject: page.listObject,
        imageObject: page.imageObject,
        menuObject: page.menuObject,
      }),
    )
  }

  updateText(containerID: number, containerName: string, content: string, textColor?: number): Promise<boolean> {
    return this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({ containerID, containerName, content, textColor }),
    )
  }

  shutdown(exitMode: 0 | 1): Promise<boolean> {
    return this.bridge.shutDownPageContainer(exitMode)
  }

  onEvent(handler: (event: EvenHubEvent) => void): () => void {
    return this.bridge.onEvenHubEvent(handler)
  }
}

/**
 * Mock mode is opt-in on the dev server only:
 *   ?mock=1  force the browser preview
 *   ?bridge=real  force the SDK bridge
 * When neither is present we trust the host: flutter_inappwebview only exists
 * inside the Even Realities App WebView.
 */
function shouldUseMock(): boolean {
  const params = new URLSearchParams(window.location.search)
  if (params.get('bridge') === 'real') return false
  if (params.get('mock') === '1' || params.get('mock') === '') return true
  return typeof (window as unknown as Record<string, unknown>).flutter_inappwebview === 'undefined'
}

export async function createBridge(): Promise<DisplayBridge> {
  // import.meta.env.DEV is statically false in `vite build`, so the mock never
  // ships inside the .ehpk.
  if (import.meta.env.DEV && shouldUseMock()) {
    const { MockBridge } = await import('../mock/bridge')
    return new MockBridge()
  }

  const bridge = await waitForEvenAppBridge()
  return new EvenBridge(bridge)
}
