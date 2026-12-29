import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const DIR = '/tmp/orchestrator.abc123'
const OTHER = '/tmp/orchestrator.def456'
const PANE = {
  plugin: 'needs-you',
  component: 'Pane',
  requestId: 'board',
  surface: 'terminal',
  props: {
    title: '状況表',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const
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
const START = { cwd: '/work/shop', surface: 'terminal', isInteractive: true } as const
const CREATE = 'dir=$(mktemp -d "${TMPDIR:-/tmp}/orchestrator.XXXXXX"); echo "$dir"'
const board = (args: string) =>
  ({
    command: 'board',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  }) as const

type Run = (argv: readonly string[]) => string | null

function standIn(on: On, files: Record<string, string>, run: Run = () => null) {
  const opened: string[] = []
  const closed: string[] = []
  const toasts: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', () => ({ value: { tool: 'mcp__needs-you__set_decisions' } }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text ?? '')

    return { value: undefined }
  })
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    closed.push(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: opened.map(id => ({
      id,
      title: '状況表',
      isShown: true,
      isFocused: false,
      isPlaced: true,
    })),
  }))
  on('fs.list', (_, e) => {
    const inside = Object.keys(files).filter(path => path.startsWith(`${e.path}/`))
    if (inside.length === 0) throw new Error(`ENOENT: ${e.path}`)

    return {
      value: inside.map(path => ({
        name: path.slice(e.path.length + 1),
        kind: 'file',
        size: 1,
        mtimeMs: 0,
        isLink: false,
      })),
    }
  })
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('process.run', (_, e) => {
    const stdout = e.argv[0] === 'date' ? '+0900\n' : run(e.argv)

    return {
      value: {
        exitCode: stdout === null ? 1 : 0,
        stdout: stdout ?? '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  return { opened, closed, toasts }
}

const words = (text: string | undefined) => text?.replace(/\s+/g, ' ').trim()

test('状況表に名前・工程・番号つきの別件を出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: '実装中\n',
      [`${DIR}/ui.issues`]:
        '- [ ] 型の定義が古い\nメモ\n- [x] README の誤字\n- [ ] ログが多すぎる\n',
    },
    argv => (argv[0] === 'git' ? '/work/shop\n' : null),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /shop · orchestrator/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 working/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /●\s*ui/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '実装中' })).toBeDefined()
  const marks = await ui.findAll({ type: 'Text', text: /^[☐☑]$/ })
  expect(marks.map(m => m.text)).toEqual(['☐', '☐', '☑'])
  const texts = await ui.findAll({ type: 'Text', text: /^(型の定義が古い|ログが多すぎる|README の誤字)$/ })
  expect(texts.map(t => t.text)).toEqual(['型の定義が古い', 'ログが多すぎる', 'README の誤字'])
  expect(await ui.find({ type: 'Button', key: 'fix\nui\n3' })).toBeDefined()
  await ui.unmount()
})

test('マージ済みの done は、未チェックの別件が残っていれば出し、なければ出さない', async ($, on) => {
  const clock = mock.clock(on)
  const prs = [
    {
      url: 'https://github.com/o/r/pull/1',
      headRefName: 'feat-a',
      number: 1,
      state: 'MERGED',
      isDraft: false,
      statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }],
    },
    {
      url: 'https://github.com/o/r/pull/2',
      headRefName: 'feat-b',
      number: 2,
      state: 'MERGED',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\n',
      [`${DIR}/a.result`]: 'https://github.com/o/r/pull/1\n',
      [`${DIR}/a.issues`]: '- [ ] 残っている課題\n',
      [`${DIR}/b.result`]: 'https://github.com/o/r/pull/2\n',
      [`${DIR}/b.issues`]: '- [x] 片付いた課題\n',
    },
    argv => (argv[0] === 'gh' ? JSON.stringify(prs) : null),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /✓\s*a$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✓\s*b$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /#1 merged/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✓ CI/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '完了' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 done/ })).toBeDefined()
  await ui.unmount()
})

