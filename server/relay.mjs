#!/usr/bin/env node
/**
 * Even NotebookLM relay.
 *
 * The relay is the only origin the published app talks to. It never sees a
 * Google session: each user runs `connector/connect.mjs` on their own machine,
 * where `notebooklm login` was done, and the connector long-polls this relay
 * for jobs. Pairing links an app instance to a connector with a one-time code.
 *
 * Endpoints:
 *   POST /pair                     -> { pairId, code, expiresAt, command }
 *   GET  /pair/:id                 -> { status, token?, expiresAt? }
 *   POST /connector/attach         -> { connectorToken }        (connector)
 *   GET  /connector/jobs           -> job | 204                  (connector)
 *   POST /connector/result         -> { ok }                     (connector)
 *   GET  /health                   -> { ok, relay, mock, connectors }
 *   GET  /notebooks                -> { notebooks }              (app, Bearer)
 *   POST /ask                      -> { answer, citations, ... } (app, Bearer)
 *   POST /unlink                   -> { ok }                     (app, Bearer)
 *
 * Run:
 *   node server/relay.mjs
 *   PROXY_MOCK=1 node server/relay.mjs      # canned answers, no connector
 */

import { createHash, randomBytes, randomInt } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PORT = Number(process.env.PORT ?? 8788)
const HOST = process.env.HOST ?? '127.0.0.1'
const MOCK = process.env.PROXY_MOCK === '1'
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN ?? '*'
const STATE_FILE = process.env.RELAY_STATE_FILE || join(APP_ROOT, 'server', '.relay-state.json')
const PUBLIC_URL = String(process.env.PUBLIC_URL ?? '').replace(/\/+$/, '')
const CONNECTOR_COMMAND = process.env.CONNECTOR_COMMAND || 'npx -y github:dikafryo/evenrealities'

const PAIR_TTL_MS = 10 * 60_000
const OFFLINE_MS = 45_000
const LONG_POLL_MS = 25_000
const ASK_TIMEOUT_MS = 130_000
const LIST_TIMEOUT_MS = 30_000
const MAX_BODY_BYTES = 16 * 1024
const MAX_QUESTION_CHARS = 1500

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

// ---------------------------------------------------------------- state

/** @type {Map<string, {id:string,userTokenHash:string,connectorTokenHash:string,createdAt:number}>} */
const users = new Map()
/**
 * @type {Map<string, {id:string,codeHash?:string,expiresAt:number,createdAt:number,userId?:string,connectedAt?:number}>}
 */
const pairings = new Map()
const userByTokenHash = new Map()
const connectorByTokenHash = new Map()

const runtime = {
  /** @type {Map<string, number>} */
  lastSeen: new Map(),
  /** @type {Map<string, any[]>} */
  jobs: new Map(),
  /** @type {Map<string, any>} */
  inflight: new Map(),
  /** @type {Map<string, Set<any>>} */
  waiters: new Map(),
  /** @type {Map<string, string>} userToken held until the app polls once */
  pairTokens: new Map(),
  /** @type {Map<string, {userId:string,status:string,data?:any,error?:any,createdAt:number,updatedAt?:number}>} */
  results: new Map(),
}

function hash(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function randomToken() {
  return randomBytes(32).toString('base64url')
}

function randomId() {
  return randomBytes(12).toString('hex')
}

function newCode() {
  let code = ''
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

function normalizeCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    for (const user of raw.users ?? []) {
      if (!user?.id || !user.userTokenHash || !user.connectorTokenHash) continue
      users.set(user.id, user)
      userByTokenHash.set(user.userTokenHash, user.id)
      connectorByTokenHash.set(user.connectorTokenHash, user.id)
    }
    for (const pairing of raw.pairings ?? []) {
      if (!pairing?.id || !pairing.expiresAt) continue
      pairings.set(pairing.id, pairing)
    }
  } catch {
    // First run or unreadable state: start empty.
  }
}

let saveTimer = null
function saveState() {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      mkdirSync(dirname(STATE_FILE), { recursive: true })
      const payload = JSON.stringify({ users: [...users.values()], pairings: [...pairings.values()] })
      const temp = `${STATE_FILE}.tmp`
      writeFileSync(temp, payload, { mode: 0o600 })
      renameSync(temp, STATE_FILE)
    } catch (error) {
      console.error(`[state] ${error.message}`)
    }
  }, 50)
  saveTimer.unref?.()
}

