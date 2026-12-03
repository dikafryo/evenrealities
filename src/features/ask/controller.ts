/**
 * Orchestrates a NotebookLM query through the relay: phone panel -> relay ->
 * user's connector -> glasses.
 *
 * The app starts unconfigured. On first run it asks the relay for a pairing
 * code, shows the connector command, and waits. The relay token is the only
 * credential stored, and it maps to the user's own connector.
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
  private pairTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private readonly app: EvenApp,
    private readonly backend: NotebookBackend,
  ) {}

  get provider(): string {
    return this.backend.id
  }

  async init(): Promise<void> {
    await this.refresh()
  }

  async refresh(): Promise<void> {
    const health = await this.backend.health()
    if (this.disposed) return
    update({ mockMode: health.mock, proxyDown: !health.relay && !health.mock })

    if (health.mock) {
      update({ link: 'online', booted: true, proxyDown: false, setupError: undefined })
      await this.loadNotebooks()
      await this.push()
      return
    }

    if (!health.relay) {
      update({
        link: 'offline',
        proxyDown: true,
        booted: true,
        setupError: '릴레이에 연결할 수 없습니다. 서버 주소와 네트워크를 확인하세요.',
      })
      await this.push()
      return
    }

    if (!this.backend.hasToken()) {
      if (state.link === 'waiting' && state.pairId) {
        await this.pollPair()
        return
      }
      await this.startPairing()
      return
    }

    await this.loadNotebooks()
    await this.push()
  }

  /**
   * Requests a new pairing code and starts polling. The connector attaches with
   * that code and the relay hands the app a bearer token once.
   */
  async startPairing(): Promise<void> {
    this.clearPairTimer()
    update({
      link: 'unlinked',
      pairId: undefined,
      pairCode: undefined,
      pairCommand: undefined,
      pairLocalCommand: undefined,
      pairExpiresAt: undefined,
      pairError: undefined,
      notebooks: [],
      answer: '',
      digest: '',
      citations: [],
      status: 'idle',
      error: undefined,
      authMissing: false,
      cliMissing: false,
      setupError: undefined,
    })
    await this.push()

    try {
      const info = await this.backend.pair()
      if (this.disposed) return
      update({
        link: 'waiting',
        pairId: info.pairId,
        pairCode: info.code,
        pairCommand: info.command,
        pairLocalCommand: info.localCommand,
        pairExpiresAt: info.expiresAt,
        booted: true,
      })
      this.schedulePairPoll(0)
    } catch (error) {
      if (this.disposed) return
      update({
        link: 'unlinked',
        booted: true,
        pairError: error instanceof Error ? error.message : '연결 코드를 받지 못했습니다.',
        proxyDown: error instanceof NotebookError && error.code === 'NETWORK',
      })
    }
    await this.push()
  }

  private schedulePairPoll(delay: number): void {
    this.clearPairTimer()
    this.pairTimer = setTimeout(() => {
      this.pairTimer = null
      void this.pollPair()
    }, delay)
  }

  private clearPairTimer(): void {
    if (this.pairTimer !== null) {
      clearTimeout(this.pairTimer)
      this.pairTimer = null
    }
  }

  private async pollPair(): Promise<void> {
    const pairId = state.pairId
    if (!pairId || this.disposed) return

    if (state.pairExpiresAt && Date.now() > state.pairExpiresAt) {
      update({ link: 'unlinked', pairError: '코드가 만료되었습니다. 새 코드를 받으세요.' })
      await this.push()
      return
    }

    try {
      const status = await this.backend.pairStatus(pairId)
      if (this.disposed) return

      if (status.status === 'connected') {
        this.backend.link(status.token)
        update({
          link: 'online',
          pairId: undefined,
          pairCode: undefined,
          pairCommand: undefined,
          pairLocalCommand: undefined,
          pairExpiresAt: undefined,
          pairError: undefined,
          proxyDown: false,
          authMissing: false,
          cliMissing: false,
          setupError: undefined,
          booted: true,
        })
        // The connector may still be opening its long-poll; retry briefly.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await this.loadNotebooks()
          if (state.link !== 'offline' || state.proxyDown) break
          await sleep(700)
        }
        await this.push()
        return
      }

      if (status.status === 'expired') {
        update({ link: 'unlinked', pairError: '코드가 만료되었습니다. 새 코드를 받으세요.' })
        await this.push()
        return
      }

      this.schedulePairPoll(2000)
    } catch {
      this.schedulePairPoll(3000)
    }
  }

  private async loadNotebooks(): Promise<void> {
    try {
      const list = await this.backend.listNotebooks()
      if (this.disposed) return
      const keep = list.some((item) => item.id === state.notebookId) ? state.notebookId : (list[0]?.id ?? '')
      update({
        notebooks: list,
        notebookId: keep,
        link: 'online',
        proxyDown: false,
        authMissing: false,
        cliMissing: false,
        setupError: undefined,
        pairError: undefined,
        booted: true,
      })
    } catch (error) {
      if (this.disposed) return
      if (error instanceof NotebookError) {
        switch (error.code) {
          case 'LINK_REQUIRED':
            this.backend.clearToken()
            await this.startPairing()
            return
          case 'CONNECTOR_OFFLINE':
            update({ link: 'offline', notebooks: [], proxyDown: false, booted: true })
            return
          case 'AUTH_REQUIRED':
            update({ link: 'online', notebooks: [], authMissing: true, booted: true })
            return
          case 'CLI_MISSING':
            update({ link: 'online', notebooks: [], cliMissing: true, booted: true })
            return
          case 'NETWORK':
            update({ link: 'offline', proxyDown: true, booted: true })
            return
          default:
            update({ link: 'online', notebooks: [], setupError: error.message, booted: true })
            return
        }
      }
      update({ setupError: '노트북 목록을 불러오지 못했습니다.', booted: true })
    }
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

  async newPairCode(): Promise<void> {
    await this.startPairing()
  }

  async unlink(): Promise<void> {
    await this.backend.unlink().catch(() => {})
    this.backend.clearToken()
    update({
      notebooks: [],
      answer: '',
      digest: '',
      citations: [],
      status: 'idle',
      error: undefined,
      authMissing: false,
      cliMissing: false,
      setupError: undefined,
    })
    await this.startPairing()
  }

  async ask(question: string = state.question): Promise<void> {
    if (state.status === 'loading') return

    const trimmed = question.trim().slice(0, MAX_QUESTION)
    if (!trimmed) {
      update({ status: 'error', error: '질문을 입력하세요.', answer: '', digest: '', citations: [] })
      await this.push()
      return
    }

    if (state.link !== 'online' || state.authMissing || state.cliMissing || !state.notebookId) {
      update({
        status: 'error',
        error: state.authMissing
          ? '커넥터 PC의 NotebookLM 세션이 없습니다. `npm run login`을 실행하세요.'
          : state.cliMissing
            ? '커넥터 PC에 notebooklm CLI가 없습니다.'
            : state.link === 'offline'
              ? '커넥터가 꺼져 있습니다. PC에서 connector를 실행하세요.'
              : '먼저 NotebookLM 연결을 완료하세요.',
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
      if (error instanceof NotebookError && error.code === 'AUTH_REQUIRED') {
        update({
          status: 'error',
          error: error.message,
          answer: '',
          digest: '',
          citations: [],
          authMissing: true,
          link: 'online',
        })
      } else {
        update({ status: 'error', error: describe(error), answer: '', digest: '', citations: [] })
      }
    }
    await this.push()
  }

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

  createRootPage() {
    return createAnswerPage({
      showSources: () => void this.showSources(),
      retry: () => void this.retry(),
    })
  }

  async push(): Promise<void> {
    if (this.app.currentID !== 'answer') return
    await this.pushText(CONTAINER.header, headerText(state), BRIGHTNESS.normal)
    await this.pushText(CONTAINER.body, answerText(state), BRIGHTNESS.bright)
    await this.pushText(CONTAINER.footer, footerText(state), BRIGHTNESS.dim)
  }

  dispose(): void {
    this.disposed = true
    this.clearPairTimer()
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