test('result に URL がなくても、worktree のブランチで PR に結びつける', async ($, on) => {
  const clock = mock.clock(on)
  const prs = [
    {
      url: 'https://github.com/o/r/pull/7',
      headRefName: 'feat-login',
      number: 7,
      state: 'OPEN',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: 'PR を作成中\n',
    },
    argv => {
      if (argv[0] === 'gh') return JSON.stringify(prs)
      if (argv.includes('rev-parse')) return '/work/shop\n'
      if (argv.includes('/work/shop/.claude/worktrees/ui')) return 'feat-login\n'

      return null
    },
  )
  on('fs.exists', (_, e) => ({
    value: e.path === '/work/shop/.claude/worktrees/ui',
  }))

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /#7 open/ })).toBeDefined()
  await ui.unmount()
})

test('status に書かれた PR の URL で PR に結びつける', async ($, on) => {
  const clock = mock.clock(on)
  const prs = [
    {
      url: 'https://github.com/o/r/pull/8',
      headRefName: 'other',
      number: 8,
      state: 'OPEN',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: 'CI 待ち https://github.com/o/r/pull/8\n',
    },
    argv => (argv[0] === 'gh' ? JSON.stringify(prs) : null),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /#8 open/ })).toBeDefined()
  await ui.unmount()
})

test('CI の失敗・実行中と draft の PR を見分けて出す', async ($, on) => {
  const clock = mock.clock(on)
  const pr = (number: number, isDraft: boolean, checks: object[]) => ({
    url: `https://github.com/o/r/pull/${number}`,
    headRefName: `b${number}`,
    number,
    state: 'OPEN',
    isDraft,
    statusCheckRollup: checks,
  })
  const prs = [
    pr(1, false, [
      { conclusion: 'SUCCESS', status: 'COMPLETED' },
      { conclusion: 'FAILURE', status: 'COMPLETED' },
    ]),
    pr(2, false, [{ conclusion: '', status: 'IN_PROGRESS' }]),
    pr(3, true, []),
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\nc\n',
      [`${DIR}/a.status`]: 'CI https://github.com/o/r/pull/1\n',
      [`${DIR}/b.status`]: 'CI https://github.com/o/r/pull/2\n',
      [`${DIR}/c.status`]: '下書き https://github.com/o/r/pull/3\n',
    },
    argv => (argv[0] === 'gh' ? JSON.stringify(prs) : null),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /✗ CI/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● CI/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /#3 draft/ })).toBeDefined()
  await ui.unmount()
})

test('gh が失敗しても、前回の PR の表示を残す', async ($, on) => {
  const clock = mock.clock(on)
  let isGhUp = true
  const prs = [
    {
      url: 'https://github.com/o/r/pull/8',
      headRefName: 'other',
      number: 8,
      state: 'OPEN',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: 'CI 待ち https://github.com/o/r/pull/8\n',
    },
    argv => (argv[0] === 'gh' && isGhUp ? JSON.stringify(prs) : null),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  isGhUp = false
  await clock.advance(33000)
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /#8 open/ })).toBeDefined()
  await ui.unmount()
})

test('判断待ちと確認待ちのエージェントを作業中より先に並べ、判断待ちは1行に要約する', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'api\nui\ndb\n',
      [`${DIR}/api.status`]: '実装中\n',
      [`${DIR}/ui.status`]: 'レビュー待ち\n文言\t推奨: 短くする\n色\n',
      [`${DIR}/db.status`]: 'テスト中\n',
      [`${DIR}/db.block`]: 'block:db\n',
    },
    argv =>
      argv.includes('block:db')
        ? JSON.stringify({ records: [{ state: 'blocked', msg: '許可を待っている' }] })
        : null,
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  const agents = await ui.findAll({ type: 'Text', text: /^[▲●✓]\s*\S+$/ })
  expect(agents.map(a => words(a.text))).toEqual(['▲ ui', '▲ db', '● api'])
  expect(await ui.find({ type: 'Text', text: /needs you.*文言 ほか1件/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '確認待ちで止まっている' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 needs you/ })).toBeDefined()
  await ui.unmount()
})

test('status の2行目が空でも、3行目以降に判断があれば判断待ちとして出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.status`]: 'レビュー待ち\n\n文言\t推奨: 短くする\n色\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: /needs you.*文言 ほか1件/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 needs you/ })).toBeDefined()
  await ui.unmount()
})

