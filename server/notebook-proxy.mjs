#!/usr/bin/env node
/**
 * NotebookLM proxy for the Even NotebookLM plugin.
 *
 * Why a proxy instead of calling Google from the plugin:
 *   - `.ehpk` contents are extractable, and the Google session cookie is a
 *     full-account credential that must never ship in a bundle.
 *   - NotebookLM has no public REST API. The proxy drives the community
 *     `notebooklm` CLI (notebooklm-py), which speaks the same private RPCs as
 *     the web app. Google can change those at any time.
 *
 * Run:
 *   node server/notebook-proxy.mjs
 *   PROXY_MOCK=1 node server/notebook-proxy.mjs   # no auth, canned answers
 *
 * Endpoints:
 *   GET  /health     -> { ok, mock, cli, auth }
 *   GET  /notebooks  -> { notebooks: [{ id, title, role }] }
 *   POST /ask        -> { answer, citations, provider, elapsedMs }
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PORT = Number(process.env.PORT ?? 8788)
const HOST = process.env.HOST ?? '127.0.0.1'
const MOCK = process.env.PROXY_MOCK === '1'
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN ?? '*'
const RATE_LIMIT = Number(process.env.RATE_LIMIT ?? 20)
const ASK_TIMEOUT_MS = Number(process.env.ASK_TIMEOUT_MS ?? 120000)
const LIST_TIMEOUT_MS = Number(process.env.LIST_TIMEOUT_MS ?? 60000)

const MAX_BODY_BYTES = 16 * 1024
const MAX_QUESTION_CHARS = 1500
const MAX_BUFFER = 16 * 1024 * 1024

/** NotebookLM is much better at being concise when the request says why. */
const ASK_SUFFIX =
  process.env.ASK_SUFFIX === undefined
    ? '답변은 스마트글래스 화면에 표시됩니다. 핵심 답변을 먼저 3문장 이내로 쓰고, 필요한 근거만 짧은 불릿으로 덧붙여 주세요. 출처 인용 번호([1], [2])는 유지하세요.'
    : process.env.ASK_SUFFIX

function resolveCli() {
  const explicit = process.env.NOTEBOOKLM_BIN
  if (explicit && existsSync(explicit)) return explicit
  const local = join(APP_ROOT, '.venv/bin/notebooklm')
  if (existsSync(local)) return local
  return 'notebooklm'
}

const CLI = resolveCli()

function onPath(command) {
  if (command.includes('/')) return false
  return String(process.env.PATH ?? '')
    .split(':')
    .filter(Boolean)
    .some((dir) => existsSync(join(dir, command)))
}

let cliFound = MOCK ? true : existsSync(CLI) || onPath(CLI)

const rate = new Map()
const sourceTitleCache = new Map()
const authCache = { at: 0, value: 'unknown' }

function rateLimited(ip) {
  const now = Date.now()
  const entry = rate.get(ip)
  if (!entry || now > entry.resetAt) {
    rate.set(ip, { count: 1, resetAt: now + 60_000 })
    return false
  }
  entry.count += 1
  return entry.count > RATE_LIMIT
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  }
}

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    ...corsHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

function readJson(req) {
  return new Promise((resolveBody, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0)
    if (declared > MAX_BODY_BYTES) {
      reject(Object.assign(new Error('body too large'), { status: 413 }))
      return
    }

    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function parseJson(text) {
  if (!text) return null
  const trimmed = text.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      return null
    }
  }
}

function execCli(args, timeoutMs) {
  return new Promise((resolveExec) => {
    execFile(
      CLI,
      args,
      {
        timeout: Math.max(1000, timeoutMs),
        killSignal: 'SIGKILL',
        maxBuffer: MAX_BUFFER,
        cwd: APP_ROOT,
        env: { ...process.env, NO_COLOR: '1', TERM: 'dumb' },
      },
      (error, stdout, stderr) => {
        const timedOut = Boolean(error && (error.killed || error.signal === 'SIGKILL'))
        const exitCode = error ? (typeof error.code === 'number' ? error.code : -1) : 0
        resolveExec({
          exitCode,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut,
          spawnError: error && typeof error.code === 'string' ? error : null,
        })
      },
    )
  })
}

function lastLine(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return lines[lines.length - 1] ?? ''
}

/**
 * Turn a CLI failure into the HTTP error the app shows. The CLI prints a JSON
 * envelope on stdout even when it exits non-zero; stderr is the fallback.
 */
