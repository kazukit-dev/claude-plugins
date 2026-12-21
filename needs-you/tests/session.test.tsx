import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'needs-you',
  component: 'AbovePrompt',
  surface: 'terminal',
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

const TOOL = 'mcp__needs-you__set_decisions'
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const answer = (args: string) =>
  ({
    command: 'answer',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  }) as const

test('orchestrator を使わないセッションの判断を帯に出し、答えると消えてこのセッションに届く', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()

  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'DB の種類', context: '推奨: SQLite' },
      { waiting: '公開範囲', context: '推奨: 社内だけ' },
    ],
  })
  expect((await ui.find({ type: 'Text', text: /件$/ }))?.text).toBe('2件')

  const ran = await $.command.run(answer('L2 社内だけ'))
  expect(ran.text).toContain('このセッション に送ります')
  expect(await ui.find({ type: 'Button', text: /公開範囲/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', text: /DB の種類/ })).toBeDefined()
  await clock.advance(3000)
  expect(submitted).toEqual(['判断への答え: 「公開範囲」→ 社内だけ'])
  await ui.unmount()
})

test('帯からまとめて答える下書きを、そのまま /answer で送れる', async ($, on) => {
  const filled: string[] = []
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'DB の種類', context: '' },
      { waiting: '公開範囲', context: '' },
    ],
  })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'task\nこのセッション' })
  expect(filled).toEqual([
    '/answer このセッション\n- DB の種類 → \n- 公開範囲 → ',
  ])

  await $.command.run(
    answer('このセッション\n- DB の種類 → SQLite\n- 公開範囲 → 社内だけ'),
  )
  await clock.advance(3000)
  expect(submitted).toEqual([
    '判断への答え: 「DB の種類」→ SQLite / 「公開範囲」→ 社内だけ',
  ])
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})

test('空の一覧を渡すと帯を消す', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeDefined()

  const cleared = await $.tool.call({ tool: TOOL, decisions: [] })
  expect(cleared.result).toBe('帯を空にした')
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})

test('サブエージェントからの呼び出しは断り、親の一覧を変えない', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  const refused = await $.tool.call({
    tool: TOOL,
    decisions: [],
    agentId: 'sub',
  })
  expect(refused.deny).toContain('サブエージェント')

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button', text: /DB の種類/ })).toBeDefined()
  await ui.unmount()
})

test('形の違う一覧は理由を返して断る', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  const refused = await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類' }],
  })
  expect(refused.deny).toContain('{ waiting, context } の配列')
})

test('空の判断は理由を返して断り、前の一覧を残す', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  const refused = await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: ' \n ', context: '推奨: SQLite' }],
  })
  expect(refused.deny).toContain('waiting が空')

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button', text: /DB の種類/ })).toBeDefined()
  await ui.unmount()
})

test('空白の違いしかない判断が並んでいたら、区別できる文に直すよう断る', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  const refused = await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'DB の種類', context: '本番' },
      { waiting: ' DB  の種類\n', context: '検証' },
    ],
  })
  expect(refused.deny).toContain('「DB の種類」が複数ある')
  expect(refused.deny).toContain('区別できる文')

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})

test('オーケストレータとワーカーの判断の番号を変えず、その後ろに並べる', async ($, on) => {
  const dir = '/tmp/orchestrator.abc123'
  const files: Record<string, string> = {
    [`${dir}/order`]: 'ui\n',
    [`${dir}/decisions`]: 'マージの順番\n',
    [`${dir}/ui.md`]: '# ログイン画面\n',
    [`${dir}/ui.status`]: '判断待ち\n文言\n',
  }
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('tool.call', () => ({ result: { stdout: dir } }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(dir.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '推奨: SQLite' }],
  })
  await $.tool.call({
    tool: 'Bash',
    command: 'mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"',
  })

  const ui = await $.ui.mount(BAND)
  const rows = await ui.findAll({
    type: 'Button',
    text: /マージの順番|文言|DB の種類/,
  })
  expect(rows.map(r => r.text.trim().replace(/\s+/g, ' '))).toEqual([
    '1 マージの順番',
    '2 文言',
    'L1 DB の種類',
  ])

  await ui.press({ key: 'toggle\nこのセッション\nDB の種類' })
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /推奨: SQLite/ })).toBeDefined()
  await ui.unmount()
})

test('タスク数は orchestrator の判断だけから数え、なければ出さない', async ($, on) => {
  const dir = '/tmp/orchestrator.abc123'
  const files: Record<string, string> = {
    [`${dir}/order`]: 'ui\n',
    [`${dir}/ui.status`]: '判断待ち\n文言\n',
  }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('tool.call', () => ({ result: { stdout: dir } }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(dir.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /件$/ }))?.text).toBe('1件')
  expect(await ui.find({ type: 'Text', text: /タスク/ })).toBeUndefined()

  await $.tool.call({
    tool: 'Bash',
    command: 'mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"',
  })
  expect((await ui.find({ type: 'Text', text: /件$/ }))?.text).toBe('2件')
  expect((await ui.find({ type: 'Text', text: /タスク$/ }))?.text).toBe(
    '1タスク',
  )
  await ui.unmount()
})

