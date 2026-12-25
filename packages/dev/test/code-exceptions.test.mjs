import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { applyExceptions } from '../code/exceptions.mjs'
import { runOxlint } from '../code/oxlint.mjs'
import { project, temporaryFolder } from './project.mjs'

const FLOATING = 'typescript/no-floating-promises'
const MISUSED = 'typescript/no-misused-promises'
const SWITCH = 'typescript/switch-exhaustiveness-check'
const IGNORED = 'ignored-result'

const WAIT =
  'wait for it with await, handle the error, or use void if the function handles its own errors'
const UNNEEDED = 'no longer needed, remove it'
const REASON = 'add a reason after --'
const NAME = 'name the rule'
const ALLOW_FORM = 'write // kigu-allow <ignored-result|unchecked-input>: <reason>'
const INPUT = 'unchecked-input'
const ALLOW_INPUT = '// kigu-allow unchecked-input: written by this function'
const BOTH = [IGNORED, INPUT]
const form = (rule) => `write // oxlint-disable-next-line ${rule} -- <reason>`

const NEXT_LINE = '// oxlint-disable-next-line'
const ALLOW = '// kigu-allow ignored-result: fired on purpose'
const VALID = `${NEXT_LINE} ${FLOATING} -- fired on purpose`

const exception = (line, message, file = 'a.ts') => ({ file, line, rule: 'exception', message })
const ignored = (line, file = 'a.ts') => ({ file, line, rule: IGNORED, message: 'ignored' })
const unusedAt = (line, file = 'a.ts') => ({ file, line })
const unchecked = (line, file = 'a.ts') => ({ file, line, rule: INPUT, message: 'unchecked' })
const lines = (...parts) => `${parts.join('\n')}\n`

function apply(source, { findings = [], unused = [], rules = [IGNORED], path = 'a.ts' } = {}) {
  const root = project({ [path]: source })
  return applyExceptions({ root, files: [join(root, path)], findings, unused, rules })
}