function cleanExpiredPairings() {
  const now = Date.now()
  let changed = false
  for (const [id, pairing] of pairings) {
    if (pairing.expiresAt > now) continue
    pairings.delete(id)
    runtime.pairTokens.delete(id)
    changed = true
  }
  if (changed) saveState()
}

function cleanResults() {
  const now = Date.now()
  for (const [id, result] of runtime.results) {
    if (now - result.createdAt > 5 * 60_000) runtime.results.delete(id)
  }
}

function isOnline(userId) {
  // A connector processing a long ask is not polling, but it is still alive.
  for (const job of runtime.inflight.values()) {
    if (job.userId === userId) return true
  }
  return Date.now() - (runtime.lastSeen.get(userId) ?? 0) < OFFLINE_MS
}

function onlineConnectors() {
  let count = 0
  for (const user of users.values()) if (isOnline(user.id)) count += 1
  return count
}

// ---------------------------------------------------------------- HTTP helpers

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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
      if (!chunks.length) {
        resolveBody({})
        return
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function apiError(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status })
}

function statusForCode(code) {
  switch (code) {
    case 'AUTH_REQUIRED':
      return 401
    case 'RATE_LIMITED':
      return 429
    case 'TIMEOUT':
      return 504
    case 'CLI_MISSING':
      return 503
    case 'NO_NOTEBOOK':
      return 400
    default:
      return 502
  }
}

const limits = new Map()
function rateLimited(key, max) {
  const now = Date.now()
  const entry = limits.get(key)
  if (!entry || now > entry.resetAt) {
    limits.set(key, { count: 1, resetAt: now + 60_000 })
    return false
  }
  entry.count += 1
  return entry.count > max
}

function bearer(req) {
  const header = req.headers.authorization ?? ''
  const match = /^Bearer (.+)$/.exec(header)
  return match ? match[1] : ''
}

function userFromRequest(req) {
  const token = bearer(req)
  if (!token) return null
  const userId = userByTokenHash.get(hash(token))
  return userId ? users.get(userId) ?? null : null
}

function connectorFromRequest(req) {
  const token = bearer(req)
  if (!token) return null
  const userId = connectorByTokenHash.get(hash(token))
  return userId ? users.get(userId) ?? null : null
}

function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL
  const proto = String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim()
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? `127.0.0.1:${PORT}`)
    .split(',')[0]
    .trim()
  return `${proto}://${host}`
}

function localRelayUrl() {
  const host = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST
  return `http://${host}:${PORT}`
}

// ---------------------------------------------------------------- jobs

function clearJob(job) {
  if (job.timer) clearTimeout(job.timer)
  runtime.inflight.delete(job.id)
  const queue = runtime.jobs.get(job.userId)
  if (queue) {
    const index = queue.indexOf(job)
    if (index !== -1) queue.splice(index, 1)
  }
}

function startJob(user, type, payload, timeoutMs) {
  if (!isOnline(user.id)) {
    throw apiError('CONNECTOR_OFFLINE', '커넥터가 꺼져 있습니다. PC에서 connector를 실행하세요.', 503)
  }

  const job = {
    id: randomId(),
    userId: user.id,
    type,
    payload,
    resolve: null,
    reject: null,
    timer: null,
    createdAt: Date.now(),
  }
  const promise = new Promise((resolveJob, rejectJob) => {
    job.resolve = resolveJob
    job.reject = rejectJob
  })
  job.timer = setTimeout(() => {
    clearJob(job)
    job.reject(apiError('TIMEOUT', '커넥터 응답 시간이 초과되었습니다.', 504))
  }, timeoutMs)
  job.timer.unref?.()
  runtime.inflight.set(job.id, job)

  const waiter = pickWaiter(user.id)
  if (waiter) waiter.finish(job)
  else {
    const queue = runtime.jobs.get(user.id) ?? []
    queue.push(job)
    runtime.jobs.set(user.id, queue)
  }
  return { id: job.id, promise }
}

function enqueue(user, type, payload, timeoutMs) {
  try {
    return startJob(user, type, payload, timeoutMs).promise
  } catch (error) {
    return Promise.reject(error)
  }
}

