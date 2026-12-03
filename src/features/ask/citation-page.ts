import type { Page, PageContext } from '../../core/app'
import type { AppEvent } from '../../core/events'
import type { PageSpec } from '../../core/types'
import { BRIGHTNESS, GREY, LAYOUT, SCREEN } from '../../ui/tokens'
import { CONTAINER, citationDetailText, citationFooterText } from './render'
import { state } from './state'

/** One cited passage, opened from the sources list. */
export function createCitationPage(index: number): Page {
  return {
    id: `citation-${index}`,
    title: 'Citation',

    build(): PageSpec {
      return {
        containers: [
          LAYOUT.band(0, 40, {
            id: CONTAINER.header,
            name: 'header',
            content: `SOURCE [${state.citations[index]?.number ?? index + 1}]`,
            textColor: BRIGHTNESS.normal,
            border: { width: 1, color: GREY.faint, radius: 4 },
          }),
          LAYOUT.band(44, 200, {
            id: CONTAINER.body,
            name: 'body',
            content: citationDetailText(state, index),
            textColor: BRIGHTNESS.normal,
            border: { width: 1, color: GREY.mid, radius: 4 },
            capture: true,
          }),
          LAYOUT.band(248, 40, {
            id: CONTAINER.footer,
            name: 'footer',
            content: citationFooterText(),
            textColor: BRIGHTNESS.dim,
            padding: 4,
            width: SCREEN.width,
          }),
        ],
      }
    },

    async onEvent(event: AppEvent, ctx: PageContext) {
      if (event.type === 'click') await ctx.back()
    },
  }
}