describe('oxlint comments', () => {
  test.each([FLOATING, MISUSED, SWITCH])('accepts %s with a reason', (rule) => {
    expect(apply(lines(`${NEXT_LINE} ${rule} -- why`, 'load()'))).toEqual([])
  })

  test('reports an accepted comment that oxlint does not need', () => {
    expect(apply(lines('', VALID, 'load()'), { unused: [unusedAt(2)] })).toEqual([
      exception(2, UNNEEDED),
    ])
  })

  test.each(['', ' --', ' --   '])('asks for a reason after "%s"', (end) => {
    expect(apply(lines(`${NEXT_LINE} ${FLOATING}${end}`, 'load()'))).toEqual([exception(1, REASON)])
  })

  test.each([
    [`// eslint-disable-next-line ${FLOATING} -- why`, FLOATING],
    [`/* oxlint-disable-next-line ${FLOATING} -- why */`, FLOATING],
    [`/*\n oxlint-disable-next-line ${FLOATING} -- why\n */`, FLOATING],
    [`/** eslint-disable ${MISUSED} -- why */`, MISUSED],
    [`/* oxlint-disable ${SWITCH} */`, SWITCH],
    [`// oxlint-disable ${FLOATING} -- why`, FLOATING],
    [`// oxlint-disable-line ${FLOATING} -- why`, FLOATING],
    ['// oxlint-disable-next-line @typescript-eslint/no-floating-promises -- why', FLOATING],
    ['// oxlint-disable-next-line no-floating-promises -- why', FLOATING],
    ['// oxlint-disable-next-line foo/no-misused-promises -- why', MISUSED],
    [`${NEXT_LINE} ${FLOATING}, ${MISUSED} -- why`, FLOATING],
    [`${NEXT_LINE} no-console, ${SWITCH} -- why`, SWITCH],
    [`${NEXT_LINE} ${FLOATING} because it is fine`, FLOATING],
    [`${NEXT_LINE} ${FLOATING}--why`, FLOATING],
    [`${NEXT_LINE} ${FLOATING} --why`, FLOATING],
    [`${NEXT_LINE}${FLOATING} -- why`, FLOATING],
    [`//\u00a0oxlint-disable-next-line ${FLOATING}--why`, FLOATING],
  ])('rejects the form of %s once, also when unused', (comment, rule) => {
    const source = lines(comment, 'load()')
    const unused = comment
      .split('\n')
      .flatMap((_, index) => [unusedAt(index + 1), unusedAt(index + 1)])
    expect(apply(source)).toEqual([exception(1, form(rule))])
    expect(apply(source, { unused })).toEqual([exception(1, form(rule))])
  })

  test.each([
    `${NEXT_LINE} -- why`,
    NEXT_LINE,
    '// oxlint-disable',
    '/* eslint-disable */',
    '// eslint-disable-line -- why',
  ])('asks %s to name the rule', (comment) => {
    expect(apply(lines(comment, 'load()'), { unused: [unusedAt(1)] })).toEqual([exception(1, NAME)])
  })

  test.each([
    `${NEXT_LINE} no-console`,
    '/* eslint-disable no-console, react/no-danger */',
    `${NEXT_LINE} no-console -- instead of ${FLOATING}`,
    `// oxlint-enable ${FLOATING}`,
    '/* eslint-enable */',
  ])('leaves %s alone', (comment) => {
    expect(apply(lines(comment, 'load()'))).toEqual([])
  })

  test.each([
    '/* eslint-disable - text */',
    '/* eslint-disable -\ttext */',
    '/*\n oxlint-disable\n - text */',
    '/* eslint-disable - */',
    '/* eslint-disable - - text */',
    `/* eslint-disable - ${FLOATING} */`,
    `${NEXT_LINE} - text`,
    `${NEXT_LINE} --- text`,
    `${NEXT_LINE} , -- why`,
  ])('asks %j to name the rule, because it disables everything', (comment) => {
    expect(apply(lines(comment, 'load()'))).toEqual([exception(1, NAME)])
  })

  test('misses no comment that hides a problem from oxlint', async () => {
    const texts = ['', '- text', '-text', '- - text', '-', ',', ', - text', '--- text', ': text']
    texts.push('\u00a0- text', '\u2003-\u2003text', '\u0085-\u0085text', '\ufeff- text', '\v- text')
    for (const end of [
      '',
      ' - text',
      '- text',
      ' -text',
      ',- text',
      '-- text',
      ', text',
      ' text',
    ]) {
      texts.push(`${FLOATING}${end}`, `no-console${end}`)
    }
    texts.push(`- ${FLOATING}`, `, ${FLOATING}`, `no-console,${FLOATING}`, `@${FLOATING}`)
    const comments = texts.flatMap((text) => [
      `/* eslint-disable ${text} */`,
      `/* oxlint-disable\n${text}\n*/`,
      `// eslint-disable ${text}`,
      `// oxlint-disable-next-line ${text}`,
    ])
    const names = comments.map((_, index) => `src/${String(index).padStart(3, '0')}.ts`)
    const root = project({
      'package.json': '{"type":"module"}',
      'tsconfig.json': '{"compilerOptions":{"types":[],"module":"nodenext"},"include":["src"]}',
      ...Object.fromEntries(
        names.map((name, index) => [
          name,
          lines('export {}', 'declare function load(): Promise<void>', comments[index], 'load()'),
        ]),
      ),
    })
    const files = names.map((name) => join(root, name))
    const { findings } = await runOxlint({ root, files })
    const judged = applyExceptions({ root, files, findings, unused: [], rules: [IGNORED] })
    const silent = comments.filter((_, index) => !judged.some(({ file }) => file === names[index]))
    expect(findings.length).toBeGreaterThan(20)
    expect(findings.length).toBeLessThan(comments.length - 20)
    expect(silent).toEqual([])
  })

  test('leaves unused comments of other rules alone, on any of their lines', () => {
    const source = lines('/* oxlint-disable-next-line', ' no-console,', ' no-debugger */', 'a()')
    expect(apply(source, { unused: [unusedAt(1), unusedAt(2), unusedAt(3)] })).toEqual([])
  })

  test('reports an unused comment that it did not find', () => {
    const source = lines('// plain', 'load()', `${NEXT_LINE} no-console`)
    expect(apply(source, { unused: [unusedAt(1), unusedAt(1)] })).toEqual([exception(1, UNNEEDED)])
    expect(apply('load()\n', { unused: [unusedAt(1)] })).toEqual([exception(1, UNNEEDED)])
  })
})