test('行動ログは変わるたびに時刻つきで記録し、新しい順に3件だけ出す', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 27, 1, 1) })
  let msg = 'ファイルを読む'
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: '実装中\n',
      [`${DIR}/ui.block`]: 'block:ui\n',
    },
    argv =>
      argv[0] === 'rex'
        ? JSON.stringify({ records: [{ state: 'running', msg }] })
        : null,
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  await clock.advance(3000)
  await clock.set(Date.UTC(2026, 11, 27, 1, 3))
  msg = 'テストを書く'
  await clock.advance(3000)
  await clock.set(Date.UTC(2026, 11, 27, 1, 4))
  msg = '実装する'
  await clock.advance(3000)
  await clock.set(Date.UTC(2026, 11, 27, 1, 5))
  msg = 'PR を作る'
  await clock.advance(3000)
  const ui = await $.ui.mount(PANE)

  const log = await ui.findAll({ type: 'Text', text: /^[├└]\s*\d/ })
  expect(log.map(line => words(line.text))).toEqual([
    '├ 10:05 PR を作る',
    '├ 10:04 実装する',
    '└ 10:03 テストを書く',
  ])
  await ui.unmount()
})

test('done のエージェントには行動ログを出さない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.result`]: '止まった: 仕様が決まらない\n',
      [`${DIR}/ui.block`]: 'block:ui\n',
    },
    argv =>
      argv[0] === 'rex'
        ? JSON.stringify({ records: [{ state: 'idle', msg: '待機中' }] })
        : null,
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: '止まった: 仕様が決まらない' })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^[├└]\s*\d/ })).toEqual([])
  await ui.unmount()
})

test('作業用フォルダを替えたら、前のフォルダの行動ログと PR を出さない', async ($, on) => {
  const clock = mock.clock(on)
  const prs = [
    {
      url: 'https://github.com/o/r/pull/8',
      headRefName: 'other',
      number: 8,
      state: 'OPEN',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  standIn(
    on,
    {
      [`${DIR}/order`]: 'ui\n',
      [`${DIR}/ui.status`]: 'CI 待ち https://github.com/o/r/pull/8\n',
      [`${DIR}/ui.block`]: 'block:old\n',
      [`${OTHER}/order`]: 'ui\n',
      [`${OTHER}/ui.status`]: '実装中\n',
      [`${OTHER}/ui.block`]: 'block:new\n',
    },
    argv => {
      if (argv[0] === 'gh') return JSON.stringify(prs)
      if (argv.includes('block:old')) {
        return JSON.stringify({ records: [{ state: 'running', msg: '前の作業' }] })
      }

      return null
    },
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  await $.command.run(board(OTHER))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: '実装中' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /前の作業/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /#8/ })).toBeUndefined()
  await ui.unmount()
})

test('別件の「直す」「不要」を押すと、仲介役に名前と番号をつけて送る', async ($, on) => {
  const clock = mock.clock(on)
  const submitted: string[] = []
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.status`]: '実装中\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n- [x] README の誤字\n- [ ] ログが多すぎる\n',
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'fix\nui\n3' })
  await ui.press({ key: 'drop\nui\n1' })

  expect(submitted).toEqual(['ui 3 は直す', 'ui 1 は不要'])
  expect(await ui.find({ type: 'Button', key: 'fix\nui\n2' })).toBeUndefined()
  await ui.unmount()
})

test('答えを送った別件はボタンの代わりに送信済みと出し、チェックされたら送信済みを外す', async ($, on) => {
  const clock = mock.clock(on)
  const files: Record<string, string> = {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n',
  }
  standIn(on, files)
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'fix\nui\n1' })

  expect(await ui.find({ type: 'Button', key: 'fix\nui\n1' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'drop\nui\n1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '送信済み' })).toBeDefined()

  files[`${DIR}/ui.issues`] = '- [x] 型の定義が古い\n'
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: '送信済み' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '☑' })).toBeDefined()
  await ui.unmount()
})

test('別件の答えを送れなかったら、トーストで知らせてボタンを残す', async ($, on) => {
  const clock = mock.clock(on)
  const { toasts } = standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n',
  })
  on('prompt.submit', () => ({ drop: '試験用の拒否' }))

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'fix\nui\n1' })

  expect(toasts).toEqual(['送れませんでした: 試験用の拒否'])
  expect(await ui.find({ type: 'Button', key: 'fix\nui\n1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '送信済み' })).toBeUndefined()
  await ui.unmount()
})

test('作業用フォルダがなければ、ペインを開かず何も描かない', async ($, on) => {
  const clock = mock.clock(on)
  const { opened } = standIn(on, {})

  await $.session.start(START)
  const ran = await $.command.run(board(''))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(ran.text).toContain('作業用フォルダが見つかりません')
  expect(opened).toEqual([])
  expect(await ui.findAll({ type: 'Text' })).toEqual([])
  await ui.unmount()
})

test('存在しないフォルダを /board に渡しても、見つけていた作業用フォルダと判断待ちを残す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.status`]: 'レビュー待ち\n文言\n',
  })
  on('tool.call', () => ({ result: { stdout: DIR } }))

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: CREATE })
  await clock.settle()
  const ran = await $.command.run(board('/tmp/nowhere'))
  await clock.settle()

  expect(ran.text).toContain('/tmp/nowhere が見つかりません')
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', text: /文言/ })).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: /needs you/ })).toBeDefined()
  await pane.unmount()
})

