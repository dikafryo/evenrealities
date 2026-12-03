/**
 * Glasses copy for the answer, sources and citation pages.
 *
 * The G2 has no CSS: one firmware font, no size/weight. Text containers wrap
 * and scroll on their own, so this module only keeps strings short enough to be
 * useful and free of markdown clutter.
 */

import { LINE, SCREEN, truncateVisual, visualWidth } from '../../ui/tokens'
import type { AskState } from './state'

export const CONTAINER = {
  header: 1,
  body: 2,
  footer: 3,
  list: 4,
} as const

const COLUMNS = LINE.columns(SCREEN.width)
/** Startup text containers are capped at 1,000 characters by the firmware. */
const MAX_BODY = 980

export function headerText(state: AskState): string {
  const fallback = state.link === 'online' ? 'NO NOTEBOOK' : 'EVEN NOTEBOOKLM'
  const title = state.notebooks.find((item) => item.id === state.notebookId)?.title ?? fallback
  const status = statusText(state)
  const width = Math.max(6, COLUMNS - status.length - 1)
  const left = truncateVisual(title, width)
  const gap = Math.max(1, COLUMNS - visualWidth(left) - status.length)
  return left + ' '.repeat(gap) + status
}

function statusText(state: AskState): string {
  if (state.proxyDown) return 'OFFLINE'
  if (state.link === 'unknown' || state.link === 'waiting' || state.link === 'unlinked') return 'LINK'
  if (state.link === 'offline') return 'OFFLINE'
  if (state.authMissing) return 'NO AUTH'
  if (state.cliMissing) return 'NO CLI'
  if (state.setupError) return 'ERROR'
  if (state.mockMode) return 'MOCK'
  switch (state.status) {
    case 'loading':
      return 'ASKING'
    case 'error':
      return 'ERROR'
    case 'done':
      return 'READY'
    default:
      return 'READY'
  }
}

export function answerText(state: AskState): string {
  if (state.link === 'waiting') {
    return clip(
      `폰에서 NotebookLM 연결을 완료하세요.\n\n` +
        (state.pairCode ? `코드: ${state.pairCode}\n\n` : '') +
        'PC에서 연결 명령을 실행하면\n이 화면이 자동으로 바뀝니다.',
    )
  }

  if (state.link === 'unlinked' || state.link === 'unknown') {
    return clip(
      state.pairError
        ? '연결 코드가 만료되었거나\n발급에 실패했습니다.\n\n폰에서 새 코드를 받으세요.'
        : '폰에서 연결 코드를 받는 중입니다...\n\n잠시만 기다려 주세요.',
    )
  }

  if (state.link === 'offline') {
    return clip(
      '커넥터가 꺼져 있습니다.\n\n' +
        'PC에서 connector를 실행한 뒤\n폰에서 다시 확인하세요.\n\n' +
        '연결 코드가 만료됐다면\n폰에서 새 코드를 받으세요.',
    )
  }

  if (state.authMissing) {
    return clip(
      '커넥터 PC의 NotebookLM 세션이 없습니다.\n\n' +
        'PC에서 npm run login을 실행한 뒤\n폰에서 다시 확인하세요.',
    )
  }

  if (state.cliMissing) {
    return clip(
      '커넥터 PC에 notebooklm CLI가 없습니다.\n\n' +
        'notebooklm-py를 설치한 뒤\nconnector를 다시 실행하세요.',
    )
  }

  if (state.status === 'loading') {
    return '자료를 조회하고\n답변을 정리하는 중입니다...'
  }

  if (state.status === 'error') {
    return clip(`오류\n\n${state.error ?? '알 수 없는 오류가 발생했습니다.'}\n\n폰에서 다시 시도하거나 안경을 길게 누르세요.`)
  }

  if (state.status === 'done') {
    const parts = [state.digest || plainText(state.answer)]
    if (state.citations.length > 0) {
      const refs = state.citations
        .slice(0, 6)
        .map((item) => `[${item.number}] ${truncateVisual(item.title || shortId(item.sourceId), COLUMNS - 6)}`)
        .join('\n')
      parts.push(`[출처]\n${refs}`)
    }
    return clip(parts.join('\n\n'))
  }

  return clip(
    '폰에서 질문을 입력하면\nNotebookLM 자료에서 근거를 찾아\n이 화면에 정리합니다.\n\n' +
      '안경을 탭하면 출처를,\n길게 누르면 다시 질문합니다.',
  )
}

export function footerText(state: AskState): string {
  if (state.link === 'waiting') return '폰에서 연결 코드 확인'
  if (state.link === 'unlinked') return '폰에서 연결 준비 중'
  if (state.link === 'offline') return '폰에서 다시 확인'
  if (state.authMissing || state.cliMissing) return '폰에서 로그인 안내 확인'
  if (state.status === 'loading') return '조회 중...   Double-tap: exit'
  if (state.status === 'error') return 'Tap: retry   Double-tap: exit'
  if (state.status === 'done' && state.citations.length > 0) {
    return `Tap: sources (${state.citations.length})   Hold: retry`
  }
  if (state.status === 'done') return 'Hold: retry   Double-tap: exit'
  return '폰에서 질문 입력   Double-tap: exit'
}

export function sourcesHeaderText(state: AskState): string {
  const title = state.notebooks.find((item) => item.id === state.notebookId)?.title ?? 'SOURCES'
  const right = `SOURCES ${state.citations.length}`
  const left = truncateVisual(title, Math.max(6, COLUMNS - right.length - 1))
  return left + ' '.repeat(Math.max(1, COLUMNS - visualWidth(left) - right.length)) + right
}

export function citationItems(state: AskState): string[] {
  return state.citations.slice(0, 20).map((item) => {
    const title = item.title || shortId(item.sourceId)
    return truncateVisual(`[${item.number}] ${title}`, COLUMNS - 4)
  })
}

export function citationDetailText(state: AskState, index: number): string {
  const item = state.citations[index]
  if (!item) return '출처 정보가 없습니다.'
  const body = plainText(item.text || '이 출처의 발췌문이 비어 있습니다.')
  return clip(`[${item.number}] ${item.title || shortId(item.sourceId)}\n\n${body}`)
}

export function sourcesFooterText(): string {
  return 'Tap: passage   Double-tap: back'
}

export function citationFooterText(): string {
  return 'Tap: back   Double-tap: back'
}

/**
 * Markdown -> plain text. NotebookLM answers use `**bold**`, bullets and
 * headings; the firmware shows the markers literally, which wastes columns.
 * Inline `[1]` citations are kept: they are the link to the sources page.
 */
export function plainText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)([^*_]+)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '· ')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Trim an answer to what the glasses can show without turning into a wall of
 * text. Cuts at a sentence or line boundary so a citation marker is not split.
 */
export function digestAnswer(answer: string, max = 900): string {
  const text = plainText(answer)
  if (text.length <= max) return text

  const window = text.slice(0, max)
  const boundaries = ['\n\n', '\n', '. ', '다. ', '요. ', '! ', '? ', '。']
  let cut = -1
  for (const token of boundaries) {
    const index = window.lastIndexOf(token)
    if (index > cut) cut = index + (token === '\n\n' || token === '\n' ? 0 : token.length)
  }
  if (cut < Math.floor(max * 0.4)) cut = max
  return `${text.slice(0, cut).trimEnd()}…`
}

export function shortId(id: string): string {
  return id ? id.slice(0, 8) : '출처'
}

function clip(text: string): string {
  return text.length <= MAX_BODY ? text : `${text.slice(0, MAX_BODY - 1)}…`
}