describe('kigu-allow', () => {
  test('removes the ignored results of the next line only', () => {
    const other = { file: 'a.ts', line: 2, rule: FLOATING, message: 'floating' }
    const findings = [ignored(3), ignored(2), other, ignored(2), ignored(2, 'b.ts')]
    expect(apply(lines(ALLOW, 'a(), b()', 'c()'), { findings })).toEqual([
      ignored(3),
      other,
      ignored(2, 'b.ts'),
    ])
  })

  test('is no longer needed without an ignored result on the next line', () => {
    const findings = [ignored(3)]
    expect(apply(lines(ALLOW, '', 'a()'), { findings })).toEqual([
      ignored(3),
      exception(1, UNNEEDED),
    ])
  })

  test('is needed only once for one line', () => {
    expect(apply(lines(ALLOW, ALLOW, 'a()'), { findings: [ignored(3)] })).toEqual([
      exception(2, UNNEEDED),
    ])
  })

  test('does not skip a line that has code and a comment', () => {
    const source = lines(ALLOW, `a() ${NEXT_LINE} no-console`, 'b()')
    expect(apply(source, { findings: [ignored(3)] })).toEqual([ignored(3), exception(1, UNNEEDED)])
  })

  test('accepts kigu-allow unchecked-input with a reason', () => {
    const findings = [unchecked(2)]
    expect(apply(lines(ALLOW_INPUT, 'a()'), { findings, rules: BOTH })).toEqual([])
  })

  test('an exception covers only its own rule', () => {
    expect(apply(lines(ALLOW, 'a()'), { findings: [unchecked(2)], rules: BOTH })).toEqual([
      unchecked(2),
      exception(1, UNNEEDED),
    ])
    expect(apply(lines(ALLOW_INPUT, 'a()'), { findings: [ignored(2)], rules: BOTH })).toEqual([
      ignored(2),
      exception(1, UNNEEDED),
    ])
  })

  test('two exceptions above one line cover one rule each', () => {
    const findings = [ignored(3), unchecked(3)]
    for (const comments of [
      [ALLOW, ALLOW_INPUT],
      [ALLOW_INPUT, ALLOW],
    ]) {
      expect(apply(lines(...comments, 'a()'), { findings, rules: BOTH })).toEqual([])
    }
  })

  test('does not call an unchecked-input exception unneeded while the rule is off', () => {
    expect(apply(lines(ALLOW_INPUT, 'a()'), { rules: [IGNORED] })).toEqual([])
    expect(apply(lines(ALLOW_INPUT, 'a()'))).toEqual([])
  })

  test('calls an unneeded unchecked-input exception unneeded when the rule is on', () => {
    expect(apply(lines(ALLOW_INPUT, 'a()'), { rules: BOTH })).toEqual([exception(1, UNNEEDED)])
  })

  test('asks for a reason of an unchecked-input exception while the rule is off', () => {
    expect(apply(lines('// kigu-allow unchecked-input:', 'a()'), { rules: [IGNORED] })).toEqual([
      exception(1, ALLOW_FORM),
    ])
  })

  test('rejects an unknown rule name', () => {
    expect(apply(lines('// kigu-allow unchecked-output: why', 'a()'), { rules: BOTH })).toEqual([
      exception(1, ALLOW_FORM),
    ])
  })

  test.each([
    '// kigu-allow ignored-result:',
    '// kigu-allow ignored-result why',
    '// kigu-allow: why',
    '// kigu-allow no-floating-promises: why',
    '//kigu-allow ignored-result: why',
    '/* kigu-allow ignored-result: why */',
    '/// kigu-allow ignored-result: why',
  ])('rejects %s', (comment) => {
    expect(apply(lines(comment, 'a()'), { findings: [ignored(2)] })).toEqual([
      ignored(2),
      exception(1, ALLOW_FORM),
    ])
  })
})