test('orchestrator の判断が8件を超えても、このセッションの判断を8件まで出す', async ($, on) => {
  const dir = '/tmp/orchestrator.abc123'
  const files: Record<string, string> = {
    [`${dir}/order`]: 'ui\n',
    [`${dir}/ui.status`]: `判断待ち\n${Array.from({ length: 10 }, (_, i) => `画面${i + 1}`).join('\n')}\n`,
  }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('tool.call', () => ({ result: { stdout: dir } }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(dir.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))

  await $.session.start(START)
  await $.tool.call({
    tool: 'Bash',
    command: 'mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"',
  })
  await $.tool.call({
    tool: TOOL,
    decisions: Array.from({ length: 9 }, (_, i) => ({
      waiting: `設計${i + 1}`,
      context: '',
    })),
  })

  const ui = await $.ui.mount(BAND)
  expect(await ui.findAll({ type: 'Button', text: /画面/ })).toHaveLength(8)
  expect(await ui.findAll({ type: 'Button', text: /設計/ })).toHaveLength(8)
  expect((await ui.find({ type: 'Text', text: /ほか/ }))?.text).toBe(
    '… ほか 3件',
  )
  await ui.unmount()
})

test('番号の答えはワーカーに、ID の答えはこのセッションに届く', async ($, on) => {
  const dir = '/tmp/orchestrator.abc123'
  const files: Record<string, string> = {
    [`${dir}/order`]: 'ui\n',
    [`${dir}/decisions`]: 'マージの順番\n',
    [`${dir}/ui.status`]: '判断待ち\n文言\n',
    [`${dir}/ui.block`]: 'block:ui\n',
  }
  const sent: (readonly string[])[] = []
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('tool.call', () => ({ result: { stdout: dir } }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(dir.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('process.run', (_, e) => {
    sent.push(e.argv)

    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  await $.tool.call({
    tool: 'Bash',
    command: 'mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"',
  })

  const toWorker = $.command.run(answer('2 短くする'))
  await clock.settle()
  await clock.advance(1000)
  expect((await toWorker).text).toContain('ui に送りました')
  expect(sent).toEqual([
    ['rex', 'send', '-b', 'block:ui', '判断への答え: 「文言」→ 短くする'],
    ['rex', 'send', '-b', 'block:ui', '\r'],
  ])
  await clock.advance(3000)
  expect(submitted).toEqual([])

  await $.command.run(answer('L1 SQLite'))
  await clock.advance(3000)
  expect(submitted).toEqual(['判断への答え: 「DB の種類」→ SQLite'])
  expect(sent).toHaveLength(2)
})

test('続けて答えても ID はずれず、一覧を渡し直しても変わらない', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'A', context: '' },
      { waiting: 'B', context: '' },
      { waiting: 'C', context: '' },
    ],
  })
  await $.command.run(answer('L1 a'))
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'C', context: '' },
      { waiting: 'B', context: '' },
    ],
  })
  await $.command.run(answer('L2 b'))
  await clock.advance(3000)
  expect(submitted).toEqual(['判断への答え: 「A」→ a / 「B」→ b'])
})

test('答えの送信が拒まれたら同じ ID で帯に戻し、答え直せる', async ($, on) => {
  let isAccepted = false
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) =>
    isAccepted ? { text: e.text } : { drop: '試験用の拒否' },
  )

  await $.session.start(START)
  await $.tool.call({ tool: TOOL, decisions: [{ waiting: 'A', context: '' }] })
  await $.command.run(answer('L1 a'))
  await clock.advance(3000)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button', text: /L1\s+A/ })).toBeDefined()

  isAccepted = true
  await $.command.run(answer('L1 a'))
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /判断待ち/ })).toBeUndefined()
  await ui.unmount()
})

test('答えを送っているあいだに一覧を渡し直しても、答えた判断は帯に戻らず、二度送らない', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', async (_, e) => {
    submitted.push(e.text)
    await clock.sleep(10000)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({ tool: TOOL, decisions: [{ waiting: 'A', context: '' }] })
  await $.command.run(answer('L1 a'))
  await clock.advance(3000)
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'A', context: '' },
      { waiting: 'B', context: '' },
    ],
  })

  const ui = await $.ui.mount(BAND)
  const rows = await ui.findAll({ type: 'Button', text: /L\d/ })
  expect(rows.map(r => r.text.trim().replace(/\s+/g, ' '))).toEqual(['L2 B'])
  await clock.advance(15000)
  expect(submitted).toEqual(['判断への答え: 「A」→ a'])
  await ui.unmount()
})

test('判断の文に → が入っていても、まとめて書いた答えを正しい判断に付ける', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'REST', context: '' },
      { waiting: 'REST → GraphQL に移行するか', context: '' },
    ],
  })
  await $.command.run(
    answer(
      'このセッション\n- REST → 残す\n- REST → GraphQL に移行するか → しない',
    ),
  )
  await clock.advance(3000)
  expect(submitted).toEqual([
    '判断への答え: 「REST」→ 残す / 「REST → GraphQL に移行するか」→ しない',
  ])
})

