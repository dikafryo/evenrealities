/**
 * NotebookLM relay backend.
 *
 * The app never talks to Google and never holds a NotebookLM session. It talks
 * to a relay that forwards jobs to a connector running on the user's own
 * machine. Pairing is a one-time code; the resulting bearer token is the only
 * credential the app stores (localStorage).
 */

export type NotebookSummary = {
  id: string
  title: string
  sourceCount?: number
  role?: string
}

export type Citation = {
  number: number
  sourceId: string
  title: string
  text: string
  score?: number
}

export type AskResponse = {
  answer: string
  citations: Citation[]
  provider: string
  elapsedMs: number
  conversationId?: string
  turnNumber?: number
}

export type NotebookHealth = {
  mock: boolean
  relay: boolean
  connectors: number
}

export type PairInfo = {
  pairId: string
  code: string
  expiresAt: number
  command: string
  localCommand: string
}

export type PairStatus =
  | { status: 'waiting'; expiresAt?: number }
  | { status: 'connected'; token: string }
  | { status: 'expired' }

export interface NotebookBackend {
  readonly id: string
  hasToken(): boolean
  link(token: string): void
  clearToken(): void
  health(): Promise<NotebookHealth>
  pair(): Promise<PairInfo>
  pairStatus(pairId: string): Promise<PairStatus>
  unlink(): Promise<void>
  listNotebooks(): Promise<NotebookSummary[]>
  ask(notebookId: string, question: string): Promise<AskResponse>
}

export type NotebookErrorCode =
  | 'LINK_REQUIRED'
  | 'CONNECTOR_OFFLINE'
  | 'AUTH_REQUIRED'
  | 'RATE_LIMITED'
  | 'NO_NOTEBOOK'
  | 'TIMEOUT'
  | 'CLI_MISSING'
  | 'UPSTREAM'
  | 'NETWORK'

export class NotebookError extends Error {
  constructor(
    message: string,
    readonly code: NotebookErrorCode = 'UPSTREAM',
  ) {
    super(message)
    this.name = 'NotebookError'
  }
}

type ErrorBody = {
  error?: string
  code?: string
}

type AskBody = {
  answer?: string
  citations?: Array<{
    sourceId?: string
    source_id?: string
    title?: string
    citationNumber?: number
    citation_number?: number
    citedText?: string
    cited_text?: string
    score?: number
  }>
  provider?: string
  elapsedMs?: number
  conversationId?: string
  turnNumber?: number
  status?: string
  jobId?: string
} & ErrorBody

const TOKEN_KEY = 'even-notebooklm:link:v1'

function readToken(): string {
  try {
    return typeof localStorage === 'undefined' ? '' : (localStorage.getItem(TOKEN_KEY) ?? '')
  } catch {
    return ''
  }
}

function writeToken(token: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Private browsing can disable storage; the token still works in-session.
  }
}

function relayErrorMessage(code: string, status: number, body: ErrorBody): NotebookError {
  switch (code) {
    case 'LINK_REQUIRED':
      return new NotebookError('연결이 필요합니다. 폰에 표시된 코드로 커넥터를 연결하세요.', 'LINK_REQUIRED')
    case 'CONNECTOR_OFFLINE':
      return new NotebookError('커넥터가 꺼져 있습니다. PC에서 connector를 실행하세요.', 'CONNECTOR_OFFLINE')
    case 'AUTH_REQUIRED':
      return new NotebookError(
        body.error ?? '커넥터 PC의 NotebookLM 세션이 없습니다. `npm run login`을 실행하세요.',
        'AUTH_REQUIRED',
      )
    case 'CLI_MISSING':
      return new NotebookError(
        body.error ?? '커넥터 PC에 notebooklm CLI가 없습니다. notebooklm-py를 설치하세요.',
        'CLI_MISSING',
      )
    case 'RATE_LIMITED':
      return new NotebookError('요청이 너무 많습니다. 잠시 후 다시 시도하세요.', 'RATE_LIMITED')
    case 'TIMEOUT':
      return new NotebookError('커넥터 응답이 늦어 시간이 초과되었습니다. 다시 시도하세요.', 'TIMEOUT')
    case 'NO_NOTEBOOK':
      return new NotebookError(body.error ?? '질문할 노트북을 먼저 선택하세요.', 'NO_NOTEBOOK')
    default:
      return new NotebookError(body.error ?? `NotebookLM 릴레이 오류 (${status})`, 'UPSTREAM')
  }
}

export class HttpNotebookBackend implements NotebookBackend {
  readonly id = 'notebooklm-relay'
  private token: string

  constructor(
    private readonly baseUrl: string,
    private readonly pollIntervalMs = 800,
  ) {
    this.token = readToken()
  }

  hasToken(): boolean {
    return this.token.length > 0
  }

  link(token: string): void {
    this.token = token
    writeToken(token)
  }

  clearToken(): void {
    this.token = ''
    writeToken('')
  }

