import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'needs-you',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const DIR = '/tmp/orchestrator.abc123'
const CREATE = 'dir=$(mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"); echo "$dir"'
const FILES: Record<string, string> = {
  [`${DIR}/order`]: 'review\nui\n',
  [`${DIR}/review.md`]: '# APIレビュー\n',
  [`${DIR}/review.status`]: '判断待ち\nセキュリティを含めるか\n',
  [`${DIR}/ui.md`]: '# ログイン画面\n',
  [`${DIR}/ui.status`]:
    '判断待ち\nD-12：再認証の要否\t決済の前に求めるか。推奨: 求める\nD-13：文言\n',
  [`${DIR}/ui.block`]: 'block:ui\n',
}

test('判断がなくても、作業中のタスクがあれば1行出す', async ($, on) => {
  const files: Record<string, string> = {
    [`${DIR}/order`]: 'a\nb\n',
    [`${DIR}/a.md`]: '# A\n',
    [`${DIR}/a.status`]: '実装中\n',
    [`${DIR}/b.md`]: '# B\n',
    [`${DIR}/b.result`]: 'https://example.com/pr/1\n',
  }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.call', () => ({ result: { stdout: DIR } }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(DIR.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: CREATE })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /判断待ちなし/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /作業中/ }))?.text).toBe(
    '1タスク作業中',
  )
  expect((await ui.find({ type: 'Text', text: /完了/ }))?.text).toBe('1完了')
  await ui.unmount()
})

test('作業用フォルダが消えたら、帯を消す', async ($, on) => {
  let gone = false
  let stdout = DIR
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.call', () => ({ result: { stdout } }))
  on('fs.list', () => {
    if (gone) throw new Error('ENOENT')
    return {
      value: Object.keys(FILES).map(path => ({
        name: path.slice(DIR.length + 1),
        kind: 'file',
        size: 1,
        mtimeMs: 0,
        isLink: false,
      })),
    }
  })
  on('fs.read', (_, e) => ({ value: FILES[e.path] ?? '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: CREATE })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeDefined()

  gone = true
  stdout = '/tmp/orchestrator.zzz999'
  await $.tool.call({ tool: 'Bash', command: CREATE })
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})

test('判断をタスクの順に描き、タスクを押すとまとめて答える下書きが入る', async ($, on) => {
  const filled: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.call', () => ({ result: { stdout: DIR } }))
  on('fs.list', () => ({
    value: Object.keys(FILES).map(path => ({
      name: path.slice(DIR.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: FILES[e.path] ?? '' }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: CREATE })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /3件/ }))?.text).toContain('3件')
    expect(await ui.find({ type: 'Button', text: /D-13/ })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /推奨: 求める/ })).toBeUndefined()
  await ui.press({ key: 'toggle\nui\nD-12：再認証の要否' })
  expect(
    (await ui.find({ type: 'Text', text: /推奨: 求める/ }))?.text,
  ).toBe('決済の前に求めるか。推奨: 求める')
  await ui.press({ key: 'task\nui' })
  expect(filled).toEqual([
    '/answer ui\n- D-12：再認証の要否 → \n- D-13：文言 → ',
  ])
  await ui.unmount()
})

test('オーケストレータの判断を先頭に出し、答えをこのセッションに送る', async ($, on) => {
  const files: Record<string, string> = {
    ...FILES,
    [`${DIR}/decisions`]: 'マージの順番\tapi を先に入れると ui の CI が通る\n',
  }
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.call', () => ({ result: { stdout: DIR } }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(DIR.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })
  on('ui.toast', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: CREATE })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const groups = await ui.findAll({ type: 'Text', text: /オーケストレータ|APIレビュー/ })
  expect(groups.map(g => g.text)).toEqual(['オーケストレータ', 'APIレビュー'])
  await ui.unmount()

  const ran = await $.command.run({
    command: 'answer',
    args: '1 api を先に',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })
  expect(ran.text).toContain('orchestrator に送りました')
  expect(submitted).toEqual([])
  await clock.advance(3000)
  expect(submitted).toEqual(['判断への答え: 「マージの順番」→ api を先に'])
})

test('ほかのコマンドの出力に出た作業用フォルダは見に行かない', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.call', () => ({ result: { stdout: DIR } }))
  on('fs.list', () => ({
    value: Object.keys(FILES).map(path => ({
      name: path.slice(DIR.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: FILES[e.path] ?? '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: `ls ${DIR}` })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})
