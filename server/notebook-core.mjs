/**
 * NotebookLM CLI bridge shared by the connector.
 *
 * The relay never imports this file: only the connector that runs on the
 * user's own machine touches their Google session. Keeping the CLI here means
 * `notebooklm login` happens where the user is, not on the relay.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const LIST_TIMEOUT_MS = Number(process.env.LIST_TIMEOUT_MS ?? 60000)
const ASK_TIMEOUT_MS = Number(process.env.ASK_TIMEOUT_MS ?? 120000)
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

function onPath(command) {
  if (command.includes('/')) return false
  return String(process.env.PATH ?? '')
    .split(':')
    .filter(Boolean)
    .some((dir) => existsSync(join(dir, command)))
}

export const CLI = resolveCli()
let cliFound = existsSync(CLI) || onPath(CLI)

export function cliAvailable() {
  return cliFound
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
 * Turn a CLI failure into an error the connector can forward. The CLI prints a
 * JSON envelope on stdout even when it exits non-zero; stderr is the fallback.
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
    return Object.assign(new Error('notebooklm CLI를 찾지 못했습니다. connector가 설치된 PC에서 notebooklm-py를 설치하세요.'), {
      status: 503,
      code: 'CLI_MISSING',
    })
  }
  if (result.timedOut) {
    return Object.assign(new Error('NotebookLM 응답 시간이 초과되었습니다.'), { status: 504, code: 'TIMEOUT' })
  }
  if (rawCode === 'AUTH_REQUIRED' || /auth|login|session expired/i.test(message)) {
    return Object.assign(new Error('커넥터 PC의 NotebookLM 세션이 없습니다. `npm run login` 또는 `notebooklm login`을 실행하세요.'), {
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

const authCache = { at: 0, value: 'unknown' }

export async function authStatus() {
  if (!cliFound) return 'unknown'
  if (Date.now() - authCache.at < 20_000) return authCache.value

  const result = await execCli(['auth', 'check', '--json'], 15_000)
  const data = parseJson(result.stdout)
  authCache.at = Date.now()
  authCache.value = data?.status === 'ok' ? 'ok' : 'missing'
  return authCache.value
}

export async function listNotebooks() {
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

const sourceTitleCache = new Map()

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

export async function askNotebook(notebookId, question) {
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