  async health(): Promise<NotebookHealth> {
    try {
      const response = await fetch(this.url('/health'), { signal: AbortSignal.timeout(5000) })
      if (!response.ok) return { mock: false, relay: false, connectors: 0 }
      const data = (await response.json()) as Partial<NotebookHealth>
      return {
        mock: Boolean(data.mock),
        relay: Boolean(data.relay),
        connectors: Number(data.connectors ?? 0),
      }
    } catch {
      return { mock: false, relay: false, connectors: 0 }
    }
  }

  async pair(): Promise<PairInfo> {
    let response: Response
    try {
      response = await fetch(this.url('/pair'), { method: 'POST', signal: AbortSignal.timeout(10000) })
    } catch {
      throw new NotebookError('릴레이에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.', 'NETWORK')
    }
    const body = (await response.json().catch(() => ({}))) as Partial<PairInfo> & ErrorBody
    if (!response.ok || !body.pairId || !body.code) {
      throw relayErrorMessage(body.code ?? '', response.status, body)
    }
    return {
      pairId: String(body.pairId),
      code: String(body.code),
      expiresAt: Number(body.expiresAt ?? Date.now() + 600000),
      command: String(body.command ?? ''),
      localCommand: String(body.localCommand ?? ''),
    }
  }

  async pairStatus(pairId: string): Promise<PairStatus> {
    let response: Response
    try {
      response = await fetch(this.url(`/pair/${encodeURIComponent(pairId)}`), {
        signal: AbortSignal.timeout(10000),
      })
    } catch {
      return { status: 'waiting' }
    }
    if (response.status === 404 || response.status === 410) return { status: 'expired' }
    const body = (await response.json().catch(() => ({}))) as Partial<PairStatus> & { token?: string; expiresAt?: number }
    if (body.status === 'connected' && body.token) return { status: 'connected', token: body.token }
    if (body.status === 'expired') return { status: 'expired' }
    return { status: 'waiting', expiresAt: body.expiresAt }
  }

  async unlink(): Promise<void> {
    if (!this.token) return
    try {
      await fetch(this.url('/unlink'), {
        method: 'POST',
        headers: this.headers(),
        signal: AbortSignal.timeout(8000),
      })
    } catch {
      // The relay may be unreachable; clearing the local token is enough here.
    }
  }

  async listNotebooks(): Promise<NotebookSummary[]> {
    if (!this.token) throw new NotebookError('연결이 필요합니다.', 'LINK_REQUIRED')

    let response: Response
    try {
      response = await fetch(this.url('/notebooks'), {
        headers: this.headers(),
        signal: AbortSignal.timeout(40000),
      })
    } catch {
      throw new NotebookError('릴레이에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.', 'NETWORK')
    }

    const body = (await response.json().catch(() => ({}))) as {
      notebooks?: Array<{ id?: string; title?: string; source_count?: number; sourceCount?: number; role?: string }>
    } & ErrorBody
    if (!response.ok) throw this.fail(response.status, body)

    return (body.notebooks ?? []).map((item) => ({
      id: String(item.id ?? ''),
      title: String(item.title ?? '제목 없는 노트북'),
      sourceCount: item.sourceCount ?? item.source_count,
      role: item.role,
    }))
  }

