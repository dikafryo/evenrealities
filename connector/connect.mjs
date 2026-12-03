#!/usr/bin/env node
/**
 * Even NotebookLM connector.
 *
 * Runs on the user's own machine, where `notebooklm login` was done. It opens
 * an outbound long-poll to the relay and executes jobs with the local CLI, so
 * the relay never stores a Google session.
 *
 * Pair:
 *   npx -y github:dikafryo/evenrealities --relay https://relay.example.com --code ABCD-EFGH
 *   # or from a checkout:
 *   npm run connector -- --relay http://127.0.0.1:8788 --code ABCD-EFGH
 *
 * Reconnect (saved connector token):
 *   npm run connector
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { authStatus, askNotebook, cliAvailable, listNotebooks } from '../server/notebook-core.mjs'

const CONFIG_PATH =
  process.env.CONNECTOR_CONFIG || join(homedir(), '.config', 'even-notebooklm', 'connector.json')

function usage() {
  console.log(`Even NotebookLM connector

  --relay <url>   Relay origin (e.g. https://relay.example.com)
  --code <code>   One-time code shown in the Even app
  --token <tok>   Reuse a connector token (saved automatically)
  --help          Show this help

The connector needs a local NotebookLM CLI session:
  npm run login        # or: notebooklm login
  npm run auth
`)
}

function parseArgs(argv) {
  const out = { relay: '', code: '', token: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      out.help = true
    } else if (arg === '--relay') {
      out.relay = String(argv[++i] ?? '')
    } else if (arg === '--code') {
      out.code = String(argv[++i] ?? '')
    } else if (arg === '--token') {
      out.token = String(argv[++i] ?? '')
    }
  }
  return out
}

function normalizeRelay(value) {
  return String(value ?? '').replace(/\/+$/, '')
}

function loadConfig() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    if (typeof raw?.relay === 'string' && typeof raw?.token === 'string') {
      return { relay: normalizeRelay(raw.relay), token: raw.token }
    }
  } catch {
    // No saved connector yet.
  }
  return null
}

function saveConfig(config) {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true })
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 })
}

function removeConfig() {
  try {
    rmSync(CONFIG_PATH, { force: true })
  } catch {
    // Ignore.
  }
}

async function readJson(response) {
  return response.json().catch(() => ({}))
}

async function attach(relay, code) {
  const response = await fetch(`${relay}/connector/attach`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  const data = await readJson(response)
  if (!response.ok) {
    throw new Error(data.error || `pairing failed (HTTP ${response.status})`)
  }
  if (!data.connectorToken) throw new Error('relay returned no connector token')
  return data.connectorToken
}

async function postResult(relay, token, body) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${relay}/connector/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })
      if (response.ok) return true
      if (response.status === 401) return false
    } catch {
      // Retry below.
    }
    await sleep(1500 * (attempt + 1))
  }
  console.error('[connector] 결과 전송 실패')
  return false
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function handleJob(job, relay, token) {
  const startedAt = Date.now()
  try {
    let data
    if (job.type === 'list') {
      data = { notebooks: await listNotebooks() }
    } else if (job.type === 'ask') {
      const notebookId = String(job.notebookId ?? '')
      const question = String(job.question ?? '')
      data = await askNotebook(notebookId, question)
      console.log(
        `[job] ask nb=${notebookId.slice(0, 8)} q=${question.length}ch citations=${data.citations.length} ${Date.now() - startedAt}ms`,
      )
      await postResult(relay, token, { jobId: job.jobId, ok: true, data })
      return
    } else {
      throw Object.assign(new Error(`unknown job type: ${job.type}`), { code: 'BAD_JOB' })
    }

    await postResult(relay, token, { jobId: job.jobId, ok: true, data })
    console.log(`[job] ${job.type} ok ${Date.now() - startedAt}ms`)
  } catch (error) {
    console.error(`[job] ${job.type} failed: ${error.message}`)
    await postResult(relay, token, {
      jobId: job.jobId,
      ok: false,
      error: { code: error.code ?? 'UPSTREAM', message: error.message },
    })
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }

  const saved = loadConfig()
  let relay = normalizeRelay(args.relay) || saved?.relay || ''
  let token = args.token || (saved && (!args.relay || normalizeRelay(args.relay) === saved.relay) ? saved.token : '')
  const code = args.code

  if (!relay) {
    console.error('relay 주소가 필요합니다. 예: --relay https://relay.example.com')
    usage()
    process.exitCode = 1
    return
  }

  if (!token) {
    if (!code) {
      console.error('연결 코드가 필요합니다. Even 앱의 연결 화면에 표시된 코드를 넣으세요.')
      usage()
      process.exitCode = 1
      return
    }
    try {
      token = await attach(relay, code)
      saveConfig({ relay, token })
      console.log('[connector] 연결되었습니다.')
    } catch (error) {
      console.error(`[connector] 연결 실패: ${error.message}`)
      process.exitCode = 1
      return
    }
  }

  if (!cliAvailable()) {
    console.warn('[connector] notebooklm CLI를 찾지 못했습니다. 설치 후 다시 실행하세요.')
  }
  const auth = await authStatus()
  if (auth === 'missing') {
    console.warn('[connector] NotebookLM 세션이 없습니다. `npm run login` 후 다시 실행하세요.')
  }

  console.log(`[connector] ${relay} 대기 중`)
  console.log(`[connector] 설정: ${CONFIG_PATH}`)

  process.on('SIGINT', () => {
    console.log('\n[connector] 종료')
    process.exit(0)
  })

  for (;;) {
    let response
    try {
      response = await fetch(`${relay}/connector/jobs`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(35_000),
      })
    } catch {
      await sleep(3000)
      continue
    }

    if (response.status === 204) continue

    if (response.status === 401) {
      console.error('[connector] 연결이 해제되었습니다. 앱에서 새 코드를 받아 다시 실행하세요.')
      removeConfig()
      process.exit(2)
    }

    if (!response.ok) {
      console.error(`[connector] relay 오류 (HTTP ${response.status})`)
      await sleep(3000)
      continue
    }

    let job
    try {
      job = await response.json()
    } catch {
      await sleep(1000)
      continue
    }
    if (job?.jobId) await handleJob(job, relay, token)
  }
}

main().catch((error) => {
  console.error(`[connector] ${error.stack || error.message}`)
  process.exit(1)
})
