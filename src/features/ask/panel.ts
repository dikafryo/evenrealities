/**
 * Phone-side companion UI, rendered in the same WebView as the plugin.
 *
 * First run is a pairing screen: the relay issues a one-time code, the user
 * runs the connector on their own PC, and this panel switches to the ask UI.
 * No NotebookLM credential is ever entered here.
 */

import './panel.css'
import type { AskController } from './controller'
import { state, subscribe, update } from './state'

const MAX_QUESTION = 1500
const PLACEHOLDER = '예: 이 자료에서 3분기 매출이 줄어든 이유를 정리해 줘.'
const ANSWER_PLACEHOLDER = '질문을 보내면 NotebookLM의 근거 있는 답변이 여기에 표시됩니다.'
const CONNECTOR_FALLBACK = 'npm run connector'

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
    el('p', undefined, '내 PC의 커넥터를 통해 NotebookLM 자료에서 답을 찾아 안경에 정리합니다'),
  )
  const badge = el('span', 'nb-badge', 'LINK')
  head.append(titles, badge)

  const notices = el('div', 'nb-notices')

  // ---------------------------------------------------------------- pairing

  const connect = el('section', 'nb-connect')
  const connectHead = el('div', 'nb-connect-head')
  connectHead.append(el('h2', undefined, 'NotebookLM 연결'), el('span', 'nb-connect-state', '대기 중'))
  const connectHelp = el(
    'p',
    'nb-connect-help',
    'PC에서 아래 명령을 실행하면 이 앱과 연결됩니다. Google 로그인은 앱이 아니라 그 PC에서 합니다.',
  )
  const codeBox = el('div', 'nb-code', '····-····')
  const commandBox = el('div', 'nb-command')
  const commandText = el('code', undefined, CONNECTOR_FALLBACK)
  const commandCopy = el('button', 'nb-command-copy', '복사')
  commandCopy.type = 'button'
  commandBox.append(commandText, commandCopy)
  const localDetails = el('details', 'nb-local')
  localDetails.append(el('summary', undefined, '이 서버에서 직접 실행하기'))
  const localCommand = el('code', 'nb-local-command', CONNECTOR_FALLBACK)
  localDetails.append(localCommand)
  const connectNote = el(
    'p',
    'nb-connect-note',
    '연결 코드는 10분간 유효합니다. 커넥터가 켜져 있는 동안에만 질문할 수 있습니다.',
  )
  const why = el('details', 'nb-why')
  why.append(
    el('summary', undefined, '왜 앱 안에서 Google 로그인을 못 하나요?'),
    el(
      'p',
      undefined,
      'NotebookLM은 공개 API가 없고 Google 웹 세션 쿠키가 필요합니다. Even 플러그인은 폰의 WebView에서 도는 웹앱이라 Google 로그인 창의 쿠키를 읽을 수 없습니다. 그래서 로그인은 각자 PC의 커넥터에서 하고, 앱은 릴레이를 통해 그 커넥터에 질문만 전달합니다.',
    ),
  )
  const connectActions = el('div', 'nb-connect-actions')
  const newCodeButton = el('button', 'nb-primary', '새 코드 받기')
  newCodeButton.type = 'button'
  const retryButton = el('button', 'nb-ghost', '다시 확인')
  retryButton.type = 'button'
  const unlinkButton = el('button', 'nb-ghost', '연결 해제')
  unlinkButton.type = 'button'
  connectActions.append(newCodeButton, retryButton, unlinkButton)
  connect.append(connectHead, connectHelp, codeBox, commandBox, localDetails, connectNote, why, connectActions)

  // ---------------------------------------------------------------- work area

  const work = el('div', 'nb-work')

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

  work.append(notebookRow, field, actions, card, error, recentSection)

  const foot = el('p', 'nb-foot', '안경: 본문 스크롤 · 탭=출처 · 길게 누르기=다시 질문 · 더블탭=종료')
  const disconnectLink = el('button', 'nb-disconnect', '연결 해제')
  disconnectLink.type = 'button'
  foot.append(' ', disconnectLink)

  root.append(head, notices, connect, work, foot)
  host.append(root)

  // ---------------------------------------------------------------- events

  textarea.addEventListener('input', () => {
    update({ question: textarea.value })
  })

  notebookSelect.addEventListener('change', () => {
    void controller.setNotebook(notebookSelect.value)
  })

  refreshButton.addEventListener('click', () => {
    void controller.refresh()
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

  newCodeButton.addEventListener('click', () => {
    void controller.newPairCode()
  })

  retryButton.addEventListener('click', () => {
    void controller.refresh()
  })

  unlinkButton.addEventListener('click', () => {
    void controller.unlink()
  })

  disconnectLink.addEventListener('click', () => {
    if (window.confirm('NotebookLM 연결을 해제할까요? PC의 커넥터도 중지됩니다.')) void controller.unlink()
  })

  commandCopy.addEventListener('click', () => {
    void copyText(state.pairCommand || state.pairLocalCommand || localCommand.textContent || CONNECTOR_FALLBACK, commandCopy)
  })

  textarea.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void controller.ask()
    }
  })

  async function copyAnswer(): Promise<void> {
    if (!state.answer) return
    await copyText(state.answer, copyButton)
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
        text: '릴레이에 연결할 수 없습니다. 서버 주소와 네트워크를 확인하세요.',
      }
    }
    if (state.authMissing) {
      return {
        tone: 'warn',
        text: '커넥터 PC에 NotebookLM 세션이 없습니다. 그 PC에서 `npm run login`을 실행한 뒤 다시 확인하세요.',
      }
    }
    if (state.cliMissing) {
      return {
        tone: 'warn',
        text: '커넥터 PC에 notebooklm CLI가 없습니다. notebooklm-py를 설치한 뒤 connector를 다시 실행하세요.',
      }
    }
    if (state.setupError) return { tone: 'error', text: state.setupError }
    if (state.mockMode) {
      return { tone: 'warn', text: 'MOCK 응답입니다. 실제 NotebookLM을 쓰려면 릴레이와 커넥터를 실행하세요.' }
    }
    if (state.link === 'online' && state.notebooks.length === 0 && state.booted && state.status !== 'loading') {
      return { tone: 'warn', text: '이 계정에 노트북이 없습니다. NotebookLM에서 자료를 넣은 노트북을 먼저 만드세요.' }
    }
    return null
  }

  function sync(): void {
    root.dataset.status = state.status
    root.dataset.link = state.link
    root.dataset.mock = String(Boolean(state.mockMode))

    const loading = state.status === 'loading'
    const online = state.link === 'online'
    const waiting = state.link === 'waiting'
    const offline = state.link === 'offline'

    badge.textContent = state.proxyDown
      ? 'OFFLINE'
      : state.link === 'waiting'
        ? 'CODE'
        : state.link === 'unlinked'
          ? 'LINK'
          : offline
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
      state.proxyDown || offline || state.authMissing || state.cliMissing || state.setupError
        ? 'bad'
        : state.mockMode || state.link !== 'online'
          ? 'warn'
          : 'ok'

    const note = notice()
    notices.textContent = ''
    notices.hidden = !note
    if (note) notices.append(el('p', `nb-notice nb-notice-${note.tone}`, note.text))

    // Pairing card
    connect.hidden = online
    if (!online) {
      connectHead.querySelector('.nb-connect-state')!.textContent = waiting
        ? '연결 대기 중'
        : offline
          ? '커넥터 오프라인'
          : '연결 준비 중'

      codeBox.hidden = !waiting
      if (waiting) codeBox.textContent = state.pairCode ?? '····-····'

      connectHelp.textContent = waiting
        ? 'PC에서 아래 명령을 실행하면 이 앱과 연결됩니다. Google 로그인은 앱이 아니라 그 PC에서 합니다.'
        : offline
          ? '연결은 되어 있지만 커넥터가 꺼져 있습니다. PC에서 connector를 다시 실행하세요.'
          : '연결 코드를 받는 중입니다. 잠시만 기다려 주세요.'

      const command = state.pairCommand || state.pairLocalCommand || ''
      commandBox.hidden = !waiting || !command
      commandText.textContent = command || CONNECTOR_FALLBACK
      localDetails.hidden = !waiting || !state.pairLocalCommand || state.pairLocalCommand === command
      localCommand.textContent = state.pairLocalCommand ?? CONNECTOR_FALLBACK

      connectNote.hidden = !waiting && !offline
      connectNote.textContent = waiting
        ? '연결 코드는 10분간 유효합니다. 커넥터가 켜져 있는 동안에만 질문할 수 있습니다.'
        : '커넥터를 다시 켠 뒤 "다시 확인"을 누르세요. 코드가 만료됐다면 "새 코드 받기"를 누르세요.'

      newCodeButton.hidden = false
      newCodeButton.textContent = waiting ? '코드 다시 받기' : '새 코드 받기'
      retryButton.hidden = !offline
      unlinkButton.hidden = !offline

      if (state.pairError) {
        connectNote.hidden = false
        connectNote.textContent = state.pairError
        connectNote.dataset.tone = 'bad'
      } else {
        delete connectNote.dataset.tone
      }
    }

    // Ask UI
    work.hidden = !online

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
      Boolean(state.authMissing || state.cliMissing)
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
    disconnectLink.hidden = !online || Boolean(state.mockMode)
  }

  const unsubscribe = subscribe(sync)
  sync()

  return unsubscribe
}

async function copyText(text: string, button: HTMLButtonElement): Promise<void> {
  const label = button.textContent
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const helper = document.createElement('textarea')
    helper.value = text
    document.body.append(helper)
    helper.select()
    document.execCommand('copy')
    helper.remove()
  }
  button.textContent = '복사됨'
  window.setTimeout(() => {
    button.textContent = label ?? '복사'
  }, 1200)
}