  async ask(notebookId: string, question: string): Promise<AskResponse> {
    if (!this.token) throw new NotebookError('연결이 필요합니다.', 'LINK_REQUIRED')
    if (!notebookId) throw new NotebookError('질문할 노트북을 먼저 선택하세요.', 'NO_NOTEBOOK')

    let response: Response
    try {
      response = await fetch(this.url('/ask'), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ notebookId, question }),
        signal: AbortSignal.timeout(20000),
      })
    } catch {
      throw new NotebookError('릴레이에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.', 'NETWORK')
    }

    const body = (await response.json().catch(() => ({}))) as AskBody
    if (!response.ok) throw this.fail(response.status, body)

    // Full answer (mock relay, or a future synchronous path).
    if (typeof body.answer === 'string' && body.answer.trim()) return parseAskBody(body)

    // Real relay: 202 + job id, then short polls so no proxy holds a long request.
    if (body.jobId) return this.pollAsk(String(body.jobId))
    throw new NotebookError('릴레이가 작업을 시작하지 못했습니다.', 'UPSTREAM')
  }

  private async pollAsk(jobId: string): Promise<AskResponse> {
    const deadline = Date.now() + 150_000
    while (Date.now() < deadline) {
      await delay(this.pollIntervalMs)

      let response: Response
      try {
        response = await fetch(this.url(`/ask/${jobId}`), {
          headers: this.headers(),
          signal: AbortSignal.timeout(15000),
        })
      } catch {
        throw new NotebookError('릴레이에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.', 'NETWORK')
      }

      const body = (await response.json().catch(() => ({}))) as AskBody
      if (response.status === 404) {
        throw new NotebookError('작업이 만료되었습니다. 다시 질문하세요.', 'TIMEOUT')
      }
      if (!response.ok) throw this.fail(response.status, body)
      if (body.status === 'done') return parseAskBody(body)
      if (body.status === 'error') {
        throw relayErrorMessage(body.code ?? 'UPSTREAM', 502, body)
      }
      if (body.status === 'expired') {
        throw new NotebookError('작업이 만료되었습니다. 다시 질문하세요.', 'TIMEOUT')
      }
    }
    throw new NotebookError('응답 시간이 초과되었습니다. 다시 시도하세요.', 'TIMEOUT')
  }

  private fail(status: number, body: ErrorBody): NotebookError {
    const code = body.code ?? ''
    if (status === 401 && code === 'LINK_REQUIRED') {
      this.clearToken()
      return relayErrorMessage('LINK_REQUIRED', status, body)
    }
    if (status === 401 && !code) {
      this.clearToken()
      return relayErrorMessage('LINK_REQUIRED', status, body)
    }
    return relayErrorMessage(code, status, body)
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    }
  }

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`
  }
}

function parseAskBody(body: AskBody): AskResponse {
  const answer = typeof body.answer === 'string' ? body.answer : ''
  if (!answer.trim()) throw new NotebookError('NotebookLM이 빈 답변을 돌려줬습니다.', 'UPSTREAM')

  return {
    answer,
    citations: (body.citations ?? []).map((item, index) => ({
      number: item.citationNumber ?? item.citation_number ?? index + 1,
      sourceId: String(item.sourceId ?? item.source_id ?? ''),
      title: String(item.title ?? ''),
      text: String(item.citedText ?? item.cited_text ?? ''),
      score: item.score,
    })),
    provider: body.provider ?? 'notebooklm',
    elapsedMs: body.elapsedMs ?? 0,
    conversationId: body.conversationId,
    turnNumber: body.turnNumber,
  }
}

const MOCK_ANSWER = `제공된 자료에 따르면 핵심은 세 가지입니다.

첫째, 문제를 정의할 때 목표와 제약을 먼저 분리하면 이후 판단이 흔들리지 않습니다. 둘째, 근거가 되는 자료의 날짜와 범위를 확인해야 합니다 [1]. 셋째, 결론은 한 문장으로 요약하고 남은 가정을 명시하는 편이 안전합니다 [2].

- 자료 간 충돌이 있으면 최신 자료를 우선합니다.
- 수치가 있으면 단위와 기준 시점을 함께 적습니다.
- 확실하지 않은 부분은 추측하지 않고 빈칸으로 남깁니다.`

export class MockNotebookBackend implements NotebookBackend {
  readonly id = 'mock'

  hasToken(): boolean {
    return true
  }

  link(): void {}

  clearToken(): void {}

  async health(): Promise<NotebookHealth> {
    return { mock: true, relay: true, connectors: 1 }
  }

  async pair(): Promise<PairInfo> {
    return {
      pairId: 'mock',
      code: 'MOCK-CODE',
      expiresAt: Date.now() + 600000,
      command: 'MOCK',
      localCommand: 'MOCK',
    }
  }

  async pairStatus(): Promise<PairStatus> {
    return { status: 'connected', token: 'mock' }
  }

  async unlink(): Promise<void> {}

  async listNotebooks(): Promise<NotebookSummary[]> {
    await delay(120)
    return [
      { id: 'demo-research', title: '데모: 연구 노트', sourceCount: 12 },
      { id: 'demo-manual', title: '데모: 장비 매뉴얼', sourceCount: 4 },
    ]
  }

  async ask(notebookId: string, question: string): Promise<AskResponse> {
    await delay(650)
    if (!notebookId) throw new NotebookError('질문할 노트북을 먼저 선택하세요.', 'NO_NOTEBOOK')
    return {
      answer: `Q. ${question.trim()}\n\n${MOCK_ANSWER}`,
      citations: [
        {
          number: 1,
          sourceId: 'mock-source-1',
          title: 'MOCK 연구 노트 p.12',
          text: '근거 자료의 날짜와 적용 범위를 먼저 확인한다. 범위가 다르면 같은 수치도 다른 의미가 된다.',
          score: 0.68,
        },
        {
          number: 2,
          sourceId: 'mock-source-2',
          title: 'MOCK 인터뷰 메모',
          text: '결론은 한 문장으로 요약하고, 남아 있는 가정은 별도 목록으로 분리해 둔다.',
          score: 0.61,
        },
      ],
      provider: 'mock',
      elapsedMs: 650,
      conversationId: 'mock-conversation',
      turnNumber: 1,
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * `?notebook=mock` forces the offline backend in dev. Otherwise the HTTP relay
 * is used (relative `/api` in dev, `VITE_NOTEBOOK_API` for packaged builds).
 */
export function createNotebookBackend(): NotebookBackend {
  const params = new URLSearchParams(window.location.search)
  if (import.meta.env.DEV && params.get('notebook') === 'mock') return new MockNotebookBackend()

  return new HttpNotebookBackend(import.meta.env.VITE_NOTEBOOK_API || '/api')
}