test('/board の相対パスは作業ディレクトリから、~ はホームから解決する', async ($, on) => {
  const clock = mock.clock(on)
  const { opened } = standIn(on, { [`${DIR}/order`]: 'ui\n' })
  on('session.cwd', () => ({ value: '/tmp' }))
  on('env.get', () => ({ value: '/tmp' }))

  await $.session.start(START)
  const relative = await $.command.run(board('orchestrator.abc123'))
  const home = await $.command.run(board('~/orchestrator.abc123'))
  await clock.settle()

  expect(relative.text).toBe('状況表を開きました')
  expect(home.text).toBe('状況表を開きました')
  expect(opened).toEqual(['board', 'board'])
})

test('作業用フォルダが消えたら、状況表を閉じる', async ($, on) => {
  const clock = mock.clock(on)
  const files: Record<string, string> = { [`${DIR}/order`]: 'ui\n' }
  const { closed } = standIn(on, files)

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  delete files[`${DIR}/order`]
  await clock.advance(3000)
  await clock.settle()

  expect(closed).toEqual(['board'])
})

test('仲介役が作業用フォルダを作ったら、状況表を開く', async ($, on) => {
  const clock = mock.clock(on)
  const { opened } = standIn(on, { [`${DIR}/order`]: '' })
  on('tool.call', () => ({ result: { stdout: DIR } }))

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: CREATE })
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(opened).toEqual(['board'])
  expect(await ui.find({ type: 'Text', text: 'エージェントの起動を待っています' })).toBeDefined()
  await ui.unmount()
})

const SHORT_PANE = {
  ...PANE,
  props: { ...PANE.props, scroll: { offset: 0, bodyRows: 24 } },
} as const

function scrollingPart(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return undefined
  const { props } = node as { props?: { overflowY?: unknown } }
  if (props?.overflowY === 'scroll') return node

  return Object.values(node)
    .map(scrollingPart)
    .find(found => found !== undefined)
}

type Hovered = { text: string; hover: { scope?: string } }

function hoversIn(node: unknown): Hovered[] {
  if (node === null || typeof node !== 'object') return []
  const { hover, children } = node as { hover?: Hovered['hover']; children?: unknown[] }
  const below = Object.values(node).flatMap(hoversIn)
  if (hover === undefined) return below
  const text = (children ?? []).filter(child => typeof child === 'string').join('')
  return [{ text, hover }, ...below]
}

type Commit = { hash: string; subject: string }
type Fork = { base: string; commits: Commit[] }
type Side = { subject: string; mergedAt?: string }

const commit = (hash: string, subject = `${hash} の変更`): Commit => ({ hash, subject })
const commits = (prefix: string, count: number): Commit[] =>
  Array.from({ length: count }, (_, i) => commit(`${prefix}${count - i}`, `step ${count - i}`))

