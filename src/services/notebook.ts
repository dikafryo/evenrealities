/**
 * NotebookLM backends.
 *
 * The browser never talks to Google. A local Node proxy (server/notebook-proxy.mjs)
 * drives the authenticated `notebooklm` CLI and returns a small, stable JSON
 * shape. That keeps the Google session cookie outside the `.ehpk` and keeps the
 * client replaceable: MockNotebookBackend implements the same interface.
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
  /** `missing` means the proxy has no Google session yet (run notebooklm login). */
  auth: 'ok' | 'missing' | 'unknown'
  /** Whether the notebooklm CLI was found by the proxy. */
  cli: boolean
}

export interface NotebookBackend {
  readonly id: string
  health(): Promise<NotebookHealth>
  listNotebooks(): Promise<NotebookSummary[]>
  ask(notebookId: string, question: string): Promise<AskResponse>
}

export type NotebookErrorCode =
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

type NotebooksBody = {
  notebooks?: Array<{ id?: string; title?: string; source_count?: number; sourceCount?: number; role?: string }>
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
}

function authMessage(): string {
  return 'NotebookLM 세션이 없습니다. 서버에서 `npm run login`으로 로그인하거나 storage_state.json을 ~/.notebooklm/profiles/default/에 복사하세요.'
}

function mapError(status: number, body: ErrorBody): NotebookError {
  const code = body.code ?? ''
  if (status === 401 || code === 'AUTH_REQUIRED' || code === 'AUTH') {
    return new NotebookError(authMessage(), 'AUTH_REQUIRED')
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return new NotebookError('NotebookLM 요청이 너무 많습니다. 잠시 후 다시 시도하세요.', 'RATE_LIMITED')
  }
  if (status === 504 || code === 'TIMEOUT') {
    return new NotebookError('NotebookLM 응답이 늦어 시간이 초과되었습니다. 다시 시도하세요.', 'TIMEOUT')
  }
  if (status === 503 && code === 'CLI_MISSING') {
    return new NotebookError(
      '서버에 notebooklm CLI가 없습니다. notebooklm/.venv 를 설치하거나 NOTEBOOKLM_BIN을 지정하세요.',
      'CLI_MISSING',
    )
  }
  if (code === 'NO_NOTEBOOK' || status === 400) {
    return new NotebookError(body.error ?? '질문할 노트북을 먼저 선택하세요.', 'NO_NOTEBOOK')
  }
  return new NotebookError(body.error ?? `NotebookLM 프록시 오류 (${status})`, 'UPSTREAM')
}

export class HttpNotebookBackend implements NotebookBackend {
  readonly id = 'notebooklm-proxy'

  constructor(private readonly baseUrl: string) {}

  async health(): Promise<NotebookHealth> {
    try {
      const response = await fetch(this.url('/health'), { signal: AbortSignal.timeout(4000) })
      if (!response.ok) return { mock: false, auth: 'unknown', cli: false }
      const data = (await response.json()) as Partial<NotebookHealth>
      return {
        mock: Boolean(data.mock),
        auth: data.auth === 'ok' || data.auth === 'missing' ? data.auth : 'unknown',
        cli: Boolean(data.cli),
      }
    } catch {
      return { mock: false, auth: 'unknown', cli: false }
    }
  }

  async listNotebooks(): Promise<NotebookSummary[]> {
    let response: Response
    try {
      response = await fetch(this.url('/notebooks'), { signal: AbortSignal.timeout(65000) })
    } catch {
      throw new NotebookError('NotebookLM 프록시에 연결할 수 없습니다. `npm run proxy`가 실행 중인지 확인하세요.', 'NETWORK')
    }

    const body = (await response.json().catch(() => ({}))) as NotebooksBody & ErrorBody
    if (!response.ok) throw mapError(response.status, body)

    return (body.notebooks ?? []).map((item) => ({
      id: String(item.id ?? ''),
      title: String(item.title ?? '제목 없는 노트북'),
      sourceCount: item.sourceCount ?? item.source_count,
      role: item.role,
    }))
  }

  async ask(notebookId: string, question: string): Promise<AskResponse> {
    if (!notebookId) throw new NotebookError('질문할 노트북을 먼저 선택하세요.', 'NO_NOTEBOOK')

    let response: Response
    try {
      response = await fetch(this.url('/ask'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notebookId, question }),
        signal: AbortSignal.timeout(150000),
      })
    } catch {
      throw new NotebookError('NotebookLM 프록시에 연결할 수 없습니다. `npm run proxy`가 실행 중인지 확인하세요.', 'NETWORK')
    }

    const body = (await response.json().catch(() => ({}))) as AskBody & ErrorBody
    if (!response.ok) throw mapError(response.status, body)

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
      provider: body.provider ?? this.id,
      elapsedMs: body.elapsedMs ?? 0,
      conversationId: body.conversationId,
      turnNumber: body.turnNumber,
    }
  }

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`
  }
}

const MOCK_ANSWER = `제공된 자료에 따르면 핵심은 세 가지입니다.

첫째, 문제를 정의할 때 목표와 제약을 먼저 분리하면 이후 판단이 흔들리지 않습니다. 둘째, 근거가 되는 자료의 날짜와 범위를 확인해야 합니다 [1]. 셋째, 결론은 한 문장으로 요약하고 남은 가정을 명시하는 편이 안전합니다 [2].

- 자료 간 충돌이 있으면 최신 자료를 우선합니다.
- 수치가 있으면 단위와 기준 시점을 함께 적습니다.
- 확실하지 않은 부분은 추측하지 않고 빈칸으로 남깁니다.`

export class MockNotebookBackend implements NotebookBackend {
  readonly id = 'mock'

  async health(): Promise<NotebookHealth> {
    return { mock: true, auth: 'ok', cli: true }
  }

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
 * `?notebook=mock` forces the offline backend in dev. Otherwise the HTTP proxy
 * is used (relative `/api` in dev, `VITE_NOTEBOOK_API` for packaged builds).
 */
export function createNotebookBackend(): NotebookBackend {
  const params = new URLSearchParams(window.location.search)
  if (import.meta.env.DEV && params.get('notebook') === 'mock') return new MockNotebookBackend()

  return new HttpNotebookBackend(import.meta.env.VITE_NOTEBOOK_API || '/api')
}