function cliFailure(result, fallbackMessage) {
  const data = parseJson(result.stdout)
  const rawCode = typeof data?.code === 'string' ? data.code : ''
  const message =
    (typeof data?.message === 'string' && data.message) ||
    lastLine(result.stderr) ||
    fallbackMessage

  if (result.spawnError?.code === 'ENOENT') {
    cliFound = false
    return Object.assign(new Error('notebooklm CLI를 찾지 못했습니다. notebooklm/.venv 를 설치하세요.'), {
      status: 503,
      code: 'CLI_MISSING',
    })
  }
  if (result.timedOut) {
    return Object.assign(new Error('NotebookLM 응답 시간이 초과되었습니다.'), { status: 504, code: 'TIMEOUT' })
  }
  if (rawCode === 'AUTH_REQUIRED' || /auth|login|session expired/i.test(message)) {
    return Object.assign(new Error('NotebookLM 세션이 없습니다. 서버에서 `npm run login`을 실행하세요.'), {
      status: 401,
      code: 'AUTH_REQUIRED',
    })
  }
  if (rawCode === 'RATE_LIMITED' || /rate limit|quota/i.test(message)) {
    return Object.assign(new Error('NotebookLM 요청 한도를 넘었습니다. 잠시 후 다시 시도하세요.'), {
      status: 429,
      code: 'RATE_LIMITED',
    })
  }
  return Object.assign(new Error(message || fallbackMessage), { status: 502, code: rawCode || 'UPSTREAM' })
}

async function authStatus() {
  if (MOCK) return 'ok'
  if (!cliFound) return 'unknown'
  if (Date.now() - authCache.at < 20_000) return authCache.value

  const result = await execCli(['auth', 'check', '--json'], 15_000)
  const data = parseJson(result.stdout)
  authCache.at = Date.now()
  authCache.value = data?.status === 'ok' ? 'ok' : 'missing'
  return authCache.value
}

async function listNotebooks() {
  const result = await execCli(['list', '--json'], LIST_TIMEOUT_MS)
  const data = parseJson(result.stdout)
  if (result.exitCode !== 0 || !data || data.error) throw cliFailure(result, 'notebooklm list failed')

  cliFound = true
  return (data.notebooks ?? []).map((item) => ({
    id: String(item.id ?? ''),
    title: String(item.title ?? '제목 없는 노트북'),
    role: item.role ?? undefined,
  }))
}

/**
 * Citation titles are not part of the ask response, so map source_id -> title
 * with a short cache. Failure is non-fatal: the app falls back to an id prefix.
 */
async function sourceTitles(notebookId) {
  const cached = sourceTitleCache.get(notebookId)
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.titles

  const result = await execCli(
    ['source', 'list', '-n', notebookId, '--json', '--limit', '500'],
    Math.min(LIST_TIMEOUT_MS, 15000),
  )
  const data = parseJson(result.stdout)
  if (result.exitCode !== 0 || !data || data.error) return new Map()

  const titles = new Map()
  for (const source of data.sources ?? []) {
    if (source?.id) titles.set(String(source.id), String(source.title ?? ''))
  }
  sourceTitleCache.set(notebookId, { at: Date.now(), titles })
  return titles
}

