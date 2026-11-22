/**
 * 真实 Session 集成测试：包裹后的消息确实成为模型可见内容，且 rpcId 不丢。
 *
 * 运行（工作目录必须是 deepseek-harness）：
 *   cd deepseek-harness
 *   node --import tsx/esm ../dsh-word-trigger-wraps/test/session.integration.test.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const harnessRoot = join(process.cwd())

/**
 * 本测试要引 harness 源码，只有在 deepseek-harness 目录下运行才有意义。
 * 被 `node --test test/*.test.mjs` 顺带扫到时应跳过而不是报错。
 */
const runnable = harnessRoot.endsWith('deepseek-harness')
if (!runnable) {
  test('真实 Session 集成测试（需在 deepseek-harness 目录下运行，已跳过）', t => {
    t.skip(`当前目录是 ${harnessRoot}；请改用 cd deepseek-harness && node --import tsx/esm ../dsh-word-trigger-wraps/test/session.integration.test.mjs`)
  })
}

const modules = runnable
  ? {
      ...await import(pathToFileURL(join(harnessRoot, 'packages/core/session/src/index.ts')).href),
      ...await import(pathToFileURL(join(harnessRoot, '..', 'dsh-word-trigger-wraps', 'lib', 'inject.js')).href),
    }
  : undefined
const { Session, SessionId, SESSION_FORMAT_VERSION, registerWraps } = modules ?? {}

const WRAP_FILE = `version: 1
rules:
  - id: analyse
    match: ["分析"]
    template: |
      请按以下结构回应：
      1. 现象与复现条件
      2. 根因
      3. 修复方案
      <user>{{input}}</user>
`

/** 造临时项目目录，含 `.git` 与词表。 */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wtw-int-'))
  await mkdir(join(root, '.git'), { recursive: true })
  const dir = join(root, '.dsh/word-trigger-wraps')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'a.yaml'), WRAP_FILE, 'utf8')
  return root
}

/** 建一个空会话，header 带上 cwd。 */
function buildSession(cwd) {
  const raw = `wtw-${Math.random().toString(36).slice(2)}`
  return Session.create(SessionId(raw), undefined, {
    version: SESSION_FORMAT_VERSION,
    id: raw,
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  })
}

/** 只收集 pre-step 监听器的伪 ctx。 */
function harness() {
  const listeners = []
  const ctx = {
    on: (_name, listener) => {
      listeners.push(listener)
      return () => {}
    },
    get: () => undefined,
    fiber: { assertActive: () => {} },
  }
  return { ctx, listeners }
}

const CONFIG = {
  configDirectory: '.dsh/word-trigger-wraps',
  maxRules: 10,
  maxConfigFileBytes: 65536,
  maxWrappedChars: 40000,
  defaultMatchOn: 'leading',
  quoteUntrusted: true,
  enabled: true,
}

/** 跑一次 pre-step 并把结果落盘。 */
async function runPreStep(session, listener, message) {
  const decision = await listener(
    { agent: { session }, turn: 1, step: 1, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [message] }),
  )
  for (const out of decision.messages) session.append('user/message', out, { surfaceOp: 'append' })
  return decision
}

/** 一条用户消息。 */
function userMessage(text, extra = {}) {
  return { id: `u-${Math.random().toString(36).slice(2)}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, ...extra }
}

const skipWhenNotRunnable = runnable ? test : () => {}

skipWhenNotRunnable('命中的用户消息被包裹，且模型可见内容含模板', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, listeners } = harness()
  await registerWraps(ctx, CONFIG)
  const session = buildSession(root)

  await runPreStep(session, listeners[0], userMessage('分析这个报错'))

  const derived = session.deriveMessages()
  const last = derived.at(-1)
  assert.equal(last.role, 'user')
  assert.match(last.content[0].text, /请按以下结构回应/)
  assert.match(last.content[0].text, /分析这个报错/)
})

skipWhenNotRunnable('未命中的用户消息原样进入历史', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, listeners } = harness()
  await registerWraps(ctx, CONFIG)
  const session = buildSession(root)

  await runPreStep(session, listeners[0], userMessage('随便聊聊这个项目'))

  const last = session.deriveMessages().at(-1)
  assert.equal(last.content[0].text, '随便聊聊这个项目')
})

skipWhenNotRunnable('rpcId 在改写后保留，重发不会被当成新消息', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, listeners } = harness()
  await registerWraps(ctx, CONFIG)
  const session = buildSession(root)

  await runPreStep(session, listeners[0], userMessage('分析这个报错', { source: { kind: 'user', rpcId: 'rpc-42' } }))

  const persisted = session.snapshotEvents().filter(event => event.type === 'user/message')
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].data.source.rpcId, 'rpc-42')
  assert.equal(persisted[0].data.source.wrappedBy, 'analyse')
})

skipWhenNotRunnable('插件注入的上下文消息不被改写', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, listeners } = harness()
  await registerWraps(ctx, CONFIG)
  const session = buildSession(root)

  const injected = {
    id: 'ctx-1',
    role: 'user',
    content: [{ type: 'text', text: '分析这份环境上下文' }],
    source: { kind: 'runtime-context' },
  }
  await runPreStep(session, listeners[0], injected)

  const last = session.deriveMessages().at(-1)
  assert.equal(last.content[0].text, '分析这份环境上下文', '插件上下文不属于用户亲手打的字')
})