const INVISIBLE = [
  '\u200b',
  '\u2060',
  '\u00ad',
  '\u3164',
  '\u2800',
  '\ufe0f',
  '\u202e',
  '\u0301',
  '\u{e0041}',
]

describe.each(INVISIBLE.map((text) => [text.codePointAt(0).toString(16), text]))(
  'U+%s is not a reason',
  (_code, text) => {
    test('alone', () => {
      expect(apply(lines(`${NEXT_LINE} ${FLOATING} -- ${text}`))).toEqual([exception(1, REASON)])
      expect(
        apply(lines(`// kigu-allow ignored-result: ${text}`, 'a()'), { findings: [ignored(2)] }),
      ).toEqual([ignored(2), exception(1, ALLOW_FORM)])
    })

    test('but may stand in one', () => {
      const source = lines(`// kigu-allow ignored-result: ${text}wichtig`, `${VALID}${text}`, 'a()')
      expect(apply(source, { findings: [ignored(3)] })).toEqual([])
    })
  },
)

test('accepts a reason in any script', () => {
  for (const reason of ['理由', 'причина', 'سبب', '#42']) {
    expect(apply(lines(`${NEXT_LINE} ${FLOATING} -- ${reason}`, 'load()'))).toEqual([])
  }
})

describe.each([
  ['U+2028', '\u2028'],
  ['U+2029', '\u2029'],
  ['a carriage return without a line feed', '\r'],
])('%s in a file with an exception', (name, character) => {
  const message = `remove ${name} from this file, it shifts the line numbers`

  test('is reported, and covers nothing', () => {
    const source = lines('a()', ALLOW, `b("${character}")`, `c()${character}`)
    expect(apply(source, { findings: [ignored(3)] })).toEqual([ignored(3), exception(3, message)])
    expect(apply(lines(VALID, `load()${character};`))).toEqual([exception(2, message)])
    expect(apply(`${character}${NEXT_LINE} - text\n`)).toEqual([exception(1, message)])
  })

  test('is left alone without one of our comments', () => {
    const source = lines(`${NEXT_LINE} no-console`, `a()${character};`)
    expect(apply(source)).toEqual([])
  })
})

test('both comments work on one statement, kigu-allow first', () => {
  const source = lines(ALLOW, VALID, 'load()')
  expect(apply(source, { findings: [ignored(3)] })).toEqual([])
})

test('line numbers survive accents, emoji and Windows line endings', () => {
  const source = [
    "const a = 'é à 😀 👨‍👩‍👧'",
    '/* ü 🎉',
    '   ü */',
    ALLOW,
    'load()',
    `${NEXT_LINE} ${FLOATING}`,
    'load()',
  ].join('\r\n')
  expect(apply(source, { findings: [ignored(5)] })).toEqual([exception(6, REASON)])
})

test('reports an unused comment of a file that was not given', () => {
  const unused = [unusedAt(3, 'b.ts'), unusedAt(3, 'b.ts')]
  expect(apply('a()\n', { unused })).toEqual([exception(3, UNNEEDED, 'b.ts')])
})

test('text that looks like a directive in a string is not one', () => {
  const source = lines(
    `const a = '${NEXT_LINE}'`,
    'const b = `',
    '// kigu-allow nothing',
    '\u0024{a} /* eslint-disable */',
    '`',
    'const c = <p>// oxlint-disable</p>',
    'const d = /\\/\\/ kigu-allow/',
  )
  expect(apply(source, { path: 'a.tsx' })).toEqual([])
})

