import { EvenApp } from './core/app'
import { createBridge } from './core/bridge'
import { AskController } from './features/ask/controller'
import { mountCompanionPanel } from './features/ask/panel'
import { createNotebookBackend } from './services/notebook'

async function boot(): Promise<void> {
  const bridge = await createBridge()
  const app = new EvenApp(bridge)
  const controller = new AskController(app, createNotebookBackend())

  await app.start(controller.createRootPage())

  const host = bridge.panelHost ?? document.getElementById('app')
  if (!host) throw new Error('[even] no host element for the companion UI')

  const unmountPanel = mountCompanionPanel(host, controller)
  void controller.init()

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      unmountPanel()
      controller.dispose()
      app.dispose()
    })
  }
}

boot().catch((error: unknown) => {
  console.error('[even] boot failed', error)
  const root = document.getElementById('app')
  if (root && import.meta.env.DEV) {
    root.innerHTML = `<pre class="er-boot-error">Boot failed:\n${String(
      error instanceof Error ? error.stack ?? error.message : error,
    )}</pre>`
  }
})
