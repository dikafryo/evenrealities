/**
 * Dev-only browser preview chrome: a glasses-shaped frame around the mock
 * canvas, a row of input buttons, and keyboard bindings.
 *
 * Automation hook: `window.__evenMock.input('click')` mirrors the simulator's
 * `POST /api/input` actions, so a headless screenshot script can drive the app.
 */

import './preview.css'
import type { PageSpec } from '../core/types'
import { SCREEN } from '../ui/tokens'
import { MockScreen, type MockAction } from './screen'

export type Preview = {
  screen: MockScreen
  showPage(spec: PageSpec | null): void
  showExit(mode: number): void
}

const BUTTONS: Array<{ action: MockAction; label: string; key?: string }> = [
  { action: 'click', label: 'Click', key: 'Space' },
  { action: 'doubleClick', label: 'Double', key: 'D' },
  { action: 'scrollUp', label: '▲ Up', key: '↑' },
  { action: 'scrollDown', label: '▼ Down', key: '↓' },
  { action: 'longPress', label: 'Long press', key: 'L' },
]

export function mountPreview(root: HTMLElement): Preview {
  root.textContent = ''

  const wrap = document.createElement('div')
  wrap.className = 'er-preview'

  const frame = document.createElement('div')
  frame.className = 'er-frame'

  const label = document.createElement('div')
  label.className = 'er-frame-label'
  label.textContent = `EVEN G2 · ${SCREEN.width} × ${SCREEN.height}`

  const screen = new MockScreen()
  screen.canvas.setAttribute('aria-label', 'Even G2 mock display')
  screen.canvas.setAttribute('role', 'img')

  const exit = document.createElement('div')
  exit.className = 'er-exit'
  exit.hidden = true
  exit.innerHTML = '<strong>Page shut down</strong><span></span><button type="button">Reload</button>'
  exit.querySelector('button')?.addEventListener('click', () => window.location.reload())

  frame.append(label, screen.canvas, exit)

  const controls = document.createElement('div')
  controls.className = 'er-controls'
  for (const { action, label: text, key } of BUTTONS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = key ? `${text} · ${key}` : text
    button.addEventListener('click', () => screen.input(action))
    controls.append(button)
  }

  const hint = document.createElement('p')
  hint.className = 'er-hint'
  hint.textContent =
    'Mock preview — approximate font grid, not a hardware emulator. Click the lens or use the buttons. Double-tap in the top-left acts as back/exit.'

  wrap.append(frame, controls, hint)
  root.append(wrap)

  const preview: Preview = {
    screen,
    showPage(spec) {
      exit.hidden = true
      screen.setPage(spec)
    },
    showExit(mode) {
      const message = exit.querySelector('span')
      if (message) {
        message.textContent =
          mode === 1 ? 'exitMode 1 — the glasses would show the system confirmation dialog.' : 'exitMode 0 — immediate exit.'
      }
      exit.hidden = false
    },
  }

  bindKeyboard(screen)
  bindAutomation(screen, preview)

  return preview
}

function bindKeyboard(screen: MockScreen): void {
  window.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null
    if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return

    switch (event.key) {
      case ' ':
      case 'Enter':
        event.preventDefault()
        screen.input('click')
        break
      case 'ArrowUp':
        event.preventDefault()
        screen.input('scrollUp')
        break
      case 'ArrowDown':
        event.preventDefault()
        screen.input('scrollDown')
        break
      case 'd':
      case 'D':
        screen.input('doubleClick')
        break
      case 'l':
      case 'L':
        screen.input('longPress')
        window.setTimeout(() => screen.input('longPressRelease'), 250)
        break
    }
  })
}

function bindAutomation(screen: MockScreen, preview: Preview): void {
  Object.assign(window as unknown as Record<string, unknown>, {
    __evenMock: {
      ping: 'pong',
      input: (action: MockAction) => screen.input(action),
      page: () => preview,
      size: () => ({ width: SCREEN.width, height: SCREEN.height }),
    },
  })
}