test('passes findings through and adds its own in the order of files and lines', () => {
  const root = project({
    'src/b.ts': lines(NEXT_LINE),
    'src/a.ts': lines('', NEXT_LINE, `${NEXT_LINE} ${FLOATING}`),
    'src/c.ts': 'a()\n',
  })
  const files = ['src/b.ts', 'src/a.ts', 'src/c.ts'].map((path) => join(root, path))
  const findings = [ignored(9, 'src/c.ts'), ignored(1, 'src/b.ts'), ignored(1, 'tsconfig.json')]
  expect(applyExceptions({ root, files, findings, unused: [], rules: [IGNORED] })).toEqual([
    ...findings,
    exception(2, NAME, 'src/a.ts'),
    exception(3, REASON, 'src/a.ts'),
    exception(1, NAME, 'src/b.ts'),
  ])
})

test('calls no comment unneeded in a file that was not checked', () => {
  const root = project({
    'a.ts': lines(ALLOW, 'a()', '// kigu-allow', VALID, 'a()'),
    'b.ts': lines(ALLOW, 'b()', VALID, 'b()'),
  })
  const files = [join(root, 'a.ts'), join(root, 'b.ts')]
  const unused = [unusedAt(4), unusedAt(3, 'b.ts')]
  expect(
    applyExceptions({ root, files, checked: [files[1]], findings: [], unused, rules: [IGNORED] }),
  ).toEqual([
    exception(3, ALLOW_FORM),
    exception(1, UNNEEDED, 'b.ts'),
    exception(3, UNNEEDED, 'b.ts'),
  ])
})

test('names files from a root that is a symbolic link', () => {
  const real = project({ 'src/a.ts': lines(ALLOW, 'a()') })
  const root = join(temporaryFolder(), 'linked')
  symlinkSync(real, root, 'dir')
  const files = [join(real, 'src/a.ts')]
  const findings = [ignored(2, 'src/a.ts')]
  expect(applyExceptions({ root, files, findings, unused: [], rules: [IGNORED] })).toEqual([])
})

test('applies to what oxlint reports', async () => {
  const source = lines(
    'declare function load(): Promise<void>',
    VALID,
    'load()',
    VALID,
    'export const a = 1',
    `${NEXT_LINE} ${FLOATING}, ${MISUSED} -- why`,
    'load()',
    `${NEXT_LINE} no-console`,
    'export const b = 1',
    '/* oxlint-disable-next-line',
    ` ${FLOATING},`,
    ' no-console -- why */',
    'load()',
    `${NEXT_LINE} ${FLOATING} because it is fine`,
    'export const c = 1',
    ALLOW,
    VALID,
    'load()',
    'load()',
  )
  const root = project({
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, module: 'nodenext', types: [] },
      include: ['src'],
    }),
    'src/a.ts': source,
  })
  const files = [join(root, 'src/a.ts')]
  const { findings, unused } = await runOxlint({ root, files })
  const all = [...findings, ignored(18, 'src/a.ts')]
  expect(applyExceptions({ root, files, findings: all, unused, rules: [IGNORED] })).toEqual([
    { file: 'src/a.ts', line: 19, rule: FLOATING, message: WAIT },
    exception(4, UNNEEDED, 'src/a.ts'),
    exception(6, form(FLOATING), 'src/a.ts'),
    exception(10, form(FLOATING), 'src/a.ts'),
    exception(14, form(FLOATING), 'src/a.ts'),
  ])
})

