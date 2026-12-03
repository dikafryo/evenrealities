/**
 * Normalises the SDK's event envelopes into one flat, app-facing union.
 *
 * Firmware quirks handled here (see the official docs):
 * - CLICK_EVENT is 0, and protobuf drops zero values, so a single tap often
 *   arrives with `eventType: undefined`. Undefined means click, but only
 *   inside an envelope that actually exists.
 * - Taps, double-taps and long presses arrive on `sysEvent`; text scrolls on
 *   `textEvent`; list selection on `listEvent`. Double-tap must be matched
 *   before click.
 * - Long press is always `sysEvent` with no `eventSource`.
 */

import { EventSourceType, OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk'

export type InputSource = 'glassesR' | 'glassesL' | 'ring' | 'unknown'

export type NavAction = 'click' | 'doubleClick' | 'scrollUp' | 'scrollDown' | 'longPress' | 'longPressRelease'

export type AppEvent =
  | {
      type: NavAction
      source: InputSource
      containerID?: number
      containerName?: string
      /** Current list row, when the source was a list container. */
      itemIndex?: number
      itemName?: string
    }
  | { type: 'menu'; itemID: number }
  | { type: 'imu'; x: number; y: number; z: number }
  | { type: 'audio'; pcm: Uint8Array; source: string; direction: number | null }
  | { type: 'foregroundEnter' | 'foregroundExit' | 'systemExit' | 'abnormalExit' }

function typeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

function sourceOf(raw?: EventSourceType): InputSource {
  switch (raw) {
    case EventSourceType.TOUCH_EVENT_FROM_GLASSES_R:
      return 'glassesR'
    case EventSourceType.TOUCH_EVENT_FROM_GLASSES_L:
      return 'glassesL'
    case EventSourceType.TOUCH_EVENT_FROM_RING:
      return 'ring'
    default:
      return 'unknown'
  }
}

export function normalizeEvent(event: EvenHubEvent): AppEvent | null {
  // Contextual-menu selections bypass container routing entirely.
  if (event.menuItemClickEvent) {
    return { type: 'menu', itemID: event.menuItemClickEvent.itemID ?? 0 }
  }

  if (event.audioEvent) {
    const { audioPcm, source, direction } = event.audioEvent
    return {
      type: 'audio',
      pcm: audioPcm instanceof Uint8Array ? audioPcm : new Uint8Array(audioPcm ?? []),
      source: source ?? 'glasses',
      direction: direction ?? null,
    }
  }

  const sys = event.sysEvent
  if (sys?.imuData) {
    return { type: 'imu', x: sys.imuData.x ?? 0, y: sys.imuData.y ?? 0, z: sys.imuData.z ?? 0 }
  }

  const sysType = typeOf(sys)
  const textType = typeOf(event.textEvent)
  const listType = typeOf(event.listEvent)
  const list = event.listEvent

  switch (sysType) {
    case OsEventTypeList.LONG_PRESS_EVENT:
      return { type: 'longPress', source: sourceOf(sys?.eventSource) }
    case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
      return { type: 'longPressRelease', source: sourceOf(sys?.eventSource) }
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      return { type: 'foregroundEnter' }
    case OsEventTypeList.FOREGROUND_EXIT_EVENT:
      return { type: 'foregroundExit' }
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      return { type: 'abnormalExit' }
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
      return { type: 'systemExit' }
  }

  if (listType === OsEventTypeList.DOUBLE_CLICK_EVENT || textType === OsEventTypeList.DOUBLE_CLICK_EVENT || sysType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    return {
      type: 'doubleClick',
      source: sourceOf(sys?.eventSource),
      containerID: list?.containerID ?? event.textEvent?.containerID,
      containerName: list?.containerName ?? event.textEvent?.containerName,
    }
  }

  if (listType === OsEventTypeList.SCROLL_TOP_EVENT || textType === OsEventTypeList.SCROLL_TOP_EVENT) {
    return {
      type: 'scrollUp',
      source: sourceOf(sys?.eventSource),
      containerID: list?.containerID ?? event.textEvent?.containerID,
      containerName: list?.containerName ?? event.textEvent?.containerName,
      itemIndex: list?.currentSelectItemIndex,
      itemName: list?.currentSelectItemName,
    }
  }

  if (listType === OsEventTypeList.SCROLL_BOTTOM_EVENT || textType === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
    return {
      type: 'scrollDown',
      source: sourceOf(sys?.eventSource),
      containerID: list?.containerID ?? event.textEvent?.containerID,
      containerName: list?.containerName ?? event.textEvent?.containerName,
      itemIndex: list?.currentSelectItemIndex,
      itemName: list?.currentSelectItemName,
    }
  }

  if (listType === OsEventTypeList.CLICK_EVENT || textType === OsEventTypeList.CLICK_EVENT || sysType === OsEventTypeList.CLICK_EVENT) {
    return {
      type: 'click',
      source: sourceOf(sys?.eventSource),
      containerID: list?.containerID ?? event.textEvent?.containerID,
      containerName: list?.containerName ?? event.textEvent?.containerName,
      itemIndex: list?.currentSelectItemIndex,
      itemName: list?.currentSelectItemName,
    }
  }

  return null
}
