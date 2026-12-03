import type { Page, PageContext } from '../../core/app'
import type { AppEvent } from '../../core/events'
import type { PageSpec } from '../../core/types'
import { BRIGHTNESS, GREY, LAYOUT, SCREEN } from '../../ui/tokens'
import { CONTAINER, answerText, footerText, headerText } from './render'
import { state } from './state'

/**
 * Root page. Layout is fixed for the whole session:
 *
 *   0   +--------------------------+
 *       | notebook title    READY  |  40px
 *   44  +--------------------------+
 *       | answer (scrolls)         | 200px, event capture
 *  244  +--------------------------+
 *       | Tap: sources  ...        |  40px
 *  284  +--------------------------+
 *
 * Every update after the first ask is a textContainerUpgrade, so the display
 * does not flicker while an answer arrives.
 */
export function createAnswerPage(actions: { showSources(): void; retry(): void }): Page {
  return {
    id: 'answer',
    title: 'Even NotebookLM',

    build(): PageSpec {
      return {
        containers: [
          LAYOUT.band(0, 40, {
            id: CONTAINER.header,
            name: 'header',
            content: headerText(state),
            textColor: BRIGHTNESS.normal,
            border: { width: 1, color: GREY.faint, radius: 4 },
          }),
          LAYOUT.band(44, 200, {
            id: CONTAINER.body,
            name: 'body',
            content: answerText(state),
            textColor: BRIGHTNESS.bright,
            border: { width: 1, color: GREY.mid, radius: 4 },
            capture: true,
          }),
          LAYOUT.band(248, 40, {
            id: CONTAINER.footer,
            name: 'footer',
            content: footerText(state),
            textColor: BRIGHTNESS.dim,
            padding: 4,
            width: SCREEN.width,
          }),
        ],
      }
    },

    async onEvent(event: AppEvent, _ctx: PageContext) {
      if (event.type === 'longPress') {
        actions.retry()
        return
      }
      if (event.type === 'click') {
        if (state.citations.length > 0) actions.showSources()
        else if (state.status === 'error') actions.retry()
      }
    },
  }
}