function repo(
  trunk: Commit[],
  forks: Record<string, Fork>,
  side: Record<string, Side> = {},
  origin?: Commit[],
): Run {
  const line = (c: Commit) => `${c.hash}\t${c.subject}`
  const only = (from: Commit[], other: Commit[]) =>
    from.filter(c => !other.some(o => o.hash === c.hash)).length
  return argv => {
    if (argv[0] !== 'git') return null
    if (argv.includes('--show-toplevel')) return '/work/shop\n'
    if (argv.includes('--left-right')) {
      return origin === undefined ? null : `${only(trunk, origin)}\t${only(origin, trunk)}\n`
    }
    const ref = argv.find(arg => /refs\/heads\/(?!main$)/.test(arg))
    const fork = forks[ref?.split('refs/heads/').at(-1) ?? '']
    const max = Number(argv.find(arg => arg.startsWith('--max-count='))?.split('=')[1] ?? Infinity)
    if (argv.includes('--first-parent') && argv.includes('log')) {
      const first = argv.includes('refs/remotes/origin/main') ? origin : trunk
      return first?.slice(0, max).map(c => `${c.hash}-full\t${line(c)}\n`).join('') ?? null
    }
    if (argv.includes('--ancestry-path')) {
      const base = argv.find(arg => arg.includes('-full..'))?.split('-full')[0] ?? ''
      const at = side[base]?.mergedAt

      return at === undefined ? '' : `${at}-full\n`
    }
    if (argv.includes('-1')) {
      const base = (argv.at(-1) ?? '').replace(/-full$/, '')
      const found = side[base]

      return found === undefined ? null : `${base}\t${found.subject}\n`
    }
    if (fork === undefined) return null
    if (argv.includes('merge-base')) {
      const isLocal = argv.includes('refs/heads/main') && origin !== undefined
      const isOnTrunk = trunk.some(c => c.hash === fork.base)
      return `${isLocal && !isOnTrunk ? trunk[0]?.hash : fork.base}-full\n`
    }
    if (argv.includes('rev-list')) return `${fork.commits.length}\n`
    if (argv.includes('log')) return fork.commits.slice(0, max).map(c => `${line(c)}\n`).join('')

    return null
  }
}

type Finder = { find: (q: { type: string; key: string }) => Promise<{ text: string } | undefined> }

async function treeShown(ui: Finder): Promise<string[]> {
  const shown: string[] = []
  for (;;) {
    const found = await ui.find({ type: 'Box', key: `tree\n${shown.length}` })
    if (found === undefined) return shown
    shown.push(found.text)
  }
}

const TRUNK = [
  commit('m5', 'chore: 依存を更新'),
  commit('m4'),
  commit('m3', 'fix: 型を直す'),
  commit('m2'),
  commit('m1'),
]

test('各ワーカーのブランチを、main の分岐点から枝として新しい順に描く', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'b\nc\na\n',
      [`${DIR}/a.status`]: '実装中\n',
      [`${DIR}/b.status`]: '実装中\n',
      [`${DIR}/c.status`]: '実装中\n',
    },
    repo(TRUNK, {
      'worktree-a': { base: 'm5', commits: commits('a', 1) },
      'worktree-b': { base: 'm3', commits: commits('b', 7) },
      'worktree-c': { base: 'm3', commits: [] },
    }),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '├─╯',
    '┊ … 1 commits',
    '│ ╭─ worktree-b  +7',
    '│ ● b7 step 7',
    '│ ● b6 step 6',
    '│ ● b5 step 5',
    '│ ● b4 step 4',
    '│ ● b3 step 3',
    '│ ┊ ほか 2 commits',
    '├─╯',
    '│ ╭─ worktree-c  +0',
    '│ ┊ まだコミットなし',
    '●─╯ m3 fix: 型を直す',
  ])
  const scrolling = JSON.stringify(scrollingPart(await ui.drawn()))
  expect(scrolling).toContain('実装中')
  expect(scrolling).not.toContain('worktree-a')
  await ui.unmount()
})