test('ID で答えるとき、2行目以降も答えとして届く', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  await $.command.run(answer('L1 SQLite\n\n理由: 運用が楽'))
  await clock.advance(3000)
  expect(submitted).toEqual([
    '判断への答え: 「DB の種類」→ SQLite\n\n理由: 運用が楽',
  ])
})

test('まとめて答えるとき、判断に一致しない行は直前の答えの続きになる', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [
      { waiting: 'DB の種類', context: '' },
      { waiting: '公開範囲', context: '' },
    ],
  })
  await $.command.run(
    answer(
      'このセッション\n- DB の種類 → SQLite\n  - 運用が楽\n- 公開範囲 →\n社内だけ',
    ),
  )
  await clock.advance(3000)
  expect(submitted).toEqual([
    '判断への答え: 「DB の種類」→ SQLite\n  - 運用が楽 / 「公開範囲」→ 社内だけ',
  ])
})

test('一覧から消えた判断への答えは送らずに知らせ、残りの答えは送る', async ($, on) => {
  const submitted: string[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: TOOL,
    decisions: [{ waiting: 'DB の種類', context: '' }],
  })
  const ran = await $.command.run(
    answer(
      'このセッション\n- DB の種類 → SQLite\n- 公開範囲 → 社内だけ\n期限は金曜\n- 公開日 → ',
    ),
  )
  expect(ran.text).toContain('このセッション に送ります')
  expect(ran.text).toContain(
    '次の答えは送っていません: - 公開範囲 → 社内だけ\n期限は金曜',
  )
  expect(ran.text).not.toContain('公開日')
  await clock.advance(3000)
  expect(submitted).toEqual(['判断への答え: 「DB の種類」→ SQLite'])
})

test('下書き中に判断がすべて消えていたら、書いた答えを送っていないと知らせる', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))

  await $.session.start(START)
  const ran = await $.command.run(
    answer('このセッション\n- 公開範囲 → 社内だけ'),
  )
  expect(ran.text).toBe('次の答えは送っていません: - 公開範囲 → 社内だけ')
})

test('複数行の答えは、ワーカーには1行にして送る', async ($, on) => {
  const dir = '/tmp/orchestrator.abc123'
  const files: Record<string, string> = {
    [`${dir}/order`]: 'ui\n',
    [`${dir}/ui.status`]: '判断待ち\n文言\n',
    [`${dir}/ui.block`]: 'block:ui\n',
  }
  const sent: (readonly string[])[] = []
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('tool.call', () => ({ result: { stdout: dir } }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: Object.keys(files).map(path => ({
      name: path.slice(dir.length + 1),
      kind: 'file',
      size: 1,
      mtimeMs: 0,
      isLink: false,
    })),
  }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('process.run', (_, e) => {
    sent.push(e.argv)

    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  await $.session.start(START)
  await $.tool.call({
    tool: 'Bash',
    command: 'mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"',
  })
  const running = $.command.run(answer('1 短くする\n\n  敬体にする'))
  await clock.settle()
  await clock.advance(1000)
  await running
  expect(sent).toEqual([
    [
      'rex',
      'send',
      '-b',
      'block:ui',
      '判断への答え: 「文言」→ 短くする 敬体にする',
    ],
    ['rex', 'send', '-b', 'block:ui', '\r'],
  ])
})

test('送信を待つあいだに会話が替わっても、新しい会話の同じ ID の判断を消さない', async ($, on) => {
  const clock = mock.clock(on)
  const conversation = new Map<string, unknown>()
  let version = 0
  on('state.get', (_, e) => ({
    value: { value: conversation.get(e.key), version },
  }))
  on('state.set', (_, e) => {
    conversation.set(e.key, e.value)
    version += 1

    return { value: { isSet: true, version } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'answer' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('prompt.submit', async (_, e) => {
    await clock.sleep(10000)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.tool.call({ tool: TOOL, decisions: [{ waiting: 'A', context: '' }] })
  await $.command.run(answer('L1 a'))
  await clock.advance(3000)
  conversation.clear()
  await $.tool.call({ tool: TOOL, decisions: [{ waiting: 'B', context: '' }] })
  await clock.advance(15000)

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button', text: /L1\s+B/ })).toBeDefined()
  await ui.unmount()
})

test('ツールはメインの会話にだけ見せ、サブエージェントには見せない', async ($, on) => {
  on('tool.offer', () => ({ isOffered: true }))
  const offer = {
    tool: TOOL,
    provider: { plugin: 'needs-you', tier: 'user' },
    for: 'list',
  } as const

  expect((await $.tool.offer(offer)).isOffered).toBe(true)
  expect((await $.tool.offer({ ...offer, agentId: 'sub' })).isOffered).toBe(
    false,
  )
})
