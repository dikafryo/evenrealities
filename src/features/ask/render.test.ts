import { describe, expect, it } from 'vitest'
import type { AskState } from './state'
import {
  answerText,
  citationDetailText,
  citationItems,
  digestAnswer,
  footerText,
  headerText,
  plainText,
  sourcesHeaderText,
} from './render'

function base(overrides: Partial<AskState> = {}): AskState {
  return {
    notebooks: [{ id: 'nb-1', title: '연구 노트' }],
    notebookId: 'nb-1',
    question: '',
    answer: '',
    digest: '',
    citations: [],
    status: 'idle',
    link: 'online',
    recent: [],
    ...overrides,
  }
}

describe('plainText', () => {
  it('strips markdown but keeps citation markers', () => {
    const input = '## 요약\n\n**핵심**은 `자료` 확인입니다 [1].\n\n- 첫째\n- 둘째\n\n[링크](https://example.com)'
    expect(plainText(input)).toBe('요약\n\n핵심은 자료 확인입니다 [1].\n\n· 첫째\n· 둘째\n\n링크')
  })
})

describe('digestAnswer', () => {
  it('leaves short answers untouched', () => {
    expect(digestAnswer('짧은 답변입니다 [1].')).toBe('짧은 답변입니다 [1].')
  })

  it('cuts long answers at a sentence boundary and marks the cut', () => {
    const long = `${'가나다라마바사. '.repeat(200)}`
    const result = digestAnswer(long, 120)
    expect(result.length).toBeLessThanOrEqual(121)
    expect(result.endsWith('…')).toBe(true)
    expect(result).not.toContain('...')
  })
})

describe('glasses copy', () => {
  it('shows the notebook title and status in the header', () => {
    const text = headerText(base({ status: 'done' }))
    expect(text).toContain('연구 노트')
    expect(text.trimEnd().endsWith('READY')).toBe(true)
  })

  it('surfaces auth problems instead of a status', () => {
    expect(headerText(base({ authMissing: true }))).toContain('NO AUTH')
    expect(headerText(base({ proxyDown: true }))).toContain('OFFLINE')
  })

  it('renders an error answer with a retry hint', () => {
    const text = answerText(base({ status: 'error', error: '세션이 없습니다.' }))
    expect(text).toContain('세션이 없습니다.')
    expect(text).toContain('길게')
  })

  it('lists citations under the answer', () => {
    const text = answerText(
      base({
        status: 'done',
        digest: '요약 [1][2]',
        citations: [
          { number: 1, sourceId: 'aaaaaaaa', title: '자료 A', text: '본문' },
          { number: 2, sourceId: 'bbbbbbbb', title: '자료 B', text: '본문' },
        ],
      }),
    )
    expect(text).toContain('요약 [1][2]')
    expect(text).toContain('[1] 자료 A')
    expect(text).toContain('[2] 자료 B')
  })

  it('uses the citation index for the sources page', () => {
    const state = base({
      citations: [
        { number: 1, sourceId: 'aaaaaaaa', title: '자료 A', text: '인용된 본문' },
        { number: 2, sourceId: '', title: '', text: '' },
      ],
    })
    expect(citationItems(state)[0]).toBe('[1] 자료 A')
    expect(citationItems(state)[1]).toContain('[2]')
    expect(sourcesHeaderText(state)).toContain('SOURCES 2')
    expect(citationDetailText(state, 0)).toContain('인용된 본문')
    expect(citationDetailText(state, 9)).toBe('출처 정보가 없습니다.')
  })

  it('changes the footer call to action with state', () => {
    expect(footerText(base({ status: 'loading' }))).toContain('Double-tap')
    expect(footerText(base({ status: 'error' }))).toContain('Tap: retry')
    expect(
      footerText(
        base({
          status: 'done',
          citations: [{ number: 1, sourceId: 'a', title: 'A', text: '' }],
        }),
      ),
    ).toContain('Tap: sources (1)')
  })

  it('shows the pairing code while waiting for the connector', () => {
    const text = answerText(base({ link: 'waiting', pairCode: 'ABCD-EFGH' }))
    expect(text).toContain('ABCD-EFGH')
    expect(footerText(base({ link: 'waiting' }))).toContain('폰에서')
    expect(headerText(base({ link: 'waiting' })).trimEnd().endsWith('LINK')).toBe(true)
  })

  it('explains an offline connector instead of showing an empty answer', () => {
    const text = answerText(base({ link: 'offline' }))
    expect(text).toContain('커넥터가 꺼져 있습니다')
    expect(footerText(base({ link: 'offline' }))).toContain('폰에서')
  })
})
