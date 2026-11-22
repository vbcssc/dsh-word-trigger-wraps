/**
 * `lib/workspace.js` 的单元测试：projectRoot 定位、词表目录加载、mtime 缓存、超限跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { parseWrapFile, mergeWrapSets } from '../lib/config.js'
import { findProjectRoot, loadRules, makeLoadCache } from '../lib/workspace.js'

/** 造一个临时目录树，返回其根路径。 */
async function fixture(shape) {
  const root = await mkdtemp(join(tmpdir(), 'wtw-'))
  for (const [relPath, content] of Object.entries(shape)) {
    const full = join(root, relPath)
    await mkdir(dirname(full), { recursive: true })
    if (content === null) await mkdir(full, { recursive: true })
    else await writeFile(full, content, 'utf8')
  }
  return root
}

/** 最小合法词表。 */
function hint(id = 'no-skip-tests') {
  return `version: 1
rules:
  - id: ${id}
    match: ["跳过测试"]
    template: '请按结构回答：{{input}}'
`
}

/** 一次性补齐 loadRules 需要的解析器。 */
function loader(extra = {}) {
  return {
    configDirectory: '.dsh/word-trigger-wraps',
    maxRules: 10,
    maxConfigFileBytes: 65536,
    parseWrapFile,
    mergeWrapSets,
    ...extra,
  }
}

test('findProjectRoot 返回最近含 .git 的祖先', async t => {
  const root = await fixture({
    '.git/.keep': '',
    'packages/a/b/.keep': '',
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(await findProjectRoot(join(root, 'packages/a/b')), root)
  assert.equal(await findProjectRoot(join(root, 'packages/a')), root)
})

test('findProjectRoot 无 .git 时回退到给定的 cwd', async t => {
  const root = await fixture({ 'only/a/.keep': '' })
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'only/a')
  assert.equal(await findProjectRoot(cwd), cwd)
})

test('词表目录不存在时返回 0 规则 0 诊断', async t => {
  const root = await fixture({ '.git/.keep': '' })
  t.after(() => rm(root, { recursive: true, force: true }))
  const loaded = await loadRules({ cwd: root, ...loader() })
  assert.equal(loaded.rules.length, 0)
  assert.equal(loaded.diagnostics.length, 0)
  assert.equal(loaded.projectRoot, root)
})

test('加载目录下全部 yaml/yml 并按文件名排序', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/b.yaml': hint('bbb'),
    '.dsh/word-trigger-wraps/a.yml': hint('aaa'),
    '.dsh/word-trigger-wraps/ignored.txt': hint('ccc'),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const loaded = await loadRules({ cwd: root, ...loader() })
  assert.deepEqual(loaded.rules.map(rule => rule.id), ['aaa', 'bbb'])
})

test('坏 YAML 产生诊断且不抛错', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/bad.yaml': 'version: 1\nrules: [oops\n',
    '.dsh/word-trigger-wraps/good.yaml': hint(),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const loaded = await loadRules({ cwd: root, ...loader() })
  assert.deepEqual(loaded.rules.map(rule => rule.id), ['no-skip-tests'])
  assert.equal(loaded.diagnostics.length, 1)
  assert.equal(loaded.diagnostics[0].file, 'bad.yaml')
})

test('超过大小上限的文件被跳过并记诊断', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/big.yaml': `${hint()}\n# ${'x'.repeat(200)}\n`,
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const loaded = await loadRules({ cwd: root, ...loader({ maxConfigFileBytes: 64 }) })
  assert.equal(loaded.rules.length, 0)
  assert.equal(loaded.diagnostics.length, 1)
  assert.equal(loaded.diagnostics[0].file, 'big.yaml')
})

test('mtime 不变时复用上次解析结果', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/a.yaml': hint('aaa'),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const cache = makeLoadCache()
  const first = await loadRules({ cwd: root, ...loader({ cache }) })
  const second = await loadRules({ cwd: root, ...loader({ cache }) })
  assert.deepEqual(second.rules.map(rule => rule.id), first.rules.map(rule => rule.id))
  assert.equal(second.parsedFiles, 0, '第二次不应重新解析')
  assert.equal(first.parsedFiles, 1)
})

test('mtime 变化后重新解析', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/a.yaml': hint('aaa'),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const cache = makeLoadCache()
  await loadRules({ cwd: root, ...loader({ cache }) })
  const target = join(root, '.dsh/word-trigger-wraps/a.yaml')
  await writeFile(target, hint('aaa-replaced'), 'utf8')
  await utimes(target, new Date(), new Date(Date.now() + 5000))
  const again = await loadRules({ cwd: root, ...loader({ cache }) })
  assert.deepEqual(again.rules.map(rule => rule.id), ['aaa-replaced'])
  assert.equal(again.parsedFiles, 1)
})

test('跨文件重复 id 产生诊断且不返回任何规则', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/a.yaml': hint('dup'),
    '.dsh/word-trigger-wraps/b.yaml': hint('dup'),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const loaded = await loadRules({ cwd: root, ...loader() })
  assert.equal(loaded.rules.length, 0)
  assert.equal(loaded.diagnostics.length, 1)
  assert.match(loaded.diagnostics[0].message, /dup/)
})

test('经 ctx.fs 加载与经 node:fs 加载结果一致', async t => {
  const root = await fixture({
    '.git/.keep': '',
    '.dsh/word-trigger-wraps/a.yaml': hint('aaa'),
  })
  t.after(() => rm(root, { recursive: true, force: true }))
  const fsStub = {
    resolve: async path => path,
    stat: async () => ({ size: 1, mtimeMs: 1 }),
    listDir: async () => [{ name: 'a.yaml', kind: 'file' }],
    readText: async path => await (await import('node:fs/promises')).readFile(path, 'utf8'),
  }
  const viaFs = await loadRules({ cwd: root, ...loader({ fs: fsStub }) })
  const viaNode = await loadRules({ cwd: root, ...loader() })
  assert.deepEqual(viaFs.rules.map(rule => rule.id), viaNode.rules.map(rule => rule.id))
  assert.equal(viaFs.projectRoot, viaNode.projectRoot)
})