test('ブランチ名がワーカー名と違うときは、見出しにワーカー名を添える', async ($, on) => {
  const clock = mock.clock(on)
  const tree = repo(TRUNK, { 'feat-login': { base: 'm4', commits: commits('f', 1) } })
  standIn(on, { [`${DIR}/order`]: 'ui\n', [`${DIR}/ui.status`]: '実装中\n' }, argv =>
    argv.includes('--show-current') ? 'feat-login\n' : tree(argv),
  )
  on('fs.exists', (_, e) => ({ value: e.path === '/work/shop/.claude/worktrees/ui' }))

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toContain('│ ╭─ feat-login [ui]  +1')
  await ui.unmount()
})

test('枝の欄に収まらない古い分岐は省き、省いた本数を出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\nc\n',
      [`${DIR}/a.status`]: '実装中\n',
      [`${DIR}/b.status`]: '実装中\n',
      [`${DIR}/c.status`]: '実装中\n',
    },
    repo(TRUNK, {
      'worktree-a': { base: 'm5', commits: commits('a', 5) },
      'worktree-b': { base: 'm3', commits: commits('b', 5) },
      'worktree-c': { base: 'm1', commits: commits('c', 5) },
    }),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(SHORT_PANE)

  const shown = await treeShown(ui)
  expect(shown).toContain('│ ╭─ worktree-a  +5')
  expect(shown).not.toContain('│ ╭─ worktree-b  +5')
  expect(shown.at(-1)).toBe('┊ 古い分岐の 2 本は省略')
  await ui.unmount()
})

test('最新の分岐だけでも枝の欄に収まらなければ、収まる行まで描いて残りの行数を出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    { [`${DIR}/order`]: 'a\n', [`${DIR}/a.status`]: '実装中\n' },
    repo(TRUNK, { 'worktree-a': { base: 'm5', commits: commits('a', 5) } }),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 8 } } })

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '│ ╭─ worktree-a  +5',
    '┊ 以下 6 行は省略',
  ])
  await ui.unmount()
})

test('最新の分岐が収まらず古い分岐もあれば、両方の省略を出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\n',
      [`${DIR}/a.status`]: '実装中\n',
      [`${DIR}/b.status`]: '実装中\n',
    },
    repo(TRUNK, {
      'worktree-a': { base: 'm5', commits: commits('a', 5) },
      'worktree-b': { base: 'm3', commits: commits('b', 1) },
    }),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 10 } } })

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '┊ 以下 7 行は省略',
    '┊ 古い分岐の 1 本は省略',
  ])
  await ui.unmount()
})

test('どのワーカーにもブランチがなければ、枝の欄を出さない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, { [`${DIR}/order`]: 'ui\n', [`${DIR}/ui.status`]: '実装中\n' }, repo(TRUNK, {}))

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Text', text: '実装中' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /branches/ })).toBeUndefined()
  await ui.unmount()
})

test('main の first-parent にない分岐点は、それを main に取り込んだコミットにつなぐ', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    { [`${DIR}/order`]: 'a\n', [`${DIR}/a.status`]: '実装中\n' },
    repo(
      TRUNK,
      { 'worktree-a': { base: 'x1', commits: commits('a', 1) } },
      { x1: { subject: '別のブランチ', mergedAt: 'm3' } },
    ),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '┊ … 1 commits',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '●─╯ m3 fix: 型を直す',
  ])
  await ui.unmount()
})

test('読んだ範囲より古い分岐点は、省いた数を出さずに一番下につなぐ', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\n',
      [`${DIR}/a.status`]: '実装中\n',
      [`${DIR}/b.status`]: '実装中\n',
    },
    repo(
      TRUNK,
      {
        'worktree-a': { base: 'old', commits: commits('a', 1) },
        'worktree-b': { base: 'm4', commits: commits('b', 1) },
      },
      { old: { subject: '古いコミット' } },
    ),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '│ ╭─ worktree-b  +1',
    '│ ● b1 step 1',
    '●─╯ m4 m4 の変更',
    '┊ … それより前',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '●─╯ old 古いコミット',
  ])
  await ui.unmount()
})

