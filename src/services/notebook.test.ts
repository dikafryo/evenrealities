import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpNotebookBackend, MockNotebookBackend, NotebookError } from './notebook'

afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

describe('HttpNotebookBackend', () => {
  it('creates a pairing and exposes the connector command', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          pairId: 'pair-1',
          code: 'ABCD-EFGH',
          expiresAt: 123,
          command: 'npx -y github:dikafryo/evenrealities --relay https://r --code ABCD-EFGH',
          localCommand: 'npm run connector -- --relay http://127.0.0.1:8788 --code ABCD-EFGH',
        }),
      ),
    )

    const backend = new HttpNotebookBackend('http://relay')
    await expect(backend.pair()).resolves.toMatchObject({
      pairId: 'pair-1',
      code: 'ABCD-EFGH',
      command: expect.stringContaining('--code'),
    })
  })

  it('stores the token from a completed pairing and sends it as Bearer', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input).endsWith('/pair/pair-1')) {
        return jsonResponse({ status: 'connected', token: 'tok-123' })
      }
      return jsonResponse({ answer: '답 [1]', citations: [{ citation_number: 1, source_id: 'src', cited_text: '근거' }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const backend = new HttpNotebookBackend('http://relay')
    const status = await backend.pairStatus('pair-1')
    expect(status).toEqual({ status: 'connected', token: 'tok-123' })

    backend.link(status.status === 'connected' ? status.token : '')
    await backend.ask('nb', '질문')

    const askCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/ask'))
    expect(askCall).toBeDefined()
    expect((askCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok-123')
  })

  it('polls an async job until the connector answers', async () => {
    let polls = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/ask') && init?.method === 'POST') {
        return jsonResponse({ status: 'pending', jobId: 'a'.repeat(24) }, 202)
      }
      polls += 1
      if (polls === 1) return jsonResponse({ status: 'pending' })
      return jsonResponse({
        status: 'done',
        answer: '폴링 답 [1]',
        citations: [{ citation_number: 1, source_id: 'src', cited_text: '근거' }],
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const backend = new HttpNotebookBackend('http://relay', 1)
    backend.link('tok')
    const result = await backend.ask('nb', '질문')
    expect(result.answer).toBe('폴링 답 [1]')
    expect(polls).toBe(2)
  })

  it('surfaces a connector error from a polled job', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/ask') && init?.method === 'POST') {
        return jsonResponse({ status: 'pending', jobId: 'b'.repeat(24) }, 202)
      }
      return jsonResponse({ status: 'error', error: '커넥터 PC 세션 없음', code: 'AUTH_REQUIRED' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const backend = new HttpNotebookBackend('http://relay', 1)
    backend.link('tok')
    await expect(backend.ask('nb', '질문')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
  })

  it('clears the token when the relay rejects it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: '연결이 필요합니다.', code: 'LINK_REQUIRED' }, 401)),
    )

    const backend = new HttpNotebookBackend('http://relay')
    backend.link('stale')
    await expect(backend.listNotebooks()).rejects.toMatchObject({ code: 'LINK_REQUIRED' })
    expect(backend.hasToken()).toBe(false)
  })

  it('reports an offline connector separately from a missing link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: '커넥터가 꺼져 있습니다.', code: 'CONNECTOR_OFFLINE' }, 503)),
    )

    const backend = new HttpNotebookBackend('http://relay')
    backend.link('tok')
    const error = await backend.ask('nb', '질문').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(NotebookError)
    expect(error).toMatchObject({ code: 'CONNECTOR_OFFLINE' })
    expect(backend.hasToken()).toBe(true)
  })

  it('refuses to call the relay without a link', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const backend = new HttpNotebookBackend('http://relay')
    await expect(backend.listNotebooks()).rejects.toMatchObject({ code: 'LINK_REQUIRED' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a connector auth failure to AUTH_REQUIRED without unlinking', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: '커넥터 PC 세션 없음', code: 'AUTH_REQUIRED' }, 401)),
    )

    const backend = new HttpNotebookBackend('http://relay')
    backend.link('tok')
    await expect(backend.listNotebooks()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(backend.hasToken()).toBe(true)
  })
})

describe('MockNotebookBackend', () => {
  it('is already linked and returns a grounded-looking answer', async () => {
    const backend = new MockNotebookBackend()
    expect(backend.hasToken()).toBe(true)
    await expect(backend.health()).resolves.toMatchObject({ mock: true })
    const result = await backend.ask('demo', '핵심을 알려줘')
    expect(result.provider).toBe('mock')
    expect(result.citations).toHaveLength(2)
    expect(result.answer).toContain('[1]')
  })
})