function pickWaiter(userId) {
  const set = runtime.waiters.get(userId)
  if (!set || set.size === 0) return null
  const waiter = set.values().next().value
  set.delete(waiter)
  return waiter
}

function deliver(res, job) {
  res.writeHead(200, {
    ...corsHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(
    JSON.stringify({
      jobId: job.id,
      type: job.type,
      ...job.payload,
    }),
  )
}

function waitForJob(user, req, res) {
  const waiter = { done: false, timer: null, finish: null }
  const set = runtime.waiters.get(user.id) ?? new Set()
  runtime.waiters.set(user.id, set)
  set.add(waiter)

  const finish = (job) => {
    if (waiter.done) return
    waiter.done = true
    if (waiter.timer) clearTimeout(waiter.timer)
    set.delete(waiter)
    deliver(res, job)
  }
  waiter.finish = finish

  waiter.timer = setTimeout(() => {
    if (waiter.done) return
    waiter.done = true
    set.delete(waiter)
    res.writeHead(204, { ...corsHeaders(), 'Cache-Control': 'no-store' })
    res.end()
  }, LONG_POLL_MS)
  waiter.timer.unref?.()

  req.on('close', () => {
    if (waiter.done) return
    waiter.done = true
    if (waiter.timer) clearTimeout(waiter.timer)
    set.delete(waiter)
  })
}

function unlink(userId) {
  const user = users.get(userId)
  if (!user) return
  users.delete(userId)
  userByTokenHash.delete(user.userTokenHash)
  connectorByTokenHash.delete(user.connectorTokenHash)
  runtime.lastSeen.delete(userId)
  runtime.jobs.delete(userId)

  for (const job of [...runtime.inflight.values()]) {
    if (job.userId !== userId) continue
    clearJob(job)
    job.reject(apiError('LINK_REVOKED', '연결이 해제되었습니다.', 401))
  }

  const waiters = runtime.waiters.get(userId)
  if (waiters) {
    for (const waiter of [...waiters]) {
      if (waiter.done) continue
      waiter.done = true
      if (waiter.timer) clearTimeout(waiter.timer)
      send(waiter.res, 401, { error: '연결이 해제되었습니다.', code: 'LINK_REVOKED' })
    }
    runtime.waiters.delete(userId)
  }

  for (const [id, entry] of runtime.results) {
    if (entry.userId === userId) runtime.results.delete(id)
  }

  saveState()
}

// ---------------------------------------------------------------- mock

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

// ---------------------------------------------------------------- routes

async function handle(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders())
    res.end()
    return
  }

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const ip = req.socket.remoteAddress ?? 'unknown'

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, { ok: true, relay: true, mock: MOCK, connectors: MOCK ? 0 : onlineConnectors() })
    return
  }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { ...corsHeaders(), 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(
      'Even NotebookLM relay. POST /pair, GET /connector/jobs, GET /notebooks, POST /ask (Bearer token)\n',
    )
    return
  }

  if (req.method === 'POST' && url.pathname === '/pair') {
    if (MOCK) {
      send(res, 200, {
        pairId: 'mock',
        code: 'MOCK-CODE',
        expiresAt: Date.now() + PAIR_TTL_MS,
        command: 'MOCK',
        localCommand: 'MOCK',
      })
      return
    }
    if (rateLimited(`pair:${ip}`, 10)) {
      send(res, 429, { error: 'too many pairing attempts', code: 'RATE_LIMITED' })
      return
    }

    cleanExpiredPairings()
    const id = randomId()
    const code = newCode()
    const expiresAt = Date.now() + PAIR_TTL_MS
    pairings.set(id, { id, codeHash: hash(normalizeCode(code)), expiresAt, createdAt: Date.now() })
    saveState()

    send(res, 200, {
      pairId: id,
      code,
      expiresAt,
      command: `${CONNECTOR_COMMAND} --relay ${baseUrl(req)} --code ${code}`,
      localCommand: `npm run connector -- --relay ${localRelayUrl()} --code ${code}`,
    })
    console.log(`[pair] issued ${id.slice(0, 8)} (10 min)`)
    return
  }

  const pairMatch = /^\/pair\/([a-f0-9]{24})$/.exec(url.pathname)
  if (req.method === 'GET' && pairMatch) {
    const pairing = pairings.get(pairMatch[1])
    if (!pairing) {
      send(res, 404, { status: 'expired' })
      return
    }
    if (Date.now() > pairing.expiresAt) {
      pairings.delete(pairing.id)
      runtime.pairTokens.delete(pairing.id)
      saveState()
      send(res, 410, { status: 'expired' })
      return
    }
    if (!pairing.userId) {
      send(res, 200, { status: 'waiting', expiresAt: pairing.expiresAt })
      return
    }

    const token = runtime.pairTokens.get(pairing.id)
    if (!token) {
      pairings.delete(pairing.id)
      saveState()
      send(res, 410, { status: 'expired' })
      return
    }
    runtime.pairTokens.delete(pairing.id)
    pairings.delete(pairing.id)
    saveState()
    send(res, 200, { status: 'connected', token })
    console.log(`[pair] claimed ${pairing.id.slice(0, 8)}`)
    return
  }

  if (req.method === 'POST' && url.pathname === '/connector/attach') {
    if (MOCK) {
      send(res, 503, { error: 'mock relay has no connectors', code: 'MOCK' })
      return
    }
    if (rateLimited(`attach:${ip}`, 10)) {
      send(res, 429, { error: 'too many attach attempts', code: 'RATE_LIMITED' })
      return
    }

    let body
    try {
      body = await readJson(req)
    } catch (error) {
      send(res, error.status ?? 400, { error: error.message })
      return
    }

    const code = normalizeCode(body?.code)
    if (code.length !== 8) {
      send(res, 400, { error: 'pairing code must be 8 characters', code: 'PAIR_INVALID' })
      return
    }

    cleanExpiredPairings()
    const codeHash = hash(code)
    const pairing = [...pairings.values()].find(
      (item) => !item.userId && item.codeHash === codeHash && item.expiresAt > Date.now(),
    )
    if (!pairing) {
      send(res, 404, { error: 'invalid or expired pairing code', code: 'PAIR_INVALID' })
      return
    }

    const userId = randomId()
    const userToken = randomToken()
    const connectorToken = randomToken()
    const user = {
      id: userId,
      userTokenHash: hash(userToken),
      connectorTokenHash: hash(connectorToken),
      createdAt: Date.now(),
    }
    users.set(userId, user)
    userByTokenHash.set(user.userTokenHash, userId)
    connectorByTokenHash.set(user.connectorTokenHash, userId)
    runtime.jobs.set(userId, [])
    runtime.waiters.set(userId, new Set())

    delete pairing.codeHash
    pairing.userId = userId
    pairing.connectedAt = Date.now()
    pairing.expiresAt = Date.now() + 5 * 60_000
    runtime.pairTokens.set(pairing.id, userToken)
    saveState()

    send(res, 200, { connectorToken })
    console.log(`[attach] user ${userId.slice(0, 8)} paired`)
    return
  }

  if (req.method === 'GET' && url.pathname === '/connector/jobs') {
    const user = connectorFromRequest(req)
    if (!user) {
      send(res, 401, { error: 'invalid connector token', code: 'LINK_REQUIRED' })
      return
    }

    runtime.lastSeen.set(user.id, Date.now())
    const queue = runtime.jobs.get(user.id) ?? []
    if (queue.length > 0) {
      const job = queue.shift()
      deliver(res, job)
      return
    }
    waitForJob(user, req, res)
    return
  }

  if (req.method === 'POST' && url.pathname === '/connector/result') {
    const user = connectorFromRequest(req)
    if (!user) {
      send(res, 401, { error: 'invalid connector token', code: 'LINK_REQUIRED' })
      return
    }

    runtime.lastSeen.set(user.id, Date.now())
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      send(res, error.status ?? 400, { error: error.message })
      return
    }

    const job = runtime.inflight.get(body?.jobId)
    if (!job || job.userId !== user.id) {
      // Late result after a timeout or unlink: acknowledge and let it go.
      send(res, 200, { ok: true })
      return
    }

    clearJob(job)
    if (body.ok) job.resolve(body.data ?? {})
    else {
      const code = String(body.error?.code ?? 'UPSTREAM')
      job.reject(apiError(code, String(body.error?.message ?? '커넥터 오류'), statusForCode(code)))
    }
    send(res, 200, { ok: true })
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
    const user = userFromRequest(req)
    if (!user) {
      send(res, 401, { error: '연결이 필요합니다.', code: 'LINK_REQUIRED' })
      return
    }
    try {
      const data = await enqueue(user, 'list', {}, LIST_TIMEOUT_MS)
      send(res, 200, data)
    } catch (error) {
      send(res, error.status ?? 502, { error: error.message, code: error.code ?? 'UPSTREAM' })
    }
    return
  }

  if (req.method === 'POST' && url.pathname === '/ask') {
    if (MOCK) {
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        send(res, error.status ?? 400, { error: error.message })
        return
      }
      const started = Date.now()
      send(res, 200, { ...mockAsk(String(body?.notebookId ?? ''), String(body?.question ?? '')), elapsedMs: Date.now() - started })
      return
    }

    const user = userFromRequest(req)
    if (!user) {
      send(res, 401, { error: '연결이 필요합니다.', code: 'LINK_REQUIRED' })
      return
    }
    if (rateLimited(`ask:${user.id}`, 20)) {
      send(res, 429, { error: 'too many questions, retry in a minute', code: 'RATE_LIMITED' })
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
      const job = startJob(user, 'ask', { notebookId, question }, ASK_TIMEOUT_MS)
      const entry = { userId: user.id, status: 'pending', createdAt: Date.now() }
      runtime.results.set(job.id, entry)
      job.promise.then(
        (data) => {
          entry.status = 'done'
          entry.data = data
          entry.updatedAt = Date.now()
          console.log(`[ask] user ${user.id.slice(0, 8)} done ${Date.now() - started}ms`)
        },
        (error) => {
          entry.status = 'error'
          entry.error = { code: error.code ?? 'UPSTREAM', message: error.message }
          entry.updatedAt = Date.now()
          console.log(`[ask] user ${user.id.slice(0, 8)} failed ${error.code ?? ''}`)
        },
      )
      send(res, 202, { status: 'pending', jobId: job.id })
      console.log(`[ask] user ${user.id.slice(0, 8)} queued q=${question.length}ch job=${job.id.slice(0, 8)}`)
    } catch (error) {
      send(res, error.status ?? 502, { error: error.message, code: error.code ?? 'UPSTREAM' })
    }
    return
  }

  const askPollMatch = /^\/ask\/([a-f0-9]{24})$/.exec(url.pathname)
  if (req.method === 'GET' && askPollMatch) {
    const user = userFromRequest(req)
    if (!user) {
      send(res, 401, { error: '연결이 필요합니다.', code: 'LINK_REQUIRED' })
      return
    }
    const entry = runtime.results.get(askPollMatch[1])
    if (!entry || entry.userId !== user.id) {
      send(res, 404, { status: 'expired' })
      return
    }
    if (entry.status === 'pending') {
      send(res, 200, { status: 'pending' })
      return
    }
    if (entry.status === 'done') {
      send(res, 200, {
        ...entry.data,
        status: 'done',
        elapsedMs: entry.data?.elapsedMs ?? (entry.updatedAt ?? Date.now()) - entry.createdAt,
      })
      return
    }
    send(res, 200, {
      status: 'error',
      error: entry.error?.message ?? '커넥터 오류',
      code: entry.error?.code ?? 'UPSTREAM',
    })
    return
  }

  if (req.method === 'POST' && url.pathname === '/unlink') {
    const user = userFromRequest(req)
    if (!user) {
      send(res, 401, { error: '연결이 필요합니다.', code: 'LINK_REQUIRED' })
      return
    }
    unlink(user.id)
    send(res, 200, { ok: true })
    return
  }

  send(res, 404, { error: 'not found' })
}

loadState()
cleanExpiredPairings()
cleanResults()
setInterval(() => {
  cleanExpiredPairings()
  cleanResults()
}, 60_000).unref?.()

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(`[relay] ${error.message}`)
    if (!res.headersSent) send(res, 500, { error: 'internal error' })
  })
})

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => {
    console.log(`Even NotebookLM relay on http://${HOST}:${PORT}`)
    console.log(`  mode: ${MOCK ? 'MOCK (no connectors)' : 'relay'}`)
    console.log(`  state: ${STATE_FILE}`)
    console.log(`  public: ${PUBLIC_URL || '(not set; using request host)'}`)
    if (!MOCK && !PUBLIC_URL) {
      console.log('  tip: set PUBLIC_URL (or .env.local) so pairing commands point at the relay, not the dev server')
    }
  })
}

export { server, users, pairings }
