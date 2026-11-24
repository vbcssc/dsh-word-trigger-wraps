/**
 * `lib/routes.js` 的单元测试：同源校验、读写词表、路径约束。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { isTrustedWrite, readJsonBody, handleGet, handleSave, resolveTarget, MAX_BODY_BYTES } from '../lib/routes.js'

/** 造临时项目。 */
async function fixture(files = {}) {
  const root = await mkdtemp(join(tmpdir(), 'wtw-r-'))
  await mkdir(join(root, '.git'), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return root
}

const WRAP = `version: 1
rules:
  - id: analyse
    match: ["分析"]
    template: |-
      请按结构回答：<user>{{input}}</user>
`

/** 造一个假的 req：只带 headers 与 body。 */
function req({ method = 'GET', headers = {}, body } = {}) {
  return {
    method,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(body, 'utf8')
    },
  }
}

/** 造一个记录响应的 res。 */
function res() {
  const record = { status: 0, payload: undefined }
  return {
    record,
    writeHead(status) { record.status = status },
    end(text) { record.payload = text === undefined ? undefined : JSON.parse(text) },
  }
}

test('同源校验：跨站请求一律被拒，同源与无 origin 放行', () => {
  // 跨站读也要拒：词表属于项目内容，没有理由让别的站点把规则读走。
  assert.equal(isTrustedWrite(req({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })), false)
  assert.equal(isTrustedWrite(req({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } })), false)
  assert.equal(isTrustedWrite(req({ method: 'POST', headers: { origin: 'https://evil.test', host: '127.0.0.1:3080' } })), false)
  assert.equal(isTrustedWrite(req({ method: 'POST', headers: { origin: 'http://127.0.0.1:3080', host: '127.0.0.1:3080' } })), true)
  assert.equal(isTrustedWrite(req({ method: 'POST' })), true)
})

test('请求体超限抛错，非法 JSON 抛错', async () => {
  await assert.rejects(() => readJsonBody(req({ body: 'x'.repeat(MAX_BODY_BYTES + 10) })), /413|too large|超/)
  await assert.rejects(() => readJsonBody(req({ body: '{oops' })), /400|invalid|非法/)
})

test('空体解析为空对象', async () => {
  assert.deepEqual(await readJsonBody(req({})), {})
})

test('resolveTarget 只接受存在的项目根下的相对目录', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = await resolveTarget(root, '.dsh/word-trigger-wraps')
  assert.equal(target.directory, join(root, '.dsh/word-trigger-wraps'))
  assert.equal(target.file, join(root, '.dsh/word-trigger-wraps', 'panel.yaml'))

  // 逃逸项目根的相对目录必须被拒。
  await assert.rejects(() => resolveTarget(root, '../../etc'))
})

test('GET 无词表时返回空条目', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const out = await handleGet({ cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 })
  assert.equal(out.ok, true)
  assert.deepEqual(out.entries, [])
  assert.equal(out.directory, join(root, '.dsh/word-trigger-wraps'))
})

test('GET 读回已有词表', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/a.yaml': WRAP })
  t.after(() => rm(root, { recursive: true, force: true }))
  const out = await handleGet({ cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 })
  assert.equal(out.ok, true)
  assert.equal(out.entries.length, 1)
  assert.equal(out.entries[0].id, 'analyse')
})

test('保存写入文件，并立刻能被读回', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 }
  const saved = await handleSave({ ...options, entries: [{ id: 'analyse', match: ['分析'], template: '{{input}}' }] })
  assert.equal(saved.ok, true)

  const text = await readFile(join(root, '.dsh/word-trigger-wraps', 'panel.yaml'), 'utf8')
  assert.match(text, /id: analyse/)
  assert.match(text, /version: 1/)

  const back = await handleGet(options)
  // 只断言这次保存关心的字段：新增字段（如 enabled）不该让这条用例反复失败。
  assert.equal(back.entries.length, 1)
  assert.deepEqual(
    { id: back.entries[0].id, match: back.entries[0].match, template: back.entries[0].template },
    { id: 'analyse', match: ['分析'], template: '{{input}}' },
  )
  assert.equal(back.entries[0].matchOn, 'leading')
  assert.equal(back.entries[0].priority, 0)
})

test('保存拒绝非法条目，且不写文件', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 }
  const saved = await handleSave({ ...options, entries: [{ id: 'analyse', match: ['分析'], template: '没有占位符' }] })
  assert.equal(saved.ok, false)
  assert.match(saved.errors.join(' '), /\{\{input\}\}/)
  // 目录都不该被建出来。
  await assert.rejects(() => readFile(join(root, '.dsh/word-trigger-wraps', 'panel.yaml'), 'utf8'))
})

test('保存空列表会清空词表但保留文件', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/a.yaml': WRAP })
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 }
  const saved = await handleSave({ ...options, entries: [] })
  assert.equal(saved.ok, true)
  const text = await readFile(join(root, '.dsh/word-trigger-wraps', 'panel.yaml'), 'utf8')
  assert.match(text, /rules: \[\]/)
})

test('GET 报告词表文件中的错误而不是抛错', async t => {
  const root = await fixture({ '.dsh/word-trigger-wraps/bad.yaml': 'version: 1\nrules: [oops\n' })
  t.after(() => rm(root, { recursive: true, force: true }))
  const out = await handleGet({ cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 })
  assert.equal(out.ok, true)
  assert.deepEqual(out.entries, [])
  assert.equal(out.diagnostics.length, 1)
})

test('保存与读取落在同一个目录（会话 cwd 而非进程 cwd）', async t => {
  const root = await fixture()
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { cwd: root, configDirectory: '.dsh/word-trigger-wraps', maxRules: 10, maxConfigFileBytes: 65536 }

  const saved = await handleSave({ ...options, entries: [{ id: 'analyse', match: ['分析'], template: '{{input}}' }] })
  assert.equal(saved.ok, true)
  // 文件必须落在会话目录下，不能漂到进程 cwd。
  assert.ok(saved.file.startsWith(root), `保存路径应在项目内，实际 ${saved.file}`)

  const listed = await handleGet(options)
  assert.equal(listed.directory, join(root, '.dsh/word-trigger-wraps'))
  assert.equal(listed.entries.length, 1, '保存后立刻能读回同一条')
})
