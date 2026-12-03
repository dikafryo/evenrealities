/**
 * Ask state shared by the phone panel and the glasses pages.
 *
 * The panel mutates it, the glasses pages render it, and the controller pushes
 * changes to the display with flicker-free text updates.
 */

import type { Citation, NotebookSummary } from '../../services/notebook'

export type AskStatus = 'idle' | 'loading' | 'done' | 'error'

/**
 * Relay pairing state:
 *   unknown  - boot probe still running
 *   unlinked - no token yet; a pairing code is being requested
 *   waiting  - code shown; waiting for the connector to attach
 *   online   - connector attached (may still have an auth/CLI problem)
 *   offline  - token exists but the connector is not polling the relay
 */
export type LinkState = 'unknown' | 'unlinked' | 'waiting' | 'online' | 'offline'

export type RecentQuestion = {
  question: string
  at: number
}

export type AskState = {
  notebooks: NotebookSummary[]
  notebookId: string
  question: string
  /** Full answer, shown on the phone. */
  answer: string
  /** Plain-text answer trimmed and cleaned for the 576x288 glasses canvas. */
  digest: string
  citations: Citation[]
  status: AskStatus
  link: LinkState
  /** Pairing code and command shown while `link === "waiting"`. */
  pairId?: string
  pairCode?: string
  pairCommand?: string
  pairLocalCommand?: string
  pairExpiresAt?: number
  pairError?: string
  error?: string
  provider?: string
  elapsedMs?: number
  /** Canned backend in use (no real NotebookLM call). */
  mockMode?: boolean
  /** Connector is online but its NotebookLM CLI session is missing. */
  authMissing?: boolean
  /** Connector is online but the notebooklm CLI is missing. */
  cliMissing?: boolean
  /** Relay itself is unreachable. */
  proxyDown?: boolean
  /** Boot-time configuration error that is not one of the flags above. */
  setupError?: string
  /** A health/notebook refresh has completed at least once. */
  booted?: boolean
  recent: RecentQuestion[]
}

const STORAGE_KEY = 'even-notebooklm:v1'
const MAX_RECENT = 8

type Persisted = {
  notebookId?: string
  recent?: RecentQuestion[]
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Persisted
    return {
      notebookId: typeof parsed.notebookId === 'string' ? parsed.notebookId : undefined,
      recent: Array.isArray(parsed.recent)
        ? parsed.recent
            .filter((item): item is RecentQuestion => typeof item?.question === 'string' && typeof item?.at === 'number')
            .slice(0, MAX_RECENT)
        : undefined,
    }
  } catch {
    return {}
  }
}

const persisted = load()

export const state: AskState = {
  notebooks: [],
  notebookId: persisted.notebookId ?? '',
  question: '',
  answer: '',
  digest: '',
  citations: [],
  status: 'idle',
  link: 'unknown',
  recent: persisted.recent ?? [],
}

type Listener = (state: AskState) => void
const listeners = new Set<Listener>()

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function update(patch: Partial<AskState>): void {
  Object.assign(state, patch)
  if (patch.notebookId !== undefined || patch.recent !== undefined) persist()
  for (const listener of listeners) listener(state)
}

export function selectedNotebook(): NotebookSummary | undefined {
  return state.notebooks.find((item) => item.id === state.notebookId)
}

export function addRecent(question: string): void {
  const trimmed = question.trim()
  if (!trimmed) return
  const recent = [
    { question: trimmed, at: Date.now() },
    ...state.recent.filter((item) => item.question !== trimmed),
  ].slice(0, MAX_RECENT)
  update({ recent })
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ notebookId: state.notebookId, recent: state.recent }))
  } catch {
    // Private browsing can disable storage; the app still works in-session.
  }
}
