/**
 * Phone-side companion UI, rendered in the same WebView as the plugin.
 *
 * On the phone this fills the screen; in the mock preview it sits beside the
 * simulated glasses. It is a controller, not a second display: everything it
 * produces is also pushed to the glasses.
 */

import './panel.css'
import type { AskController } from './controller'
import { state, subscribe, update } from './state'

const MAX_QUESTION = 1500
const PLACEHOLDER = '예: 이 자료에서 3분기 매출이 줄어든 이유를 정리해 줘.'
const ANSWER_PLACEHOLDER = '질문을 보내면 NotebookLM의 근거 있는 답변이 여기에 표시됩니다.'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

export function mountCompanionPanel(host: HTMLElement, controller: AskController): () => void {
  host.textContent = ''

  const root = el('div', 'nb')

  const head = el('header', 'nb-head')
  const titles = el('div', 'nb-titles')
  titles.append(
    el('h1', undefined, 'Even NotebookLM'),
    el('p', undefined, '질문하면 내 노트북 자료에서 근거를 찾아 안경에 정리합니다'),
  )
  const badge = el('span', 'nb-badge', 'LIVE')
  head.append(titles, badge)

  const notices = el('div', 'nb-notices')

  const notebookRow = el('div', 'nb-notebook')
  const notebookLabel = el('label', 'nb-select')
  notebookLabel.append(el('span', undefined, '노트북'))
  const notebookSelect = el('select', 'nb-notebook-select')
  notebookLabel.append(notebookSelect)
  const refreshButton = el('button', 'nb-icon', '↻')
  refreshButton.type = 'button'
  refreshButton.title = '노트북 목록 새로고침'
  refreshButton.setAttribute('aria-label', '노트북 목록 새로고침')
  notebookRow.append(notebookLabel, refreshButton)

  const field = el('label', 'nb-field')
  field.append(el('span', 'nb-label', '질문'))
  const textarea = el('textarea', 'nb-input')
  textarea.rows = 4
  textarea.maxLength = MAX_QUESTION
  textarea.placeholder = PLACEHOLDER
  const counter = el('span', 'nb-count', `0 / ${MAX_QUESTION}`)
  field.append(textarea, counter)

  const actions = el('div', 'nb-actions')
  const primary = el('button', 'nb-primary', '질문하기')
  primary.type = 'button'
  const clearButton = el('button', 'nb-ghost', '지우기')
  clearButton.type = 'button'
  actions.append(primary, clearButton)

  const card = el('section', 'nb-card')
  const cardHead = el('div', 'nb-card-head')
  const meta = el('span', 'nb-meta')
  const copyButton = el('button', 'nb-copy', '복사')
  copyButton.type = 'button'
  cardHead.append(el('span', undefined, '답변'), meta, copyButton)
  const output = el('div', 'nb-output')
  output.setAttribute('aria-live', 'polite')
  const outputEmpty = el('p', 'nb-empty', ANSWER_PLACEHOLDER)
  const outputText = el('p', 'nb-answer')
  const sources = el('div', 'nb-sources')
  output.append(outputEmpty, outputText, sources)
  card.append(cardHead, output)

  const error = el('p', 'nb-error')
  error.setAttribute('role', 'alert')
  error.hidden = true

  const recentSection = el('section', 'nb-recent')
  recentSection.append(el('h2', undefined, '최근 질문'))
  const recentList = el('div', 'nb-recent-list')
  recentSection.append(recentList)

  const foot = el(
    'p',
    'nb-foot',
    '안경: 본문 스크롤 · 탭=출처 · 길게 누르기=다시 질문 · 더블탭=종료',
  )

  root.append(head, notices, notebookRow, field, actions, card, error, recentSection, foot)
  host.append(root)

  textarea.addEventListener('input', () => {
    update({ question: textarea.value })
  })

  notebookSelect.addEventListener('change', () => {
    void controller.setNotebook(notebookSelect.value)
  })

  refreshButton.addEventListener('click', () => {
    void controller.refresh().then(() => controller.push())
  })

  primary.addEventListener('click', () => {
    void controller.ask()
  })

  clearButton.addEventListener('click', () => {
    update({ question: '', answer: '', digest: '', citations: [], status: 'idle', error: undefined })
    textarea.value = ''
    textarea.focus()
    void controller.push()
  })

  copyButton.addEventListener('click', () => {
    void copyAnswer()
  })

  textarea.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void controller.ask()
    }
  })

  async function copyAnswer(): Promise<void> {
    const text = state.answer
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const helper = el('textarea')
      helper.value = text
      document.body.append(helper)
      helper.select()
      document.execCommand('copy')
      helper.remove()
    }
    copyButton.textContent = '복사됨'
    window.setTimeout(() => {
      copyButton.textContent = '복사'
    }, 1200)
  }

  function renderCitations(): void {
    sources.textContent = ''
    if (state.citations.length === 0) {
      sources.hidden = true
      return
    }
    sources.hidden = false
    const title = el('h3', undefined, `출처 ${state.citations.length}`)
    const list = el('ol', 'nb-citation-list')
    for (const item of state.citations) {
      const row = el('li', 'nb-citation')
      const headRow = el('div', 'nb-citation-head')
      headRow.append(
        el('span', 'nb-citation-no', `[${item.number}]`),
        el('span', 'nb-citation-title', item.title || item.sourceId.slice(0, 8) || '출처'),
      )
      row.append(headRow)
      if (item.text) {
        const details = el('details')
        details.append(el('summary', undefined, '발췌 보기'), el('p', undefined, item.text))
        row.append(details)
      }
      list.append(row)
    }
    sources.append(title, list)
  }

  function renderRecent(): void {
    recentList.textContent = ''
    if (state.recent.length === 0) {
      recentSection.hidden = true
      return
    }
    recentSection.hidden = false
    for (const item of state.recent.slice(0, 6)) {
      const button = el('button', 'nb-recent-item', item.question)
      button.type = 'button'
      button.addEventListener('click', () => {
        update({ question: item.question })
        textarea.value = item.question
        void controller.ask(item.question)
      })
      recentList.append(button)
    }
  }

  function notice(): { tone: 'warn' | 'error'; text: string } | null {
    if (state.proxyDown) {
      return {
        tone: 'error',
        text: 'NotebookLM 프록시에 연결할 수 없습니다. 서버에서 `npm run proxy`를 실행한 뒤 새로고침하세요.',
      }
    }
    if (state.authMissing) {
      return {
        tone: 'warn',
        text: 'NotebookLM 세션이 없습니다. 서버에서 `npm run login`을 실행하거나 storage_state.json을 ~/.notebooklm/profiles/default/에 복사하세요.',
      }
    }
    if (state.cliMissing) {
      return {
        tone: 'error',
        text: '서버에 notebooklm CLI가 없습니다. `uv venv .venv && uv pip install --python .venv/bin/python notebooklm-py`를 실행하세요.',
      }
    }
    if (state.setupError) {
      return { tone: 'error', text: state.setupError }
    }
    if (state.mockMode) {
      return { tone: 'warn', text: 'MOCK 응답입니다. 실제 NotebookLM을 쓰려면 프록시를 `npm run proxy`로 실행하세요.' }
    }
    if (state.notebooks.length === 0 && state.booted && state.status !== 'loading') {
      return { tone: 'warn', text: '이 계정에 노트북이 없습니다. NotebookLM에서 자료를 넣은 노트북을 먼저 만드세요.' }
    }
    return null
  }

  function sync(): void {
    root.dataset.status = state.status
    root.dataset.mock = String(Boolean(state.mockMode))

    const loading = state.status === 'loading'
    badge.textContent = state.proxyDown
      ? 'OFFLINE'
      : state.authMissing
        ? 'NO AUTH'
        : state.cliMissing
          ? 'NO CLI'
          : state.setupError
            ? 'ERROR'
            : state.mockMode
              ? 'MOCK'
              : loading
                ? 'ASKING'
                : 'LIVE'
    badge.dataset.tone =
      state.proxyDown || state.authMissing || state.cliMissing || state.setupError
        ? 'bad'
        : state.mockMode
          ? 'warn'
          : 'ok'

    const note = notice()
    notices.textContent = ''
    notices.hidden = !note
    if (note) {
      const box = el('p', `nb-notice nb-notice-${note.tone}`, note.text)
      notices.append(box)
    }

    const ids = state.notebooks.map((item) => `${item.id}:${item.title}`).join('\n')
    if (notebookSelect.dataset.ids !== ids) {
      notebookSelect.dataset.ids = ids
      notebookSelect.textContent = ''
      if (state.notebooks.length === 0) {
        notebookSelect.append(new Option('노트북 없음', ''))
      } else {
        for (const item of state.notebooks) {
          const label = item.sourceCount !== undefined ? `${item.title} (${item.sourceCount})` : item.title
          notebookSelect.append(new Option(label, item.id))
        }
      }
    }
    if (state.notebookId) notebookSelect.value = state.notebookId
    notebookSelect.disabled = loading || state.notebooks.length === 0
    refreshButton.disabled = loading

    if (document.activeElement !== textarea) textarea.value = state.question
    counter.textContent = `${state.question.length} / ${MAX_QUESTION}`

    primary.disabled =
      loading ||
      state.question.trim().length === 0 ||
      !state.notebookId ||
      Boolean(state.proxyDown || state.authMissing || state.cliMissing)
    primary.textContent = loading ? '자료를 찾는 중…' : '질문하기'
    clearButton.disabled = loading || (state.question.length === 0 && state.answer.length === 0)

    const hasAnswer = state.answer.length > 0
    outputEmpty.hidden = hasAnswer
    outputEmpty.textContent = loading ? 'NotebookLM에서 자료를 찾고 답변을 정리하는 중…' : ANSWER_PLACEHOLDER
    outputText.hidden = !hasAnswer
    outputText.textContent = state.answer

    if (loading) {
      meta.textContent = 'NotebookLM 조회 중'
      meta.title = ''
    } else if (state.status === 'done') {
      const parts: string[] = []
      if (state.citations.length > 0) parts.push(`출처 ${state.citations.length}`)
      if (state.provider) parts.push(state.provider === 'mock' ? 'MOCK' : 'NotebookLM')
      if (state.elapsedMs !== undefined) parts.push(`${(state.elapsedMs / 1000).toFixed(1)}s`)
      meta.textContent = parts.join(' · ')
      meta.title = state.provider ?? ''
    } else {
      meta.textContent = ''
      meta.title = ''
    }

    copyButton.hidden = !hasAnswer || loading
    copyButton.textContent = '복사'
    renderCitations()
    renderRecent()

    error.hidden = !state.error
    error.textContent = state.error ?? ''
  }

  const unsubscribe = subscribe(sync)
  sync()

  return unsubscribe
}