test('matches the lines of oxlint after emoji and Windows line endings', async () => {
  const source = [
    'declare function load(): Promise<void>',
    "export const a = 'é 😀 👨‍👩‍👧'",
    '/* ü 🎉',
    '   ü */',
    VALID,
    'export const b = 1',
    VALID,
    'load()',
  ].join('\r\n')
  const root = project({
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, module: 'nodenext', types: [] },
      include: ['src'],
    }),
    'src/a.ts': source,
  })
  const files = [join(root, 'src/a.ts')]
  const { findings, unused } = await runOxlint({ root, files })
  expect(applyExceptions({ root, files, findings, unused, rules: [IGNORED] })).toEqual([
    exception(5, UNNEEDED, 'src/a.ts'),
  ])
})

describe('JSX attribute strings', () => {
  const after = (start) => lines(...start, 'load()')
  const cases = {
    'a string over two lines before a line comment': lines(
      'const a = <a className="a',
      '  b" />; load() // oxlint-disable-line',
    ),
    'a string over two lines before a block comment': after([
      'const a = <div title="first',
      ' second" /* oxlint-disable */ />',
    ]),
    'a single quoted string over two lines': after([
      "const a = <div title='first",
      " second' /* oxlint-disable */ />",
    ]),
    'a backslash at the end': after(['const a = <div title="\\" /* oxlint-disable */ />']),
    'a backslash before a backtick': after([
      'const a = <div title="\\" data-x="`" />',
      '/* oxlint-disable */',
    ]),
    'nested JSX': after(['const a = <p><div title="\\" /* oxlint-disable */ />text</p>']),
    'JSX in braces': after([
      'const a = <p>{[1].map(() => <div key="\\" /* oxlint-disable */ />)}</p>',
    ]),
    'JSX in an attribute': after([
      'const a = <p title={<b id="\\" />} lang="\\" /* oxlint-disable */ />',
    ]),
  }

  test.each(Object.entries(cases))('hide no directive: %s', async (_name, source) => {
    const root = project({
      'package.json': JSON.stringify({ type: 'module' }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, module: 'nodenext', jsx: 'preserve', types: [] },
        include: ['src'],
      }),
      'src/jsx.d.ts': lines(
        'declare namespace JSX {',
        '  interface IntrinsicElements {',
        '    [name: string]: unknown',
        '  }',
        '}',
        'declare function load(): Promise<void>',
      ),
      'src/a.tsx': source,
    })
    const files = [join(root, 'src/a.tsx')]
    const { findings, unused } = await runOxlint({ root, files })
    expect(findings).toEqual([])
    const line = source.split('\n').findIndex((text) => text.includes('-disable')) + 1
    expect(applyExceptions({ root, files, findings, unused, rules: [IGNORED] })).toEqual([
      exception(line, NAME, 'src/a.tsx'),
    ])
  })
})

describe('U+0085 is white space, as for oxlint', () => {
  const Nel = '\u0085'

  test.each([
    `//${Nel}oxlint-disable-next-line ${FLOATING} because`,
    `// oxlint-disable-next-line${Nel}${FLOATING} because`,
    `// oxlint-disable-next-line ${FLOATING}${Nel}because`,
    `/*${Nel}oxlint-disable-next-line ${FLOATING} */`,
  ])('in a comment of the wrong form %#', (comment) => {
    expect(apply(lines(comment, 'load()'))).toEqual([exception(1, form(FLOATING))])
  })

  test('before a missing name and a missing reason', () => {
    const source = lines(
      `//${Nel}oxlint-disable-next-line${Nel}`,
      `${NEXT_LINE} ${FLOATING} --${Nel}`,
    )
    expect(apply(source)).toEqual([exception(1, NAME), exception(2, REASON)])
  })

  test('in an accepted comment', () => {
    const source = lines(`//${Nel}oxlint-disable-next-line${Nel}${FLOATING} -- why`, 'load()')
    expect(apply(source)).toEqual([])
  })

  test('is not a reason for kigu-allow', () => {
    expect(apply(lines(`// kigu-allow ignored-result: ${Nel}`, 'a()'))).toEqual([
      exception(1, ALLOW_FORM),
    ])
  })
})