async function askNotebook(notebookId, question) {
  const enclosed = ASK_SUFFIX ? `${question}\n\n${ASK_SUFFIX}` : question
  const dir = await mkdtemp(join(tmpdir(), 'even-nb-'))
  const promptPath = join(dir, 'question.txt')
  try {
    await writeFile(promptPath, enclosed, { encoding: 'utf8', mode: 0o600 })
    const result = await execCli(
      ['ask', '-n', notebookId, '--json', '--prompt-file', promptPath],
      ASK_TIMEOUT_MS,
    )
    const data = parseJson(result.stdout)
    if (result.exitCode !== 0 || !data || data.error) throw cliFailure(result, 'notebooklm ask failed')
    if (typeof data.answer !== 'string' || !data.answer.trim()) {
      throw Object.assign(new Error('NotebookLM이 빈 답변을 돌려줬습니다.'), { status: 502, code: 'EMPTY_ANSWER' })
    }

    cliFound = true
    const titles = await sourceTitles(notebookId).catch(() => new Map())
    const citations = (data.references ?? []).map((ref, index) => {
      const sourceId = String(ref.source_id ?? ref.sourceId ?? '')
      return {
        citationNumber: ref.citation_number ?? ref.citationNumber ?? index + 1,
        sourceId,
        title: titles.get(sourceId) ?? '',
        citedText: String(ref.cited_text ?? ref.citedText ?? '').slice(0, 2000),
        score: typeof ref.score === 'number' ? ref.score : undefined,
      }
    })

    return {
      answer: data.answer,
      citations,
      conversationId: data.conversation_id,
      turnNumber: data.turn_number,
      provider: 'notebooklm',
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** NotebookLM's private chat endpoint is session-based; run asks one at a time. */
let askChain = Promise.resolve()
function enqueueAsk(task) {
  const run = askChain.then(task, task)
  askChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

const MOCK_CITATIONS = [
  {
    citationNumber: 1,
    sourceId: 'mock-source-1',
    title: 'MOCK 연구 노트 p.12',
    citedText: '근거 자료의 날짜와 적용 범위를 먼저 확인한다. 범위가 다르면 같은 수치도 다른 의미가 된다.',
    score: 0.68,
  },
  {
    citationNumber: 2,
    sourceId: 'mock-source-2',
    title: 'MOCK 인터뷰 메모',
    citedText: '결론은 한 문장으로 요약하고, 남아 있는 가정은 별도 목록으로 분리해 둔다.',
    score: 0.61,
  },
]

function mockAsk(notebookId, question) {
  return {
    answer:
      `제공된 자료에 따르면 "${question.slice(0, 60)}"에 대한 핵심은 세 가지입니다.\n\n` +
      '첫째, 문제를 정의할 때 목표와 제약을 먼저 분리하면 이후 판단이 흔들리지 않습니다 [1]. ' +
      '둘째, 근거 자료의 날짜와 범위를 확인해야 합니다. ' +
      '셋째, 결론은 한 문장으로 요약하고 남은 가정을 명시하는 편이 안전합니다 [2].\n\n' +
      '- 자료가 충돌하면 최신 자료를 우선합니다.\n' +
      '- 수치에는 단위와 기준 시점을 함께 적습니다.\n' +
      '- 확실하지 않은 부분은 추측하지 않고 빈칸으로 남깁니다.',
    citations: MOCK_CITATIONS,
    conversationId: `mock-${notebookId}`,
    turnNumber: 1,
    provider: 'mock',
  }
}

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders())
    res.end()
    return
  }

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const ip = req.socket.remoteAddress ?? 'unknown'

  if (req.method === 'GET' && url.pathname === '/health') {
    const auth = await authStatus()
    send(res, 200, { ok: true, mock: MOCK, cli: cliFound, auth })
    return
  }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { ...corsHeaders(), 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Even NotebookLM proxy. GET /health, GET /notebooks, POST /ask { notebookId, question }\n')
    return
  }

  if (req.method === 'GET' && url.pathname === '/notebooks') {
    if (MOCK) {
      send(res, 200, {
        notebooks: [
          { id: 'demo-research', title: '데모: 연구 노트' },
          { id: 'demo-manual', title: '데모: 장비 매뉴얼' },
        ],
      })
      return
    }
    try {
      send(res, 200, { notebooks: await listNotebooks() })
    } catch (error) {
      send(res, error.status ?? 500, { error: error.message, code: error.code ?? 'UPSTREAM' })
    }
    return
  }

  if (req.method !== 'POST' || url.pathname !== '/ask') {
    send(res, 404, { error: 'not found' })
    return
  }

  if (rateLimited(ip)) {
    send(res, 429, { error: 'too many requests, retry in a minute', code: 'RATE_LIMITED' })
    return
  }

  let body
  try {
    body = await readJson(req)
  } catch (error) {
    send(res, error.status ?? 400, { error: error.message })
    return
  }

  const notebookId = typeof body?.notebookId === 'string' ? body.notebookId.trim() : ''
  const question = typeof body?.question === 'string' ? body.question.trim() : ''
  if (!notebookId) {
    send(res, 400, { error: 'notebookId is required', code: 'NO_NOTEBOOK' })
    return
  }
  if (!question) {
    send(res, 400, { error: 'question is required', code: 'BAD_REQUEST' })
    return
  }
  if (question.length > MAX_QUESTION_CHARS) {
    send(res, 400, { error: `question exceeds ${MAX_QUESTION_CHARS} characters`, code: 'BAD_REQUEST' })
    return
  }

  const started = Date.now()
  try {
    const result = MOCK
      ? await new Promise((resolveMock) => setTimeout(() => resolveMock(mockAsk(notebookId, question)), 400))
      : await enqueueAsk(() => askNotebook(notebookId, question))

    send(res, 200, { ...result, elapsedMs: Date.now() - started })
    console.log(
      `[ask] ${MOCK ? 'mock' : 'live'} q=${question.length}ch citations=${result.citations.length} ${Date.now() - started}ms`,
    )
  } catch (error) {
    const status = error.status ?? 500
    console.error(`[error] ${error.message}`)
    send(res, status, { error: error.message, code: error.code ?? 'UPSTREAM' })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`Even NotebookLM proxy on http://${HOST}:${PORT}`)
  console.log(`  cli:  ${CLI}${cliFound ? '' : ' (not found)'}`)
  console.log(`  mode: ${MOCK ? 'MOCK (no NotebookLM calls)' : 'live'}`)
  if (!MOCK && !cliFound) {
    console.log('  install the CLI: uv venv .venv && uv pip install --python .venv/bin/python notebooklm-py')
  }
})