test('手元の main が origin/main より遅れていれば、origin/main を幹にして各ブランチを分岐点に描く', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\n',
      [`${DIR}/a.status`]: '実装中\n',
      [`${DIR}/b.status`]: '実装中\n',
    },
    repo(
      TRUNK.slice(3),
      {
        'worktree-a': { base: 'm4', commits: commits('a', 1) },
        'worktree-b': { base: 'm2', commits: commits('b', 1) },
      },
      {},
      TRUNK,
    ),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (origin/main) chore: 依存を更新',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '●─╯ m4 m4 の変更',
    '┊ … 1 commits',
    '│ ╭─ worktree-b  +1',
    '│ ● b1 step 1',
    '●─╯ m2 m2 の変更',
  ])
  await ui.unmount()
})

test('手元の main が origin/main より先にあれば、main を幹にする', async ($, on) => {
  const clock = mock.clock(on)
  standIn(
    on,
    { [`${DIR}/order`]: 'a\n', [`${DIR}/a.status`]: '実装中\n' },
    repo(TRUNK, { 'worktree-a': { base: 'm5', commits: commits('a', 1) } }, {}, TRUNK.slice(1)),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '├─╯',
  ])
  await ui.unmount()
})

test('git が一時的に失敗しても、前に読んだ木を出し続ける', async ($, on) => {
  const clock = mock.clock(on)
  const tree = repo(TRUNK, { 'worktree-a': { base: 'm5', commits: commits('a', 2) } })
  let isDown = false
  standIn(on, { [`${DIR}/order`]: 'a\n', [`${DIR}/a.status`]: '実装中\n' }, argv =>
    isDown && argv.some(arg => arg.startsWith('--max-count=')) ? null : tree(argv),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  isDown = true
  await clock.advance(3000)
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (main) chore: 依存を更新',
    '│ ╭─ worktree-a  +2',
    '│ ● a2 step 2',
    '│ ● a1 step 1',
    '├─╯',
  ])
  await ui.unmount()
})

test('origin/main を幹にしたあと、main と origin/main の比較だけが失敗しても、幹と枝の位置を変えない', async ($, on) => {
  const clock = mock.clock(on)
  const tree = repo(
    TRUNK.slice(3),
    { 'worktree-a': { base: 'm4', commits: commits('a', 1) } },
    {},
    TRUNK,
  )
  let isDown = false
  standIn(on, { [`${DIR}/order`]: 'a\n', [`${DIR}/a.status`]: '実装中\n' }, argv =>
    isDown && argv.includes('--left-right') ? null : tree(argv),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  isDown = true
  await clock.advance(3000)
  const ui = await $.ui.mount(PANE)

  expect(await treeShown(ui)).toEqual([
    '● m5 (origin/main) chore: 依存を更新',
    '│ ╭─ worktree-a  +1',
    '│ ● a1 step 1',
    '●─╯ m4 m4 の変更',
  ])
  await ui.unmount()
})

test('マージ済みで片付いたワーカーの枝は描かない', async ($, on) => {
  const clock = mock.clock(on)
  const prs = [
    {
      url: 'https://github.com/o/r/pull/1',
      headRefName: 'worktree-a',
      number: 1,
      state: 'MERGED',
      isDraft: false,
      statusCheckRollup: [],
    },
  ]
  const tree = repo(TRUNK, {
    'worktree-a': { base: 'm4', commits: commits('a', 1) },
    'worktree-b': { base: 'm3', commits: commits('b', 1) },
  })
  standIn(
    on,
    {
      [`${DIR}/order`]: 'a\nb\n',
      [`${DIR}/a.result`]: 'https://github.com/o/r/pull/1\n',
      [`${DIR}/b.status`]: '実装中\n',
    },
    argv => (argv[0] === 'gh' ? JSON.stringify(prs) : tree(argv)),
  )

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  const shown = await treeShown(ui)
  expect(shown).toContain('│ ╭─ worktree-b  +1')
  expect(shown).not.toContain('│ ╭─ worktree-a  +1')
  expect(shown).toContain('┊ … 1 commits')
  await ui.unmount()
})

test('別件の下の字下げした行は詳細として扱い、別件の番号には数えない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]:
      '- [ ] 型の定義が古い\n  場所: src/types.ts\n\n  直し方: 生成し直す\n- [ ] README の誤字\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.findAll({ type: 'Text', text: /^[☐☑]$/ })).toHaveLength(2)
  expect(await ui.find({ type: 'Button', key: 'fix\nui\n2' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'fix\nui\n3' })).toBeUndefined()
  await ui.unmount()
})

