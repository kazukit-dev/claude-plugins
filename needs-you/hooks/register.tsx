import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Asked, Decision, Summary } from '../types'
import { BOARD_PANE, BOARD_TITLE, drawBoard, refreshBoard } from './board'

const DIR = /\/[^\s"'`]*\/orchestrator\.[A-Za-z0-9]{6}(?![A-Za-z0-9])/
const CREATE = /\bmktemp\b[^\n]*orchestrator\.XXXXXX/
const SHOWN = 8
const ALERT = '#ff9e3b'
const ACCENT = '#e6c384'
const TASK = '#8ba4b0'
const MUTED = '#a6a69c'
const LINE = '#625e5a'

type Row = { d: Decision; label: string }
type Listed = { delegated: Row[]; own: Row[] }
type Answer = { decision: Decision; text: string }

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

const askedAtom = atom(
  { plugin: 'needs-you', key: 'asked' } as const,
  { lastId: 0, decisions: [] },
  { shape: 'asked-1' },
)

const keyOf = (d: Decision): string => `${d.name}\n${d.waiting}`

const messageOf = (answers: { waiting: string; text: string }[]): string =>
  `判断への答え: ${answers
    .map(a => `「${a.waiting}」→ ${a.text}`)
    .join(' / ')}`

const updateAsked = (
  $: EngineInterface,
  change: (asked: Asked) => Asked,
): Promise<Asked> => update($, askedAtom, change, { lasts: 'transcript' })

async function lines($: EngineInterface, path: string): Promise<string[]> {
  return (await $.fs.read(path)).split('\n').map(line => line.trim())
}

type Scan = { decisions: Decision[]; summary: Summary }

const HUB = 'orchestrator'
const SELF = 'このセッション'

const TOOL_DESCRIPTION = `ユーザーにしか決められない判断を、プロンプトの上の帯に並べる。作業は止まらず、ユーザーは好きなときに答える。

- 仕様、公開 API、取り消せない操作など、答えがなくても進められる作業が残っている判断に使う。答えがないと何も進められないなら AskUserQuestion を使う
- 呼ぶたびに一覧を丸ごと置き換える。まだ答えのない判断はすべて、前と同じ文で渡す
- 答えは「判断への答え: 「<判断>」→ <答え>」の形でこのセッションへの入力として届き、その判断は帯から消える。会話の中で決まった判断や要らなくなった判断は、除いて渡し直す。なくなれば空の配列を渡す
- 帯が見えない環境もあるので、残っている判断は最後の返答にも短く書く
- 判断を書く場所（ファイルなど）を依頼やスキルで指定されているときは、そこに書き、このツールは使わない`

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

async function sendReplies($: EngineInterface): Promise<void> {
  const { decisions } = await read($, askedAtom)
  const replied = decisions.flatMap(({ id, waiting, reply }) =>
    reply === undefined ? [] : [{ id, waiting, text: reply }],
  )
  if (replied.length === 0) return

  const sent = await $.prompt
    .submit({ text: messageOf(replied), asUser: true })
    .catch(() => ({ drop: '入力を受け付けませんでした' }))
  const isReplied = (d: { id: string; waiting: string }) =>
    replied.some(r => r.id === d.id && r.waiting === d.waiting)
  if (sent.drop === undefined) {
    await updateAsked($, asked => ({
      ...asked,
      decisions: asked.decisions.filter(d => !isReplied(d)),
    }))
    return
  }

  await updateAsked($, asked => ({
    ...asked,
    decisions: asked.decisions.map(({ reply, ...d }) =>
      reply === undefined || isReplied(d) ? d : { ...d, reply },
    ),
  }))
  $.ui.toast(`答えを送れませんでした: ${sent.drop}`)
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
  const asked = await read($, askedAtom)
  const live = new Set([...found, ...asked.decisions].map(keyOf))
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

async function tickBoard($: EngineInterface): Promise<void> {
  await refreshBoard($, await read($, dirAtom))
}

async function resolvePath($: EngineInterface, given: string): Promise<string> {
  const trimmed = given.length > 1 ? given.replace(/\/+$/, '') : given
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    const home = (await $.env.get('HOME')) ?? ''

    return home + trimmed.slice(1)
  }
  if (trimmed.startsWith('/')) return trimmed

  return `${await $.session.cwd()}/${trimmed}`
}

async function listed($: EngineInterface): Promise<Listed> {
  const decisions = await read($, decisionsAtom)
  const asked = await read($, askedAtom)

  return {
    delegated: decisions.map((d, i) => ({ d, label: String(i + 1) })),
    own: asked.decisions
      .filter(d => d.reply === undefined)
      .map(d => ({ d, label: d.id })),
  }
}

async function send(
  $: EngineInterface,
  answers: Answer[],
): Promise<string> {
  const first = answers[0]
  if (first === undefined) return '送る答えがありません'

  const name = first.decision.name
  const message = messageOf(
    answers.map(a => ({ waiting: a.decision.waiting, text: a.text })),
  )
  if (name === SELF) {
    const replies = new Map(answers.map(a => [keyOf(a.decision), a.text]))
    await updateAsked($, asked => ({
      ...asked,
      decisions: asked.decisions.map(d => {
        const reply = replies.get(keyOf(d))

        return reply === undefined ? d : { ...d, reply }
      }),
    }))

    return `${name} に送ります: ${message}`
  }
  if (name === HUB) {
    await update($, pendingAtom, list => [...list, message])
  } else {
    const dir = await read($, dirAtom)
    if (dir === null) return '送る答えがありません'
    const block = (await $.fs.read(`${dir}/${name}.block`)).trim()
    // 改行を残さない。rex send は端末への入力としてそのまま流すので、途中で送信されうる
    const line = message.replace(/\s*\n\s*/g, ' ')
    const sent = await $.process.run(['rex', 'send', '-b', block, line])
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

function parseAnswers(
  decisions: Decision[],
  rows: string[],
): { answers: Answer[]; unmatched: string[] } {
  const longestFirst = [...decisions].sort(
    (a, b) => b.waiting.length - a.waiting.length,
  )
  const answers: Answer[] = []
  const unmatched: { text: string }[] = []
  let current: { text: string } | undefined
  for (const row of rows) {
    const line = row.replace(/^\s*-\s*/, '')
    const decision = longestFirst.find(
      d =>
        line.startsWith(d.waiting) &&
        /^\s*→/.test(line.slice(d.waiting.length)),
    )
    if (decision !== undefined) {
      const text = line.slice(decision.waiting.length).replace(/^\s*→/, '')
      const found = { decision, text }
      answers.push(found)
      current = found
    } else if (/^\s*-\s.*→/.test(row)) {
      current = { text: row }
      unmatched.push(current)
    } else if (current !== undefined) {
      current.text += `\n${row}`
    }
  }

  return {
    answers: answers
      .map(a => ({ ...a, text: a.text.trim() }))
      .filter(a => a.text !== ''),
    unmatched: unmatched
      .map(u => u.text.trim())
      .filter(text => !text.endsWith('→')),
  }
}

async function answer($: EngineInterface, args: string): Promise<string> {
  const { delegated, own } = await listed($)
  const rows = [...delegated, ...own]
  const one = args.trim().match(/^(L?\d+)\s+([\s\S]+)$/)

  if (one !== null) {
    const decision = rows.find(row => row.label === one[1])?.d
    if (decision === undefined) return `${one[1]} の判断はありません`

    return send($, [{ decision, text: one[2] ?? '' }])
  }

  const [head = '', ...rest] = args.trim().split('\n')
  const name = head.trim()
  const mine = rows.map(row => row.d).filter(d => d.name === name)
  if (name === '' || (mine.length === 0 && rest.length === 0)) {
    return '使い方: /answer <番号か ID> <答え>、または帯の「まとめて答える」を選んで答えを書く'
  }

  const { answers, unmatched } = parseAnswers(mine, rest)
  const results = answers.length === 0 ? [] : [await send($, answers)]
  if (unmatched.length > 0) {
    results.push(`次の答えは送っていません: ${unmatched.join('\n')}`)
  }

  return results.length === 0
    ? '答えが書かれていません（→ の後ろに書く）'
    : results.join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'answer',
      description:
        '判断待ちに答える: /answer <番号か ID> <答え>。まとめて答えるときは、帯の「まとめて答える」を選ぶ',
    })
    await $.command.register({
      name: 'board',
      description:
        'orchestrator の状況表をペインで開く。/board <dir> で作業用フォルダを指定できる',
      argumentHint: '[dir]',
    })
    let isSending = false
    $.clock.every(3000, () => {
      void refresh($).finally(() => tickBoard($))
      if (isSending) return
      isSending = true
      void sendReplies($).finally(() => {
        isSending = false
      })
    })
    await $.tool.register({
      name: 'set_decisions',
      description: TOOL_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                waiting: {
                  type: 'string',
                  description: '決めてほしいこと。1行で書く',
                },
                context: {
                  type: 'string',
                  description:
                    'なぜ決める必要があるか、選択肢、推奨とその理由',
                },
              },
              required: ['waiting', 'context'],
            },
          },
        },
        required: ['decisions'],
      },
      isDeferred: false,
    })

    return next(e)
  })

  on('command.run', { command: 'answer' }, async ($, e) => ({
    text: await answer($, e.args),
  }))

  on('command.run', { command: 'board' }, async ($, e) => {
    const given = e.args.trim()
    if (given !== '') {
      const path = await resolvePath($, given)
      const exists = await $.fs.list(path).then(
        () => true,
        () => false,
      )
      if (!exists) return { text: `${given} が見つかりません` }
      await update($, dirAtom, () => path)
      await refresh($)
    }
    if ((await read($, dirAtom)) === null) {
      return {
        text: '仲介役の作業用フォルダが見つかりません。/board <dir> で指定できます',
      }
    }
    await $.ui.open({ id: BOARD_PANE, title: BOARD_TITLE })
    void tickBoard($)

    return { text: '状況表を開きました' }
  })

  on('ui.render', { component: 'Pane', requestId: BOARD_PANE }, async ($, e) =>
    drawBoard($, e, await read($, dirAtom)),
  )

  on(
    'tool.call',
    { tool: 'mcp__needs-you__set_decisions' },
    async ($, e) => {
      if (e.agentId !== undefined) {
        return {
          deny: 'サブエージェントからは使えない。判断は報告に書いて、呼び出し元に渡す',
        }
      }
      const given = e.decisions.map(d => ({
        name: SELF,
        task: '',
        waiting: d.waiting.replace(/\s+/g, ' ').trim(),
        context: d.context.trim(),
      }))
      const waitings = given.map(d => d.waiting)
      if (waitings.includes('')) {
        return {
          deny: 'waiting が空の判断がある。何を決めてほしいかを書いて、一覧を渡し直す',
        }
      }
      const repeated = waitings.find((w, i) => waitings.indexOf(w) !== i)
      if (repeated !== undefined) {
        return {
          deny: `「${repeated}」が複数ある。どれへの答えか区別できる文に直して、一覧を渡し直す`,
        }
      }

      const asked = await updateAsked($, ({ lastId, decisions }) => {
        const replied = decisions.filter(d => d.reply !== undefined)
        const open = given.filter(
          d => !replied.some(r => r.waiting === d.waiting),
        )
        const ids = new Map(decisions.map(d => [d.waiting, d.id]))
        const added = open.filter(d => !ids.has(d.waiting))

        return {
          lastId: lastId + added.length,
          decisions: [
            ...replied,
            ...open.map(d => ({
              ...d,
              id: ids.get(d.waiting) ?? `L${lastId + added.indexOf(d) + 1}`,
            })),
          ],
        }
      })
      const count = asked.decisions.filter(d => d.reply === undefined).length

      return {
        result:
          count === 0
            ? '帯を空にした'
            : `${count}件を帯に出した。待たずに作業を続ける`,
      }
    },
  ).catch(() => ({
    deny: 'decisions は { waiting, context } の配列で渡す',
  }))

  on(
    'tool.offer',
    { tool: 'mcp__needs-you__set_decisions' },
    ($, e, next) =>
      e.agentId === undefined ? next(e) : { isOffered: false },
  )

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    try {
      if (!CREATE.test(e.command)) return ran
      const found = JSON.stringify(ran.result ?? '').match(DIR)
      if (found !== null && found[0] !== (await read($, dirAtom))) {
        await update($, dirAtom, () => found[0])
        await refresh($)
        await $.ui
          .open({ id: BOARD_PANE, title: BOARD_TITLE })
          .catch(() => undefined)
        void tickBoard($)
      }
    } catch {}

    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { delegated, own } = await listed($)
    if (e.props.hasSurvey) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    const rows = [...delegated, ...own]
    if (rows.length === 0) {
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
    const shown = [...delegated.slice(0, SHOWN), ...own.slice(0, SHOWN)]
    const hidden = rows.length - shown.length
    const digits = Math.max(...rows.map(row => row.label.length))
    const groups: { name: string; task: string; rows: Row[] }[] = []
    shown.forEach(row => {
      const { d } = row
      const last = groups.at(-1)
      if (last?.name === d.name) last.rows.push(row)
      else groups.push({ name: d.name, task: d.task, rows: [row] })
    })
    const taskCount = new Set(delegated.map(row => row.d.name)).size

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
          <Text weight="semibold">{rows.length}件</Text>
          {taskCount > 0 && (
            <>
              <Text color={LINE}>·</Text>
              <Text color={MUTED}>{taskCount}タスク</Text>
            </>
          )}
        </Box>
        {groups.map(group => (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" gap={1}>
              <Text weight="semibold" color={TASK}>
                {group.name}
              </Text>
              {group.task !== '' && <Text color={MUTED}>{group.task}</Text>}
              <Button
                key={`task\n${group.name}`}
                onPress={() =>
                  void $.prompt.fill({
                    text: template(
                      group.name,
                      rows.map(row => row.d),
                    ),
                    mode: 'replace',
                  })
                }
              >
                <Text color={ACCENT}>⏎ まとめて答える</Text>
              </Button>
            </Box>
            {group.rows.map(({ d, label }, j) => {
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
                          text: `/answer ${label} `,
                          mode: 'replace',
                        })
                      }
                    >
                      <Text color={ACCENT}>{label.padStart(digits)}</Text>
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
        {hidden > 0 && <Text color={MUTED}>… ほか {hidden}件</Text>}
        <Box marginTop={1}>
          <Text color={LINE}>
            + 背景を開く · 番号・ID 1件ずつ答える · ⏎ まとめて答える
          </Text>
        </Box>
      </Box>
    )
  })
}
