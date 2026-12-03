import type { Page, PageContext } from '../../core/app'
import type { AppEvent } from '../../core/events'
import type { PageSpec } from '../../core/types'
import { BRIGHTNESS, GREY, LAYOUT, SCREEN } from '../../ui/tokens'
import {
  CONTAINER,
  citationItems,
  sourcesFooterText,
  sourcesHeaderText,
} from './render'
import { state } from './state'

/**
 * Citation list. A tap on a row opens the cited passage; double-tap pops back
 * to the answer (handled by the router).
 */
export function createSourcesPage(actions: { open(index: number): void }): Page {
  return {
    id: 'sources',
    title: 'Sources',

    build(): PageSpec {
      return {
        containers: [
          LAYOUT.band(0, 40, {
            id: CONTAINER.header,
            name: 'header',
            content: sourcesHeaderText(state),
            textColor: BRIGHTNESS.normal,
            border: { width: 1, color: GREY.faint, radius: 4 },
          }),
          {
            kind: 'list',
            id: CONTAINER.list,
            name: 'citations',
            x: 0,
            y: 44,
            width: SCREEN.width,
            height: 200,
            padding: 8,
            items: citationItems(state),
            itemWidth: SCREEN.width,
            capture: true,
            border: { width: 1, color: GREY.mid, radius: 4 },
          },
          LAYOUT.band(248, 40, {
            id: CONTAINER.footer,
            name: 'footer',
            content: sourcesFooterText(),
            textColor: BRIGHTNESS.dim,
            padding: 4,
            width: SCREEN.width,
          }),
        ],
      }
    },

    async onEvent(event: AppEvent, _ctx: PageContext) {
      if (event.type === 'click' && event.itemIndex !== undefined) {
        actions.open(event.itemIndex)
      }
    },
  }
}
