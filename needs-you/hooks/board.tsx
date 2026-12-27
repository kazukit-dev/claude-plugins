import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type {
  Board,
  BoardActivity,
  BoardAgent,
  BoardChat,
  BoardIssue,
  BoardPr,
  BoardProbe,
  BoardProject,
} from '../types'

export const BOARD_PANE = 'board'
export const BOARD_TITLE = '状況表'

const PR_INTERVAL_MS = 30000
const ACTIVITY_SHOWN = 3
const CHAT_MAX_SHOWN = 8
const OLDER = '▲ Older'
const LATEST = '▼ Latest'
const TIMEOUT_MS = { rex: 3000, git: 5000, gh: 10000, date: 3000 } as const

const FG = '#c5c9c5'
const DIM = '#737c73'
const LINE = '#625e5a'
const BLUE = '#8ba4b0'
const DEEP_BLUE = '#658594'
const RULE = Array.from({ length: 200 }, () => '│').join('\n')
const AQUA = '#8ea4a2'
const YELLOW = '#c4b28a'
const RED = '#c4746e'
const GREEN = '#87a987'
const VIOLET = '#9a8fbd'
const ORANGE = '#b6927b'
const PALETTE = [AQUA, GREEN, YELLOW, VIOLET, ORANGE]

const ISSUE = /^\s*-\s\[([ xX])\]\s+(\S.*)$/
const PR_URL = /https:\/\/github\.com\/[^ ]*\/pull\/[0-9]*/
const ZONE = /^([+-])(\d\d)(\d\d)$/
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/
const FAILED = ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ERROR']
const RUNNING = ['IN_PROGRESS', 'QUEUED', 'PENDING', 'EXPECTED']
const RANK = { needs: 1, blocked: 1, working: 2, done: 3 } as const

const boardAtom = atom({ plugin: 'needs-you', key: 'board' } as const, null, {
  shape: 'board-4',
})
const probesAtom = atom(
  { plugin: 'needs-you', key: 'probes' } as const,
  { dir: null, byName: {} },
  { shape: 'probes-2' },
)
const prsAtom = atom(
  { plugin: 'needs-you', key: 'prs' } as const,
  { dir: null, fetchedAt: null, byName: {} },
  { shape: 'prs-2' },
)
const projectAtom = atom(
  { plugin: 'needs-you', key: 'project' } as const,
  null,
  { shape: 'project-2' },
)
const sentAtom = atom(
  { plugin: 'needs-you', key: 'sent' } as const,
  { dir: null, keys: [] },
  { shape: 'sent-1' },
)
const chatPageAtom = atom(
  { plugin: 'needs-you', key: 'chatPage' } as const,
  { dir: null, offset: 0, seen: 0 },
  { shape: 'chat-page-1' },
)
const issueOpenAtom = atom(
  { plugin: 'needs-you', key: 'issueOpen' } as const,
  { dir: null, keys: [] },
  { shape: 'issue-open-1' },
)

type GhCheck = { conclusion?: string | null; state?: string | null; status?: string | null }
type GhPr = {
  url: string
  headRefName: string
  number: number
  state: string
  isDraft: boolean
  statusCheckRollup: GhCheck[] | null
}

const plain = (text: string): string =>
  text.replace(/[\u0000-\u001f\u007f]/g, ' ')

const rowsOf = (text: string): string[] =>
  text.split('\n').map(row => row.replace(/\r$/, ''))

const widthOf = (text: string): number =>
  [...text].reduce((sum, ch) => sum + (WIDE.test(ch) ? 2 : 1), 0)

const padTo = (text: string, width: number): string =>
  text + ' '.repeat(Math.max(0, width - widthOf(text)))

const issueKey = (name: string, number: number): string => `${name}\n${number}`

