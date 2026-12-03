import { describe, expect, it } from 'vitest'
import { validatePage, type PageSpec } from './types'

const base = (): PageSpec => ({
  containers: [
    { kind: 'text', id: 1, name: 'main', x: 0, y: 0, width: 576, height: 288, content: 'hello', capture: true },
  ],
})

describe('validatePage', () => {
  it('accepts a minimal full-screen page', () => {
    expect(validatePage(base())).toEqual([])
  })

  it('requires exactly one event-capturing container', () => {
    const spec = base()
    spec.containers.push({
      kind: 'text',
      id: 2,
      name: 'extra',
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      content: '',
      capture: true,
    })
    expect(validatePage(spec).join('\n')).toContain('exactly one container')
  })

  it('rejects a textColor outside 0-4', () => {
    const spec: PageSpec = {
      containers: [
        {
          kind: 'text',
          id: 1,
          name: 'main',
          x: 0,
          y: 0,
          width: 576,
          height: 288,
          content: 'hello',
          textColor: 5,
          capture: true,
        },
      ],
    }
    expect(validatePage(spec).join('\n')).toContain('textColor must be 0-4')
  })

  it('enforces all-or-nothing z-order', () => {
    const spec = base()
    spec.containers[0].z = 1
    spec.containers.push({ kind: 'text', id: 2, name: 'extra', x: 0, y: 0, width: 100, height: 40, content: '' })
    expect(validatePage(spec).join('\n')).toContain('all-or-nothing')
  })

  it('rejects duplicate container ids and names', () => {
    const spec: PageSpec = {
      containers: [
        { kind: 'text', id: 1, name: 'main', x: 0, y: 0, width: 200, height: 100, content: '', capture: true },
        { kind: 'text', id: 1, name: 'main', x: 0, y: 100, width: 200, height: 100, content: '' },
      ],
    }
    const problems = validatePage(spec).join('\n')
    expect(problems).toContain('duplicate containerID 1')
    expect(problems).toContain('duplicate containerName "main"')
  })

  it('rejects image containers above 288x144', () => {
    const spec: PageSpec = {
      containers: [
        { kind: 'image', id: 1, name: 'pic', x: 0, y: 0, width: 300, height: 144 },
        { kind: 'text', id: 2, name: 'main', x: 0, y: 144, width: 576, height: 144, content: '', capture: true },
      ],
    }
    expect(validatePage(spec).join('\n')).toContain('image containers max 288x144')
  })
})
