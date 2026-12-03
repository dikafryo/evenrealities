import { describe, expect, it } from 'vitest'
import {
  List_ItemEvent,
  MenuItemClickEvent,
  OsEventTypeList,
  Sys_ItemEvent,
  Text_ItemEvent,
  EventSourceType,
} from '@evenrealities/even_hub_sdk'
import { normalizeEvent } from './events'

describe('normalizeEvent', () => {
  it('treats a missing eventType inside an envelope as a click', () => {
    const event = normalizeEvent({ textEvent: new Text_ItemEvent({ containerID: 1, containerName: 'main' }) })
    expect(event).toMatchObject({ type: 'click', containerID: 1, containerName: 'main' })
  })

  it('ignores events with no envelope at all', () => {
    expect(normalizeEvent({})).toBeNull()
  })

  it('matches double-click before click', () => {
    const event = normalizeEvent({
      textEvent: new Text_ItemEvent({ containerID: 1, eventType: OsEventTypeList.DOUBLE_CLICK_EVENT }),
    })
    expect(event?.type).toBe('doubleClick')
  })

  it('reads a tap from sysEvent', () => {
    const event = normalizeEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.CLICK_EVENT, eventSource: EventSourceType.TOUCH_EVENT_FROM_RING }),
    })
    expect(event).toMatchObject({ type: 'click', source: 'ring' })
  })

  it('routes scrolls to the list row that is now focused', () => {
    const event = normalizeEvent({
      listEvent: new List_ItemEvent({
        containerID: 2,
        currentSelectItemIndex: 3,
        currentSelectItemName: 'Third',
        eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT,
      }),
    })
    expect(event).toMatchObject({ type: 'scrollDown', itemIndex: 3, itemName: 'Third' })
  })

  it('keeps long press as a sysEvent pair', () => {
    const start = normalizeEvent({ sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.LONG_PRESS_EVENT }) })
    const end = normalizeEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT }),
    })
    expect(start?.type).toBe('longPress')
    expect(end?.type).toBe('longPressRelease')
  })

  it('surfaces contextual-menu selections', () => {
    const event = normalizeEvent({ menuItemClickEvent: new MenuItemClickEvent({ itemID: 42 }) })
    expect(event).toEqual({ type: 'menu', itemID: 42 })
  })

  it('maps lifecycle events', () => {
    const exit = normalizeEvent({ sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.SYSTEM_EXIT_EVENT }) })
    const foreground = normalizeEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.FOREGROUND_ENTER_EVENT }),
    })
    expect(exit?.type).toBe('systemExit')
    expect(foreground?.type).toBe('foregroundEnter')
  })
})
