import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpNotebookBackend, MockNotebookBackend, NotebookError } from './notebook'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HttpNotebookBackend', () => {
  it('maps an AUTH_REQUIRED envelope to a Korean hint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: true, code: 'AUTH_REQUIRED' }), { status: 401 })),
    )

    const backend = new HttpNotebookBackend('http://proxy')
    await expect(backend.listNotebooks()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
    await expect(backend.listNotebooks()).rejects.toBeInstanceOf(NotebookError)
  })

  it('normalizes notebook and citation field names', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/notebooks')) {
          return new Response(JSON.stringify({ notebooks: [{ id: 'nb', title: 'T', source_count: 3 }] }), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            answer: '답 [1]',
            citations: [{ citation_number: 1, source_id: 'src', cited_text: '근거', title: '자료' }],
            provider: 'notebooklm',
            elapsedMs: 12,
          }),
          { status: 200 },
        )
      }),
    )

    const backend = new HttpNotebookBackend('http://proxy/')
    await expect(backend.listNotebooks()).resolves.toEqual([{ id: 'nb', title: 'T', sourceCount: 3 }])
    await expect(backend.ask('nb', '질문')).resolves.toMatchObject({
      answer: '답 [1]',
      citations: [{ number: 1, sourceId: 'src', title: '자료', text: '근거' }],
    })
  })

  it('rejects an ask without a notebook before touching the network', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const backend = new HttpNotebookBackend('http://proxy')
    await expect(backend.ask('', '질문')).rejects.toMatchObject({ code: 'NO_NOTEBOOK' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('MockNotebookBackend', () => {
  it('returns a grounded-looking answer with citations', async () => {
    const backend = new MockNotebookBackend()
    const result = await backend.ask('demo', '핵심을 알려줘')
    expect(result.provider).toBe('mock')
    expect(result.citations).toHaveLength(2)
    expect(result.answer).toContain('[1]')
  })
})
