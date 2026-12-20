import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Decision, Summary } from '../types'

const DIR = /\/[^\s"'`]*\/orchestrator\.[A-Za-z0-9]{6}(?![A-Za-z0-9])/
const CREATE = /\bmktemp\b[^\n]*orchestrator\.XXXXXX/
const SHOWN = 8
const ALERT = '#ff9e3b'
const ACCENT = '#e6c384'
const TASK = '#8ba4b0'
const MUTED = '#a6a69c'
const LINE = '#625e5a'

type Row = { d: Decision; n: number }

const dirAtom = atom(
  { plugin: 'needs-you', key: 'dir' } as const,
  null,
)
const decisionsAtom = atom(
  { plugin: 'needs-you', key: 'decisions' } as const,
  [],
  { shape: 'decisions-2' },
)
const expandedAtom = atom(
  { plugin: 'needs-you', key: 'expanded' } as const,
  [],
  { shape: 'expanded-1' },
)
const answeredAtom = atom(
  { plugin: 'needs-you', key: 'answered' } as const,
  [],
  { shape: 'answered-1' },
)

const summaryAtom = atom(
  { plugin: 'needs-you', key: 'summary' } as const,
  { running: 0, done: 0 },
  { shape: 'summary-1' },
)

const pendingAtom = atom(
  { plugin: 'needs-you', key: 'pending' } as const,
  [],
  { shape: 'pending-1' },
)

const keyOf = (d: Decision): string => `${d.name}\n${d.waiting}`

async function lines($: EngineInterface, path: string): Promise<string[]> {
  return (await $.fs.read(path)).split('\n').map(line => line.trim())
}

type Scan = { decisions: Decision[]; summary: Summary }

const HUB = 'orchestrator'

function parse(name: string, task: string, rows: string[]): Decision[] {
  return rows.filter(Boolean).map(line => {
    const [waiting = '', ...context] = line.split('\t')
    return {
      name,
      task,
      waiting: waiting.trim(),
      context: context.join(' ').trim(),
    }
  })
}

async function scan($: EngineInterface, dir: string): Promise<Scan> {
  const entries = await $.fs.list(dir)
  const names = new Set(entries.map(entry => entry.name))
  const order = names.has('order')
    ? (await lines($, `${dir}/order`)).filter(Boolean)
    : entries
        .filter(entry => entry.name.endsWith('.md'))
        .sort((a, b) => a.mtimeMs - b.mtimeMs)
        .map(entry => entry.name.slice(0, -'.md'.length))

  const decisions: Decision[] = names.has('decisions')
    ? parse(HUB, 'オーケストレータ', await lines($, `${dir}/decisions`))
    : []
  const summary: Summary = { running: 0, done: 0 }
  for (const name of order) {
    if (names.has(`${name}.result`)) {
      summary.done += 1
      continue
    }
    summary.running += 1
    if (!names.has(`${name}.status`)) continue
    const heading = names.has(`${name}.md`)
      ? ((await lines($, `${dir}/${name}.md`))[0] ?? '').replace(/^#*\s*/, '')
      : ''
    const rows = (await lines($, `${dir}/${name}.status`)).slice(1)
    decisions.push(...parse(name, heading || name, rows))
  }

  return { decisions, summary }
}

async function refresh($: EngineInterface): Promise<void> {
  const pending = await read($, pendingAtom)
  if (pending.length > 0) {
    await update($, pendingAtom, () => [])
    for (const text of pending) void $.prompt.submit({ text })
  }

  const dir = await read($, dirAtom)
  if (dir === null) return

  const exists = await $.fs.list(dir).then(
    () => true,
    () => false,
  )
  if (!exists) {
    await update($, dirAtom, () => null)
    await update($, decisionsAtom, () => [])
    await update($, summaryAtom, () => ({ running: 0, done: 0 }))
    await update($, answeredAtom, () => [])
    await update($, expandedAtom, () => [])
    return
  }

  const scanned = await scan($, dir).catch(() => null)
  if (scanned === null) return
  await update($, summaryAtom, () => scanned.summary)
  const found = scanned.decisions
  const live = new Set(found.map(keyOf))
  const answered = (await read($, answeredAtom)).filter(key => live.has(key))
  await update($, answeredAtom, () => answered)
  await update($, expandedAtom, list => list.filter(key => live.has(key)))

  const decisions = found.filter(d => !answered.includes(keyOf(d)))
  const before = new Set((await read($, decisionsAtom)).map(keyOf))
  const added = decisions.filter(d => !before.has(keyOf(d)))
  if (added.length > 0) {
    $.ui.toast(`判断待ち: ${[...new Set(added.map(d => d.name))].join(', ')}`)
  }
  await update($, decisionsAtom, () => decisions)
}

async function send(
  $: EngineInterface,
  answers: { decision: Decision; text: string }[],
): Promise<string> {
  const dir = await read($, dirAtom)
  const first = answers[0]
  if (dir === null || first === undefined) return '送る答えがありません'

  const name = first.decision.name
  const message = `判断への答え: ${answers
    .map(a => `「${a.decision.waiting}」→ ${a.text}`)
    .join(' / ')}`
  if (name === HUB) {
    await update($, pendingAtom, list => [...list, message])
  } else {
    const block = (await $.fs.read(`${dir}/${name}.block`)).trim()
    const sent = await $.process.run(['rex', 'send', '-b', block, message])
    if (sent.exitCode !== 0) return `送れませんでした: ${sent.stderr.trim()}`
    await $.clock.sleep(1000)
    await $.process.run(['rex', 'send', '-b', block, '\r'])
  }

  const keys = answers.map(a => keyOf(a.decision))
  await update($, answeredAtom, list => [...list, ...keys])
  await update($, decisionsAtom, list =>
    list.filter(d => !keys.includes(keyOf(d))),
  )

  return `${name} に送りました: ${message}`
}

function template(name: string, decisions: Decision[]): string {
  const lines = decisions
    .filter(d => d.name === name)
    .map(d => `- ${d.waiting} → `)

  return `/answer ${name}\n${lines.join('\n')}`
}

async function answer($: EngineInterface, args: string): Promise<string> {
  const decisions = await read($, decisionsAtom)
  const [head = '', ...rest] = args.trim().split('\n')
  const one = head.match(/^(\d+)\s+(.+)$/)

  if (one !== null) {
    const decision = decisions[Number(one[1]) - 1]
    if (decision === undefined) return `${one[1]} 番の判断はありません`

    return send($, [{ decision, text: (one[2] ?? '').trim() }])
  }

  const name = head.trim()
  const mine = decisions.filter(d => d.name === name)
  if (name === '' || mine.length === 0) {
    return '使い方: /answer <番号> <答え>、または帯のタスク名を選んで答えを書く'
  }

  const answers = rest.flatMap(line => {
    const [question = '', ...text] = line.replace(/^\s*-\s*/, '').split('→')
    const decision = mine.find(d => d.waiting === question.trim())
    const reply = text.join('→').trim()

    return decision !== undefined && reply !== ''
      ? [{ decision, text: reply }]
      : []
  })
  if (answers.length === 0) return '答えが書かれていません（→ の後ろに書く）'

  return send($, answers)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'answer',
      description:
        'orchestrator の判断待ちに答える: /answer <番号> <答え>、または /answer <タスク> と各行の答え',
    })
    $.clock.every(3000, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'answer' }, async ($, e) => ({
    text: await answer($, e.args),
  }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    try {
      if (!CREATE.test(e.command)) return ran
      const found = JSON.stringify(ran.result ?? '').match(DIR)
      if (found !== null && found[0] !== (await read($, dirAtom))) {
        await update($, dirAtom, () => found[0])
        await refresh($)
      }
    } catch {}

    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const decisions = await read($, decisionsAtom)
    if (e.props.hasSurvey) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    if (decisions.length === 0) {
      const { running, done } = await read($, summaryAtom)
      if (running + done === 0) return next(e)

      return (
        <Box flexDirection="row" gap={1} paddingX={1}>
          <Text color={TASK}>◆ 判断待ちなし</Text>
          <Text color={LINE}>·</Text>
          <Text color={MUTED}>
            {running > 0 ? `${running}タスク作業中` : 'すべて完了'}
          </Text>
          {running > 0 && done > 0 && (
            <>
              <Text color={LINE}>·</Text>
              <Text color={MUTED}>{done}完了</Text>
            </>
          )}
        </Box>
      )
    }
    const expanded = await read($, expandedAtom)
    const digits = String(decisions.length).length
    const groups: { name: string; task: string; rows: Row[] }[] = []
    decisions.slice(0, SHOWN).forEach((d, i) => {
      const last = groups.at(-1)
      const row = { d, n: i + 1 }
      if (last?.name === d.name) last.rows.push(row)
      else groups.push({ name: d.name, task: d.task, rows: [row] })
    })
    const taskCount = new Set(decisions.map(d => d.name)).size

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={ALERT}
        paddingX={1}
      >
        <Box flexDirection="row" gap={1}>
          <Text weight="semibold" color={ALERT}>
            ◆ 判断待ち
          </Text>
          <Text weight="semibold">{decisions.length}件</Text>
          <Text color={LINE}>·</Text>
          <Text color={MUTED}>{taskCount}タスク</Text>
        </Box>
        {groups.map(group => (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" gap={1}>
              <Text weight="semibold" color={TASK}>
                {group.name}
              </Text>
              <Text color={MUTED}>{group.task}</Text>
              <Button
                key={`task\n${group.name}`}
                onPress={() =>
                  void $.prompt.fill({
                    text: template(group.name, decisions),
                    mode: 'replace',
                  })
                }
              >
                <Text color={ACCENT}>⏎ まとめて答える</Text>
              </Button>
            </Box>
            {group.rows.map(({ d, n }, j) => {
              const isLast = j === group.rows.length - 1
              const isOpen = expanded.includes(keyOf(d))

              return (
                <Box flexDirection="column" paddingLeft={1}>
                  <Box flexDirection="row" gap={1}>
                    <Text color={LINE}>{isLast ? '└' : '├'}</Text>
                    <Button
                      key={keyOf(d)}
                      onPress={() =>
                        void $.prompt.fill({
                          text: `/answer ${n} `,
                          mode: 'replace',
                        })
                      }
                    >
                      <Text color={ACCENT}>{String(n).padStart(digits)}</Text>
                      <Text>  {d.waiting}</Text>
                    </Button>
                    <Button
                      key={`toggle\n${keyOf(d)}`}
                      onPress={() =>
                        void update($, expandedAtom, list =>
                          isOpen
                            ? list.filter(key => key !== keyOf(d))
                            : [...list, keyOf(d)],
                        )
                      }
                    >
                      <Text color={d.context === '' ? LINE : ACCENT}>
                        {isOpen ? '−' : '+'}
                      </Text>
                    </Button>
                  </Box>
                  {isOpen && (
                    <Box flexDirection="row">
                      <Text color={LINE}>
                        {isLast ? ' ' : '│'}
                        {' '.repeat(digits + 2)}╰{' '}
                      </Text>
                      <Box flexShrink={1}>
                        <Text color={MUTED}>
                          {d.context === '' ? '背景は書かれていません' : d.context}
                        </Text>
                      </Box>
                    </Box>
                  )}
                </Box>
              )
            })}
          </Box>
        ))}
        {decisions.length > SHOWN && (
          <Text color={MUTED}>… ほか {decisions.length - SHOWN}件</Text>
        )}
        <Box marginTop={1}>
          <Text color={LINE}>
            + 背景を開く · 番号 1件ずつ答える · ⏎ タスクごとにまとめて答える
          </Text>
        </Box>
      </Box>
    )
  })
}
