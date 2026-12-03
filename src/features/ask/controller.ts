/**
 * Orchestrates a NotebookLM query: phone panel -> proxy -> glasses.
 *
 * Display updates are in-place text upgrades (no page rebuild), so the glasses
 * never flicker between results. A new ask always returns to the root answer
 * page, even if the user was browsing citations.
 */

import type { EvenApp } from '../../core/app'
import {
  NotebookError,
  type NotebookBackend,
} from '../../services/notebook'
import { BRIGHTNESS } from '../../ui/tokens'
import { createCitationPage } from './citation-page'
import { createAnswerPage } from './page'
import { CONTAINER, answerText, digestAnswer, footerText, headerText } from './render'
import { createSourcesPage } from './sources-page'
import { state, update, addRecent } from './state'

const MAX_QUESTION = 1500

export class AskController {
  private requestId = 0
  private lastQuestion = ''
  private readonly pushed = new Map<number, string>()

  constructor(
    private readonly app: EvenApp,
    private readonly backend: NotebookBackend,
  ) {}

  get provider(): string {
    return this.backend.id
  }

  /** Boot probe: proxy health + notebook list. */
  async init(): Promise<void> {
    await this.refresh()
    await this.push()
  }

  async refresh(): Promise<void> {
    const [health, notebooks] = await Promise.allSettled([
      this.backend.health(),
      this.backend.listNotebooks(),
    ])

    const healthValue = health.status === 'fulfilled' ? health.value : null
    update({
      mockMode: healthValue?.mock ?? false,
      authMissing: healthValue?.auth === 'missing',
    })

    if (notebooks.status === 'fulfilled') {
      const list = notebooks.value
      const keep = list.some((item) => item.id === state.notebookId) ? state.notebookId : (list[0]?.id ?? '')
      update({
        notebooks: list,
        notebookId: keep,
        proxyDown: false,
        authMissing: false,
        cliMissing: false,
        setupError: undefined,
        booted: true,
      })
      return
    }

    const error = notebooks.reason
    if (error instanceof NotebookError && error.code === 'AUTH_REQUIRED') {
      update({ authMissing: true, proxyDown: false, cliMissing: false, setupError: undefined, booted: true })
      return
    }
    if (error instanceof NotebookError && error.code === 'CLI_MISSING') {
      update({ cliMissing: true, proxyDown: false, authMissing: false, setupError: undefined, booted: true })
      return
    }
    update({
      proxyDown: error instanceof NotebookError ? error.code === 'NETWORK' : true,
      setupError: error instanceof Error ? error.message : undefined,
      booted: true,
    })
  }

  async setNotebook(id: string): Promise<void> {
    if (id === state.notebookId) return
    this.lastQuestion = ''
    update({
      notebookId: id,
      answer: '',
      digest: '',
      citations: [],
      status: 'idle',
      error: undefined,
      elapsedMs: undefined,
      provider: undefined,
    })
    await this.app.popToRoot()
    await this.push()
  }

  async ask(question: string = state.question): Promise<void> {
    if (state.status === 'loading') return

    const trimmed = question.trim().slice(0, MAX_QUESTION)
    if (!trimmed) {
      update({ status: 'error', error: '질문을 입력하세요.', answer: '', digest: '', citations: [] })
      await this.push()
      return
    }

    if (!state.notebookId) {
      update({
        status: 'error',
        error: state.proxyDown
          ? 'NotebookLM 프록시에 연결할 수 없습니다. 서버에서 npm run proxy를 실행하세요.'
          : state.authMissing
            ? 'NotebookLM 세션이 없습니다. 서버에서 npm run login을 실행하세요.'
            : state.cliMissing
              ? '서버에 notebooklm CLI가 없습니다. .venv를 설치하세요.'
              : state.setupError
                ? state.setupError
                : '질문할 노트북을 선택하세요.',
        answer: '',
        digest: '',
        citations: [],
      })
      await this.push()
      return
    }

    this.lastQuestion = trimmed
    const requestId = ++this.requestId
    update({
      question: trimmed,
      status: 'loading',
      answer: '',
      digest: '',
      citations: [],
      error: undefined,
      elapsedMs: undefined,
      provider: undefined,
    })

    await this.app.popToRoot()
    await this.push()

    const startedAt = performance.now()
    try {
      const result = await this.backend.ask(state.notebookId, trimmed)
      if (requestId !== this.requestId) return

      update({
        status: 'done',
        answer: result.answer,
        digest: digestAnswer(result.answer),
        citations: result.citations,
        provider: result.provider,
        elapsedMs: Math.round(performance.now() - startedAt),
        mockMode: result.provider === 'mock' || state.mockMode,
        authMissing: false,
        cliMissing: false,
        proxyDown: false,
        setupError: undefined,
        booted: true,
      })
      addRecent(trimmed)
    } catch (error) {
      if (requestId !== this.requestId) return
      update({ status: 'error', error: describe(error), answer: '', digest: '', citations: [] })
    }
    await this.push()
  }

  /** Tap/long-press retry on the glasses. */
  async retry(): Promise<void> {
    await this.ask(this.lastQuestion || state.question)
  }

  async showSources(): Promise<void> {
    if (state.citations.length === 0 || this.app.currentID === 'sources') return
    await this.app.navigate(
      createSourcesPage({
        open: (index: number) => void this.openCitation(index),
      }),
    )
  }

  async openCitation(index: number): Promise<void> {
    if (!state.citations[index]) return
    await this.app.navigate(createCitationPage(index))
  }

  /** Root page used by main.ts. */
  createRootPage() {
    return createAnswerPage({
      showSources: () => void this.showSources(),
      retry: () => void this.retry(),
    })
  }

  /** Pushes current state to the glasses, skipping unchanged containers. */
  async push(): Promise<void> {
    // Only the root page owns the answer containers. A pushed sources/citation
    // page reuses header/footer IDs, so writing to them here would corrupt it.
    if (this.app.currentID !== 'answer') return
    await this.pushText(CONTAINER.header, headerText(state), BRIGHTNESS.normal)
    await this.pushText(CONTAINER.body, answerText(state), BRIGHTNESS.bright)
    await this.pushText(CONTAINER.footer, footerText(state), BRIGHTNESS.dim)
  }

  private async pushText(id: number, content: string, textColor: number): Promise<void> {
    if (this.pushed.get(id) === content) return
    this.pushed.set(id, content)
    await this.app.updateText(id, content, textColor)
  }
}

function describe(error: unknown): string {
  if (error instanceof NotebookError) return error.message
  if (error instanceof Error) return error.message
  return '알 수 없는 오류가 발생했습니다.'
}