function clockText(now: number, zoneMinutes: number): string {
  const minutes = Math.floor(now / 60000) + zoneMinutes
  const ofDay = ((minutes % 1440) + 1440) % 1440
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(Math.floor(ofDay / 60))}:${pad(ofDay % 60)}`
}

function zoneOf(text: string | null): number {
  const found = text?.trim().match(ZONE)
  if (found === null || found === undefined) return 0
  const minutes = Number(found[2]) * 60 + Number(found[3])

  return found[1] === '-' ? -minutes : minutes
}

function ciOf(checks: GhCheck[]): BoardPr['ci'] {
  if (checks.length === 0) return '-'
  const states = checks.flatMap(c => [
    (c.conclusion ?? c.state ?? '').toUpperCase(),
    c.status ?? 'COMPLETED',
  ])
  if (states.some(s => FAILED.includes(s))) return 'fail'
  if (states.some(s => RUNNING.includes(s))) return 'running'

  return 'pass'
}

function prOf(pr: GhPr): BoardPr {
  return {
    number: pr.number,
    state: pr.isDraft ? 'draft' : pr.state.toLowerCase(),
    ci: ciOf(pr.statusCheckRollup ?? []),
  }
}

function detailOf(rows: string[]): string {
  const start = rows.findIndex(row => row.trim() !== '')
  if (start === -1) return ''
  const end = rows.findLastIndex(row => row.trim() !== '')
  const body = rows.slice(start, end + 1)
  const indent = Math.min(
    ...body
      .filter(row => row.trim() !== '')
      .map(row => row.length - row.trimStart().length),
  )

  return body.map(row => row.slice(indent).trimEnd()).join('\n')
}

function parseIssues(text: string): BoardIssue[] {
  const found: { issue: BoardIssue; rows: string[] }[] = []
  let current: { issue: BoardIssue; rows: string[] } | null = null
  for (const raw of rowsOf(text)) {
    const row = plain(raw)
    const issue = row.match(ISSUE)
    if (issue !== null) {
      current = {
        issue: {
          number: found.length + 1,
          text: issue[2] ?? '',
          isChecked: issue[1] !== ' ',
          detail: '',
        },
        rows: [],
      }
      found.push(current)
    } else if (current !== null && (row.trim() === '' || /^ /.test(row))) {
      current.rows.push(row)
    } else {
      current = null
    }
  }

  return found.map(({ issue, rows }) => ({ ...issue, detail: detailOf(rows) }))
}

async function run(
  $: EngineInterface,
  argv: string[],
  timeoutMs: number,
  cwd?: string,
): Promise<string | null> {
  const ran = await $.process
    .run(argv, cwd === undefined ? { timeoutMs } : { cwd, timeoutMs })
    .catch(() => null)

  return ran !== null && ran.exitCode === 0 ? ran.stdout : null
}

async function readOr(
  $: EngineInterface,
  names: Set<string>,
  path: string,
  name: string,
): Promise<string | null> {
  return names.has(name) ? $.fs.read(`${path}/${name}`).catch(() => null) : null
}

async function orderOf($: EngineInterface, dir: string): Promise<string[]> {
  const text = await $.fs.read(`${dir}/order`).catch(() => '')

  return rowsOf(text)
    .map(name => name.trim())
    .filter(Boolean)
}

async function findProject(
  $: EngineInterface,
  dir: string,
): Promise<BoardProject> {
  const known = await read($, projectAtom)
  if (known !== null && known.dir === dir) return known
  const top = (await run($, ['git', 'rev-parse', '--show-toplevel'], TIMEOUT_MS.git))?.trim()
  const zone = zoneOf(await run($, ['date', '+%z'], TIMEOUT_MS.date))
  const project: BoardProject = {
    dir,
    top: top || null,
    name: top ? (top.split('/').at(-1) ?? top) : '',
    zone,
  }
  await update($, projectAtom, () => project)

  return project
}

async function probeAgent(
  $: EngineInterface,
  dir: string,
  project: BoardProject,
  name: string,
  block: string,
): Promise<void> {
  const out = await run(
    $,
    ['rex', 'block', 'call', '-b', block, 'program_status'],
    TIMEOUT_MS.rex,
  )
  let record: { state?: unknown; msg?: unknown } = {}
  try {
    record = JSON.parse(out ?? '{}').records?.[0] ?? {}
  } catch {}
  const state = typeof record.state === 'string' ? record.state : ''
  const msg = typeof record.msg === 'string' ? record.msg.replace(/[\t\n]/g, ' ') : ''
  const probes = await read($, probesAtom)
  let log = probes.dir === dir ? (probes.byName[name]?.log ?? []) : []
  if (msg !== '' && msg !== log[0]?.msg) {
    const at = clockText(await $.clock.now(), project.zone)
    log = [{ at, msg }, ...log].slice(0, ACTIVITY_SHOWN)
  }
  const probe: BoardProbe = { state, log }
  await update($, probesAtom, all => ({
    dir,
    byName: { ...(all.dir === dir ? all.byName : {}), [name]: probe },
  }))
}

async function branchOf(
  $: EngineInterface,
  project: BoardProject,
  name: string,
): Promise<string> {
  const fallback = `worktree-${name}`
  if (project.top === null) return fallback
  const worktree = `${project.top}/.claude/worktrees/${name}`
  if (!(await $.fs.exists(worktree).catch(() => false))) return fallback
  const branch = (
    await run($, ['git', '-C', worktree, 'branch', '--show-current'], TIMEOUT_MS.git)
  )?.trim()

  return branch || fallback
}

async function fetchPrs(
  $: EngineInterface,
  dir: string,
  order: string[],
  names: Set<string>,
  project: BoardProject,
): Promise<void> {
  const out = await run(
    $,
    [
      'gh',
      'pr',
      'list',
      '--state',
      'all',
      '--limit',
      '50',
      '--json',
      'url,headRefName,number,state,isDraft,statusCheckRollup',
    ],
    TIMEOUT_MS.gh,
    project.top ?? undefined,
  )
  if (out === null) return
  let prs: GhPr[]
  try {
    prs = JSON.parse(out)
  } catch {
    return
  }
  const found: Record<string, BoardPr> = {}
  for (const name of order) {
    const texts = [
      await readOr($, names, dir, `${name}.result`),
      await readOr($, names, dir, `${name}.status`),
    ]
    const url = texts.map(text => text?.match(PR_URL)?.[0]).find(Boolean) ?? ''
    const head = await branchOf($, project, name)
    const pr = prs.find(p => p.url === url || p.headRefName === head)
    if (pr !== undefined) found[name] = prOf(pr)
  }
  await update($, prsAtom, prs =>
    prs.dir === dir ? { ...prs, byName: found } : prs,
  )
}

function statusOf(text: string | null): { stage: string; waiting: string } {
  if (text === null) return { stage: '起動中', waiting: '' }
  const [stage = '', ...rest] = rowsOf(text)
  const [first, ...others] = rest.filter(row => row.trim() !== '')
  const waiting = first?.split('\t')[0]?.trim() ?? ''

  return {
    stage,
    waiting:
      waiting !== '' && others.length > 0
        ? `${waiting} ほか${others.length}件`
        : waiting,
  }
}

async function scanBoard($: EngineInterface, dir: string): Promise<Board> {
  const names = new Set((await $.fs.list(dir)).map(entry => entry.name))
  const order = await orderOf($, dir)
  const probes = await read($, probesAtom)
  const probeOf = (name: string) =>
    probes.dir === dir ? probes.byName[name] : undefined
  const prs = await read($, prsAtom)
  const prOfName = (name: string) =>
    prs.dir === dir ? prs.byName[name] : undefined
  const project = await read($, projectAtom)

  const agents: BoardAgent[] = []
  const counts = { working: 0, needs: 0, done: 0 }
  for (const name of order) {
    const issuesText = await readOr($, names, dir, `${name}.issues`)
    const issues = issuesText === null ? [] : parseIssues(issuesText)
    const pr = prOfName(name)
    const result = await readOr($, names, dir, `${name}.result`)
    if (result !== null) {
      counts.done += 1
      const isSettled =
        pr?.state === 'merged' && issues.every(issue => issue.isChecked)
      if (isSettled) continue
      const stage = rowsOf(result).find(row => !row.startsWith('https://'))
      agents.push({
        name,
        state: 'done',
        stage: stage || '完了',
        waiting: '',
        issues,
        activity: [],
        ...(pr === undefined ? {} : { pr }),
      })
      continue
    }

    const { stage, waiting } = statusOf(
      await readOr($, names, dir, `${name}.status`),
    )
    const probe = probeOf(name)
    const state: BoardAgent['state'] =
      waiting !== '' ? 'needs' : probe?.state === 'blocked' ? 'blocked' : 'working'
    if (state === 'working') counts.working += 1
    else counts.needs += 1
    agents.push({
      name,
      state,
      stage,
      waiting,
      issues,
      activity: probe?.log ?? [],
      ...(pr === undefined ? {} : { pr }),
    })
  }
  agents.sort((a, b) => RANK[a.state] - RANK[b.state])

  const chatText = (await readOr($, names, dir, 'chat')) ?? ''
  const messages = rowsOf(chatText)
    .map(row => row.split('\t'))
    .filter(fields => fields.length >= 4)
  const chat: BoardChat[] = messages.map(([at = '', from = '', to = '', ...msg]) => ({
      at: plain(at),
      from: plain(from),
      to: plain(to),
      msg: plain(msg.join(' ')),
    }))

  return {
    project: project?.dir === dir ? project.name : '',
    order,
    agents,
    counts,
    chat,
  }
}

async function isBoardShown($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes().catch(() => [])

  return panes.some(pane => pane.id === BOARD_PANE && pane.isPlaced)
}

async function writeBoard($: EngineInterface, dir: string): Promise<void> {
  const board = await scanBoard($, dir).catch(() => null)
  if (board === null) return
  const before = await read($, boardAtom)
  if (JSON.stringify(before) !== JSON.stringify(board)) {
    await update($, boardAtom, () => board)
  }

  const open = new Set(
    board.agents.flatMap(agent =>
      agent.issues
        .filter(issue => !issue.isChecked)
        .map(issue => issueKey(agent.name, issue.number)),
    ),
  )
  const sent = await read($, sentAtom)
  const keys = sent.dir === dir ? sent.keys.filter(key => open.has(key)) : []
  if (sent.dir !== dir || keys.length !== sent.keys.length) {
    await update($, sentAtom, () => ({ dir, keys }))
  }

  const detailed = new Set(
    board.agents.flatMap(agent =>
      agent.issues
        .filter(issue => !issue.isChecked && issue.detail !== '')
        .map(issue => issueKey(agent.name, issue.number)),
    ),
  )
  const expanded = await read($, issueOpenAtom)
  const openKeys =
    expanded.dir === dir ? expanded.keys.filter(key => detailed.has(key)) : []
  if (expanded.dir !== dir || openKeys.length !== expanded.keys.length) {
    await update($, issueOpenAtom, () => ({ dir, keys: openKeys }))
  }

  const total = board.chat.length
  const page = await read($, chatPageAtom)
  if (page.dir === dir && page.seen === total) return
  const offset =
    page.dir === dir && page.offset > 0
      ? Math.min(page.offset + total - page.seen, Math.max(0, total - 1))
      : 0
  await update($, chatPageAtom, () => ({ dir, offset, seen: total }))
}

async function toggleIssue(
  $: EngineInterface,
  dir: string,
  key: string,
): Promise<void> {
  await update($, issueOpenAtom, all => {
    const keys = all.dir === dir ? all.keys : []

    return {
      dir,
      keys: keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key],
    }
  })
}

async function pageChat(
  $: EngineInterface,
  dir: string,
  step: number | null,
): Promise<void> {
  const total = (await read($, boardAtom))?.chat.length ?? 0
  await update($, chatPageAtom, page => {
    const current = page.dir === dir ? page.offset : 0
    const offset =
      step === null ? 0 : Math.min(current + step, Math.max(0, total - step))

    return { dir, offset, seen: total }
  })
}

async function probeAll($: EngineInterface, dir: string): Promise<void> {
  const names = new Set(
    (await $.fs.list(dir).catch(() => [])).map(entry => entry.name),
  )
  const project = await findProject($, dir)
  const order = await orderOf($, dir)
  for (const name of order) {
    if (names.has(`${name}.result`)) continue
    const block = (await readOr($, names, dir, `${name}.block`))?.trim()
    if (block) await probeAgent($, dir, project, name, block)
  }
  const now = await $.clock.now()
  const prs = await read($, prsAtom)
  const isDue =
    prs.dir !== dir ||
    prs.fetchedAt === null ||
    now - prs.fetchedAt >= PR_INTERVAL_MS
  if (!isDue) return
  await update($, prsAtom, all => ({
    dir,
    fetchedAt: now,
    byName: all.dir === dir ? all.byName : {},
  }))
  await fetchPrs($, dir, order, names, project)
}

let isProbing = false

export async function refreshBoard(
  $: EngineInterface,
  dir: string | null,
): Promise<void> {
  if (dir === null) {
    if ((await read($, boardAtom)) === null) return
    await update($, boardAtom, () => null)
    await $.ui.close({ id: BOARD_PANE }).catch(() => undefined)
    return
  }
  await writeBoard($, dir)
  if (isProbing || !(await isBoardShown($))) return
  isProbing = true
  try {
    await probeAll($, dir)
  } finally {
    isProbing = false
  }
  await writeBoard($, dir)
}

async function sendIssue(
  $: EngineInterface,
  dir: string,
  name: string,
  number: number,
  verdict: '直す' | '不要',
): Promise<void> {
  const sent = await $.prompt
    .submit({ text: `${name} ${number} は${verdict}`, asUser: true })
    .catch(() => ({ drop: '入力を受け付けませんでした' }))
  if (sent.drop !== undefined) {
    $.ui.toast(`送れませんでした: ${sent.drop}`)
    return
  }
  const key = issueKey(name, number)
  await update($, sentAtom, all => ({
    dir,
    keys: [...(all.dir === dir ? all.keys : []).filter(k => k !== key), key],
  }))
}

const ICON = { working: '●', needs: '▲', blocked: '▲', done: '✓' } as const
const ICON_COLOR = { working: YELLOW, needs: RED, blocked: RED, done: GREEN } as const
const PR_COLOR: Record<string, string> = { open: YELLOW, merged: GREEN }
const CI_MARK = {
  pass: { mark: '✓', color: GREEN },
  fail: { mark: '✗', color: RED },
  running: { mark: '●', color: YELLOW },
} as const

export async function drawBoard(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  dir: string | null,
) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const board = await read($, boardAtom)
  if (dir === null || board === null) return <Box />
  const sentAll = await read($, sentAtom)
  const sent = new Set(sentAll.dir === dir ? sentAll.keys : [])
  const openAll = await read($, issueOpenAtom)
  const opened = new Set(openAll.dir === dir ? openAll.keys : [])

  const colors = new Map<string, string>([['hub', BLUE]])
  board.order.forEach((name, i) =>
    colors.set(name, PALETTE[i % PALETTE.length] ?? FG),
  )
  const colorOf = (name: string) => colors.get(name) ?? FG
  const page = await read($, chatPageAtom)
  const offset = page.dir === dir ? page.offset : 0
  const end = Math.max(0, board.chat.length - offset)
  const { bodyRows } = e.props.scroll
  const cap = Math.max(1, Math.min(CHAT_MAX_SHOWN, Math.floor(bodyRows / 3)))
  const rowBudget = Math.max(1, Math.floor(bodyRows / 2) - 2)
  const candidates = board.chat.slice(Math.max(0, end - cap), end)
  const fromWidth = Math.max(0, ...candidates.map(line => widthOf(line.from)))
  const toWidth = Math.max(0, ...candidates.map(line => widthOf(line.to)))
  const msgColumns = Math.max(
    1,
    e.props.bodyColumns - 2 - (1 + 5 + 2 + fromWidth + 3 + toWidth + 1),
  )
  const chat: BoardChat[] = []
  let chatRows = 0
  for (const line of [...candidates].reverse()) {
    const rows = Math.max(1, Math.ceil(widthOf(line.msg) / msgColumns))
    if (chat.length > 0 && chatRows + rows > rowBudget) break
    chat.unshift(line)
    chatRows += rows
  }
  const hasOlder = end - chat.length > 0
  const hasNewer = offset > 0
  const chatCount = ` ${board.chat.length}件`
  const newer = hasNewer ? `  ↓ ${offset}件新しい` : ''
  const buttonWidth = (label: string) => 1 + widthOf(label)
  const chatRule = Math.max(
    1,
    e.props.bodyColumns -
      2 -
      widthOf(' ── chat ') -
      widthOf(newer) -
      widthOf(chatCount) -
      (hasOlder ? buttonWidth(OLDER) : 0) -
      (hasNewer ? buttonWidth(LATEST) : 0),
  )
  const { working, needs, done } = board.counts
  const title =
    board.project === '' ? 'orchestrator' : `${board.project} · orchestrator`

  const issueRow = (agent: BoardAgent, issue: BoardIssue) => {
    const key = issueKey(agent.name, issue.number)
    const canOpen = !issue.isChecked && issue.detail !== ''
    const isOpen = canOpen && opened.has(key)

    const isSent = sent.has(key)
    // The agents Box is keyed, so a hover without a scope would light every ▸ at once.
    const scope = `detail ${agent.name} ${issue.number}`.slice(0, 64)

    return (
      <Box flexDirection="row" gap={1} paddingLeft={2}>
        <Box flexShrink={0}>
          <Text color={issue.isChecked ? DIM : YELLOW}>{issue.isChecked ? '☑' : '☐'}</Text>
        </Box>
        <Box flexDirection="column" flexShrink={1} flexGrow={1}>
          <Box flexDirection="row" gap={1}>
            <Box flexShrink={0} width={1}>
              {canOpen && (
                <Button
                  key={`open\n${key}`}
                  label={isOpen ? 'Hide' : 'Details'}
                  plain
                  onPress={() => toggleIssue($, dir, key)}
                >
                  <Text color={DEEP_BLUE} hover={{ scope, color: BLUE, bold: true }}>
                    {isOpen ? '▾' : '▸'}
                  </Text>
                </Button>
              )}
            </Box>
            <Box flexShrink={1} flexGrow={1}>
              <Text color={issue.isChecked ? DIM : FG} strikethrough={issue.isChecked}>
                {issue.text}
              </Text>
            </Box>
          </Box>
          {isOpen && (
            <Box paddingLeft={2}>
              {/* Box has no one-sided border, so the rule is a clipped column of │ spanning the detail's height. */}
              <Box position="absolute" top={0} bottom={0} left={0} width={1} overflow="hidden">
                <Text color={DEEP_BLUE}>{RULE}</Text>
              </Box>
              <Text color={DIM}>{issue.detail}</Text>
            </Box>
          )}
        </Box>
        <Box flexDirection="row" flexShrink={0} gap={2}>
          {!issue.isChecked && isSent && <Text color={DIM}>送信済み</Text>}
          {!issue.isChecked && !isSent && (
            <Button
              key={`fix\n${key}`}
              label="Fix"
              plain
              onPress={() => sendIssue($, dir, agent.name, issue.number, '直す')}
            >
              <Text color={GREEN}>✓ Fix</Text>
            </Button>
          )}
          {!issue.isChecked && !isSent && (
            <Button
              key={`drop\n${key}`}
              label="Skip"
              plain
              onPress={() => sendIssue($, dir, agent.name, issue.number, '不要')}
            >
              <Text dimColor>✕ Skip</Text>
            </Button>
          )}
        </Box>
      </Box>
    )
  }

  const activityRow = (line: BoardActivity, i: number, all: BoardActivity[]) => (
    <Box flexDirection="row" paddingLeft={2}>
      <Text>
        <Text color={LINE}>{i === all.length - 1 ? '└' : '├'} </Text>
        <Text color={DIM}>{line.at}</Text>
        <Text color={i === 0 ? FG : DIM}>  {line.msg}</Text>
      </Text>
    </Box>
  )

  const agentBlock = (agent: BoardAgent) => {
    const todo = agent.issues.filter(issue => !issue.isChecked)
    const checked = agent.issues.filter(issue => issue.isChecked)
    const ci = agent.pr === undefined || agent.pr.ci === '-' ? null : CI_MARK[agent.pr.ci]

    return (
      <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text>
            <Text color={ICON_COLOR[agent.state]}>{ICON[agent.state]} </Text>
            <Text weight="bold" color={AQUA}>
              {agent.name}
            </Text>
          </Text>
          {agent.pr !== undefined && (
            <Text>
              <Text color={PR_COLOR[agent.pr.state] ?? DIM}>
                #{agent.pr.number} {agent.pr.state}
              </Text>
              {ci !== null && <Text color={ci.color}>  {ci.mark} CI</Text>}
            </Text>
          )}
        </Box>
        <Box paddingLeft={2}>
          {agent.state === 'needs' ? (
            <Text>
              <Text color={RED}>needs you</Text>
              <Text color={FG}>  {agent.waiting}</Text>
            </Text>
          ) : agent.state === 'blocked' ? (
            <Text color={RED}>確認待ちで止まっている</Text>
          ) : (
            <Text color={FG}>{agent.stage}</Text>
          )}
        </Box>
        {[...todo, ...checked].map(issue => issueRow(agent, issue))}
        {agent.state !== 'done' &&
          agent.activity.map((line, i, all) => activityRow(line, i, all))}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" paddingLeft={1}>
      <Box
        flexDirection="row"
        justifyContent="space-between"
        flexWrap="wrap"
        gap={1}
        paddingRight={1}
      >
        <Text weight="bold" color={BLUE}>
          {title}
        </Text>
        <Text>
          <Text color={YELLOW}>● {working} working</Text>
          <Text color={RED}>  ▲ {needs} needs you</Text>
          <Text color={GREEN}>  ✓ {done} done</Text>
        </Text>
      </Box>
      <Box key="agents" overflowY="scroll" flexDirection="column" paddingRight={3}>
        {board.agents.length === 0 && (
          <Box marginTop={1}>
            <Text color={DIM}>エージェントの起動を待っています</Text>
          </Box>
        )}
        {board.agents.map(agentBlock)}
      </Box>
      {board.chat.length > 0 && (
        <Box flexDirection="column" marginTop={1} paddingRight={1}>
          <Box flexDirection="row" gap={1}>
            <Text>
              <Text color={LINE}> ──</Text>
              <Text weight="bold" color={BLUE}>
                {' chat '}
              </Text>
              <Text color={LINE}>{'─'.repeat(chatRule)}</Text>
              <Text color={YELLOW}>{newer}</Text>
              <Text color={DIM}>{chatCount}</Text>
            </Text>
            {hasOlder && (
              <Button
                key="chat-older"
                label="Older"
                plain
                onPress={() => pageChat($, dir, chat.length)}
              >
                <Text dimColor>{OLDER}</Text>
              </Button>
            )}
            {hasNewer && (
              <Button
                key="chat-latest"
                label="Latest"
                plain
                onPress={() => pageChat($, dir, null)}
              >
                <Text dimColor>{LATEST}</Text>
              </Button>
            )}
          </Box>
          {chat.map(line => (
            <Box flexDirection="row">
              <Box flexShrink={0}>
                <Text>
                  <Text color={DIM}> {line.at}</Text>
                  <Text>  </Text>
                  <Text weight="bold" color={colorOf(line.from)}>
                    {padTo(line.from, fromWidth)}
                  </Text>
                  <Text color={colorOf(line.to)}>
                    {'  @'}
                    {padTo(line.to, toWidth)}{' '}
                  </Text>
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text color={FG}>{line.msg}</Text>
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}
