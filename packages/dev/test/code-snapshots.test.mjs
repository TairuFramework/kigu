import { join } from 'node:path'
import { expect, test } from 'vitest'

import { groupByProject } from '../code/projects.mjs'
import { checkResults } from '../code/results.mjs'
import { shareSnapshots } from '../code/snapshots.mjs'
import { project } from './project.mjs'

const tsconfig = (options) =>
  JSON.stringify({
    compilerOptions: { strict: true, module: 'nodenext', target: 'esnext', types: [] },
    include: ['*.ts'],
    ...options,
  })
const ignored = `import type { Result } from '@sozai/result'
declare function save(): Result<number, 'busy'>
save()
`

test.each(['tsrs', 'typescript'])(
  'opens each project once and finds the same with %s',
  async (name) => {
    const [{ API, TypeFlags }, ts] = await Promise.all([
      import(`${name}/sync`),
      import(`${name}/ast`),
    ])
    const compiler = { API, TypeFlags, ts }
    const root = project(
      {
        'package.json': '{"type":"module"}',
        'a/tsconfig.json': tsconfig(),
        'a/a.ts': 'export const a = 1\n',
        'b/tsconfig.json': tsconfig({ compilerOptions: { module: 'nope' } }),
        'b/b.ts': ignored,
        'c/tsconfig.json': tsconfig({
          include: [],
          files: [],
          references: [{ path: './sub.json' }],
        }),
        'c/sub.json': tsconfig(),
        'c/c.ts': ignored,
      },
      { sozai: 'published' },
    )
    const files = ['a/a.ts', 'b/b.ts', 'c/c.ts'].map((path) => join(root, path))

    function check(api) {
      const { projects, findings } = groupByProject({ api, root, files })
      return { projects, findings, ignored: checkResults({ api, compiler, root, projects }) }
    }

    const plain = new API()
    const expected = check(plain)
    plain.close()
    expect(expected.ignored.map(({ file, line }) => ({ file, line }))).toEqual([
      { file: 'c/c.ts', line: 3 },
    ])

    const api = new API()
    const opened = []
    const recording = {
      createSnapshot(params) {
        const snapshot = api.createSnapshot(params)
        opened.push({ projects: params.openProjects, snapshot })
        return snapshot
      },
    }
    expect(check(shareSnapshots(recording))).toEqual(expected)
    expect(opened.map(({ projects }) => projects)).toEqual(
      ['a/tsconfig.json', 'b/tsconfig.json', 'c/tsconfig.json', 'c/sub.json'].map((path) => [
        join(root, path),
      ]),
    )
    api.close()
    expect(opened.every(({ snapshot }) => snapshot.isDisposed())).toBe(true)
  },
)
