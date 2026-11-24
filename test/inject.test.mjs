/**
 * `lib/inject.js` 的单元测试：pre-step 改写、保留 source、只碰用户消息、降级诊断。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { applyWraps, registerWraps, DIAGNOSTIC_SOURCE_KIND } from '../lib/inject.js'

/** 造临时项目。 */
async function fixture(files) {
  const root = await mkdtemp(join(tmpdir(), 'wtw-'))
  await mkdir(join(root, '.git'), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return root
}

const WRAP_FILE = `version: 1
rules:
  - id: analyse
    match: ["分析"]
    template: |
      请按以下结构回应：
      1. 现象
      2. 根因
      <user>{{input}}</user>
`

/** 一条用户消息。 */
function userMessage(text, extra = {}) {
  return { id: 'u1', role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, ...extra }
}

/** 一条规则。 */
function rule(overrides = {}) {
  return {
    id: 'analyse',
    match: ['分析'],
    template: '请按结构回答：<user>{{input}}</user>',
    matchOn: 'leading',
    priority: 0,
    file: 'a.yaml',
    ...overrides,
  }
}

test('命中时改写用户消息，保留 source 与 id', () => {
  const message = userMessage('分析这个报错', { source: { kind: 'user', rpcId: 'r-9' } })
  const result = applyWraps({
    decision: { kind: 'enter', messages: [message], startsRequestSeries: true },
    rules: [rule()],
  })
  assert.equal(result.wrapped, 1)
  const out = result.decision.messages[0]
  assert.match(out.content[0].text, /请按结构回答/)
  assert.match(out.content[0].text, /分析这个报错/)
  assert.equal(out.source.rpcId, 'r-9', 'rpcId 必须保留，否则重发会被重复入库')
  assert.equal(out.id, 'u1')
  assert.equal(result.decision.startsRequestSeries, true, 'decision 其余字段必须保留')
})

test('未命中时消息原样放回（同一个对象）', () => {
  const message = userMessage('帮我看看这个')
  const result = applyWraps({ decision: { kind: 'enter', messages: [message] }, rules: [rule()] })
  assert.equal(result.wrapped, 0)
  assert.equal(result.decision.messages[0], message)
})

test('停用的规则不改写消息', () => {
  const message = userMessage('分析这个报错')
  const result = applyWraps({
    decision: { kind: 'enter', messages: [message] },
    rules: [rule({ enabled: false })],
  })
  assert.equal(result.wrapped, 0)
  assert.equal(result.decision.messages[0], message, '停用的规则不该动消息')
})

test('停用一条时其余规则照常生效', () => {
  const message = userMessage('分析这个报错')
  const result = applyWraps({
    decision: { kind: 'enter', messages: [message] },
    rules: [rule({ id: 'off', enabled: false }), rule({ id: 'on' })],
  })
  assert.equal(result.wrapped, 1)
  assert.equal(result.decision.messages[0].source.wrappedBy, 'on')
})

test('不碰非用户消息', () => {
  const messages = [
    { id: 'a', role: 'user', content: [{ type: 'text', text: '分析' }], source: { kind: 'runtime-context' } },
    { id: 'b', role: 'assistant', content: [{ type: 'text', text: '分析' }], source: { kind: 'model' } },
  ]
  const result = applyWraps({ decision: { kind: 'enter', messages }, rules: [rule()] })
  assert.equal(result.wrapped, 0)
  assert.equal(result.decision.messages[0], messages[0])
  assert.equal(result.decision.messages[1], messages[1])
})

test('reject 决策原样透传', () => {
  const result = applyWraps({ decision: { kind: 'reject' }, rules: [rule()] })
  assert.equal(result.decision.kind, 'reject')
  assert.equal(result.wrapped, 0)
})

test('已有插件包裹标记的消息不再包一层', () => {
  const message = userMessage('分析这个报错', { source: { kind: 'user', wrappedBy: 'analyse' } })
  const result = applyWraps({ decision: { kind: 'enter', messages: [message] }, rules: [rule()] })
  assert.equal(result.wrapped, 0, '幂等：同一条消息不该被重复包裹')
})

test('包裹后超过上限时放弃改写并给出原因', () => {
  const message = userMessage('分析这个报错')
  const result = applyWraps({
    decision: { kind: 'enter', messages: [message] },
    rules: [rule({ template: `${'x'.repeat(200)}{{input}}` })],
    maxWrappedChars: 50,
  })
  assert.equal(result.wrapped, 0)
  assert.equal(result.reason, 'too-long')
})

test('多条消息各自独立判定', () => {
  const messages = [userMessage('分析甲'), userMessage('无关的话'), userMessage('分析乙')]
  const result = applyWraps({ decision: { kind: 'enter', messages }, rules: [rule()] })
  assert.equal(result.wrapped, 2)
  assert.match(result.decision.messages[0].content[0].text, /请按结构回答/)
  assert.equal(result.decision.messages[1], messages[1])
  assert.match(result.decision.messages[2].content[0].text, /请按结构回答/)
})

test('registerWraps 注册 pre-step 监听器', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/a.yaml': WRAP_FILE })
  t.after(() => rm(root, { recursive: true, force: true }))
  const registered = []
  const ctx = {
    on: (name, listener, options) => {
      registered.push({ name, prepend: options?.prepend === true, listener })
      return () => {}
    },
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  await registerWraps(ctx, {
    configDirectory: '.dsh/word-trigger-wraps',
    maxConfigFileBytes: 65536,
    maxRules: 10,
    maxWrappedChars: 40000,
    defaultMatchOn: 'leading',
    quoteUntrusted: true,
    enabled: true,
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'agent/pre-step')
  assert.equal(registered[0].prepend, true)
})

test('enabled=false 时不注册', async () => {
  const registered = []
  const ctx = {
    on: name => (registered.push(name), () => {}),
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  await registerWraps(ctx, { enabled: false })
  assert.deepEqual(registered, [])
})

test('pre-step 端到端：命中即改写，未命中不动', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/a.yaml': WRAP_FILE })
  t.after(() => rm(root, { recursive: true, force: true }))
  let listener
  const ctx = {
    on: (_name, l) => {
      listener = l
      return () => {}
    },
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  await registerWraps(ctx, {
    configDirectory: '.dsh/word-trigger-wraps',
    maxConfigFileBytes: 65536,
    maxRules: 10,
    maxWrappedChars: 40000,
    defaultMatchOn: 'leading',
    quoteUntrusted: true,
    enabled: true,
  })
  const agent = { session: { header: { cwd: root } } }

  const hit = await listener(
    { agent, turn: 1, step: 1, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [userMessage('分析这个报错')] }),
  )
  assert.match(hit.messages[0].content[0].text, /请按以下结构回应/)
  assert.match(hit.messages[0].content[0].text, /分析这个报错/)

  const miss = await listener(
    { agent, turn: 1, step: 1, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [userMessage('随便聊聊')] }),
  )
  assert.equal(miss.messages[0].content[0].text, '随便聊聊')
})

test('词表写坏时不改消息，只追加一条可见诊断', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/bad.yaml': 'version: 1\nrules: [oops\n' })
  t.after(() => rm(root, { recursive: true, force: true }))
  let listener
  const ctx = {
    on: (_name, l) => {
      listener = l
      return () => {}
    },
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  await registerWraps(ctx, {
    configDirectory: '.dsh/word-trigger-wraps',
    maxConfigFileBytes: 65536,
    maxRules: 10,
    maxWrappedChars: 40000,
    defaultMatchOn: 'leading',
    quoteUntrusted: true,
    enabled: true,
  })
  const agent = { session: { header: { cwd: root } } }
  const decision = await listener(
    { agent, turn: 1, step: 1, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [userMessage('分析这个报错')] }),
  )
  assert.equal(decision.messages[0].content[0].text, '分析这个报错', '词表坏了就不能乱改用户的话')
  const diagnostics = decision.messages.filter(message => message.source.kind === DIAGNOSTIC_SOURCE_KIND)
  assert.equal(diagnostics.length, 1)
  assert.match(diagnostics[0].content[0].text, /bad\.yaml/)
})

test('signal 已中止时不改写', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/a.yaml': WRAP_FILE })
  t.after(() => rm(root, { recursive: true, force: true }))
  let listener
  const ctx = {
    on: (_name, l) => {
      listener = l
      return () => {}
    },
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  await registerWraps(ctx, {
    configDirectory: '.dsh/word-trigger-wraps',
    maxConfigFileBytes: 65536,
    maxRules: 10,
    maxWrappedChars: 40000,
    defaultMatchOn: 'leading',
    quoteUntrusted: true,
    enabled: true,
  })
  const agent = { session: { header: { cwd: root } } }
  const decision = await listener(
    { agent, turn: 1, step: 1, signal: { aborted: true } },
    async () => ({ kind: 'enter', messages: [userMessage('分析这个报错')] }),
  )
  assert.equal(decision.messages[0].content[0].text, '分析这个报错')
})
