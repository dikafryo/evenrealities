/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * NotebookLM proxy base URL.
   *
   * Leave unset in dev: the client calls `/api/*` and Vite forwards it to the
   * local proxy (8788). Set an absolute URL only when the app talks to a bare
   * proxy for QR sideloading or a packaged build.
   */
  readonly VITE_NOTEBOOK_API?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