test('詳細のある別件は ▸ を押すと詳細の全文を出し、もう一度押すと消す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]:
      '- [ ] 型の定義が古い\n  場所: src/types.ts\n    直し方: 生成し直す\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: '▸' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /場所/ })).toBeUndefined()

  await ui.press({ key: 'open\nui\n1' })
  expect((await ui.find({ type: 'Text', text: /場所/ }))?.text).toBe(
    '場所: src/types.ts\n  直し方: 生成し直す',
  )
  expect(await ui.find({ type: 'Text', text: '▾' })).toBeDefined()

  await ui.press({ key: 'open\nui\n1' })
  expect(await ui.find({ type: 'Text', text: /場所/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '▸' })).toBeDefined()
  await ui.unmount()
})

test('開いた詳細は、▾ の列から左に縦の線を引いて出す', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n  場所: src/types.ts\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /^│/ })).toBeUndefined()
  await ui.press({ key: 'open\nui\n1' })

  const rule = await ui.find({ type: 'Text', text: /^│(\n│)*$/ })
  expect(rule?.props).toMatchObject({ color: '#658594' })
  expect(await ui.find({ type: 'Text', text: '場所: src/types.ts' })).toBeDefined()
  await ui.unmount()
})

test('チェック済みの別件には ▸ も詳細も出さない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [x] README の誤字\n  場所: README.md\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Button', key: 'open\nui\n1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /場所/ })).toBeUndefined()
  await ui.unmount()
})

test('開いていた別件がチェック済みになったら、詳細を閉じる', async ($, on) => {
  const clock = mock.clock(on)
  const files: Record<string, string> = {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] README の誤字\n  場所: README.md\n',
  }
  standIn(on, files)

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open\nui\n1' })
  files[`${DIR}/ui.issues`] = '- [x] README の誤字\n  場所: README.md\n'
  await clock.advance(3000)

  expect(await ui.find({ type: 'Text', text: /場所/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'open\nui\n1' })).toBeUndefined()
  await ui.unmount()
})

test('チェック済みの別件の本文には取り消し線を引き、未チェックの本文には引かない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n- [x] README の誤字\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  const checked = await ui.find({ type: 'Text', text: 'README の誤字' })
  const open = await ui.find({ type: 'Text', text: '型の定義が古い' })
  expect(checked?.props).toMatchObject({ strikethrough: true })
  expect(open?.props).not.toMatchObject({ strikethrough: true })
  await ui.unmount()
})

test('詳細のない別件には開く印を出さない', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n  場所: src/types.ts\n- [ ] ログが多すぎる\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  expect(await ui.find({ type: 'Button', key: 'open\nui\n1' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'open\nui\n2' })).toBeUndefined()
  await ui.unmount()
})

test('字下げのない行が来たら、そこで詳細を終える', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n  場所: src/types.ts\nメモ\n  関係のない行\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open\nui\n1' })

  expect((await ui.find({ type: 'Text', text: /場所/ }))?.text).toBe('場所: src/types.ts')
  expect(await ui.find({ type: 'Text', text: /関係のない行/ })).toBeUndefined()
  await ui.unmount()
})

test('▸ はマウスを乗せると明るい青の太字になる', async ($, on) => {
  const clock = mock.clock(on)
  standIn(on, {
    [`${DIR}/order`]: 'ui\n',
    [`${DIR}/ui.issues`]: '- [ ] 型の定義が古い\n  場所: src/types.ts\n',
  })

  await $.session.start(START)
  await $.command.run(board(DIR))
  await clock.settle()
  const ui = await $.ui.mount(PANE)

  const hovers = hoversIn(await ui.drawn())
  expect(hovers).toHaveLength(1)
  expect(hovers[0]?.text).toBe('▸')
  expect(hovers[0]?.hover).toMatchObject({ color: '#8ba4b0', bold: true })
  expect(hovers[0]?.hover.scope).toBeDefined()
  await ui.unmount()
})
