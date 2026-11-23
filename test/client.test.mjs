/**
 * `client.js` 的纯函数测试：在无浏览器环境下用最小桩执行 factory。
 *
 * 只测能在 Node 里跑的纯逻辑（字典、本地校验、归一化）。组件渲染与槽位注册需要真实
 * 浏览器，留到实机验证。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

/** 用一个最小 window 桩载入浏览器半边，拿到 __internals。 */
async function loadClient() {
  const registered = []
  globalThis.window = {
    __ModuleLoader__: {
      load: descriptor => registered.push(descriptor),
    },
  }
  await import(`../client.js?cache=${Math.random()}`)
  const descriptor = registered[0]
  assert.equal(descriptor.id, 'dsh-word-trigger-wraps')
  const fakeRequire = id => {
    if (id === 'react') return { createElement: () => null, useState: () => [false, () => {}], useEffect: () => {}, useCallback: fn => fn }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: () => null, Button: () => null, Input: () => null }
    throw new Error(`unexpected require: ${id}`)
  }
  const plugin = descriptor.factory(fakeRequire)
  return { plugin, internals: plugin.__internals }
}

test('两条路由常量与宿主一致', async () => {
  const { internals } = await loadClient()
  assert.equal(internals.LIST_ROUTE, '/plugins/dsh-word-trigger-wraps/list')
  assert.equal(internals.SAVE_ROUTE, '/plugins/dsh-word-trigger-wraps/save')
})

test('插件名等于包名，且声明了 slots', async () => {
  const { plugin } = await loadClient()
  assert.equal(plugin.name, 'dsh-word-trigger-wraps')
  assert.deepEqual(plugin.inject, ['slots'])
  assert.equal(typeof plugin.apply, 'function')
})

test('字典覆盖中英两套必需键', async () => {
  const { internals } = await loadClient()
  const required = ['buttonLabel', 'panelTitle', 'add', 'save', 'remove', 'templateLabel', 'placeholderMissing']
  for (const locale of ['zh', 'en']) {
    for (const key of required) {
      assert.equal(typeof internals.DICT[locale][key], 'string', `${locale}.${key}`)
    }
  }
})

test('makeT 按语言选字典，未知语言回落英文', async () => {
  const { internals } = await loadClient()
  assert.equal(internals.makeT('zh-CN')('save'), '保存')
  assert.equal(internals.makeT('en')('save'), 'Save')
  assert.equal(internals.makeT('fr')('save'), 'Save')
  assert.equal(internals.makeT('zh')('unknown-key'), 'unknown-key')
})

test('blankEntry 产出合法且可编辑的初值', async () => {
  const { internals } = await loadClient()
  const entry = internals.blankEntry(1)
  assert.equal(entry.id, 'rule-1')
  assert.ok(Array.isArray(entry.match))
  assert.ok(entry.template.includes('{{input}}'))
  assert.equal(entry.matchOn, 'leading')
})

test('blankEntry 的模板能过本地校验', async () => {
  const { internals } = await loadClient()
  assert.deepEqual(internals.localProblems(internals.blankEntry(2)), [])
})

test('localProblems 抓出缺占位符的模板', async () => {
  const { internals } = await loadClient()
  const problems = internals.localProblems({ id: 'ok', match: ['甲'], template: '没有占位符', matchOn: 'leading', priority: 0 })
  assert.ok(problems.includes('template'))
})

test('localProblems 抓出非法 id 与空词语', async () => {
  const { internals } = await loadClient()
  assert.ok(internals.localProblems({ id: 'Bad Id', match: ['甲'], template: '{{input}}' }).includes('id'))
  assert.ok(internals.localProblems({ id: 'ok', match: ['  ', ''], template: '{{input}}' }).includes('match'))
})

test('normalize 去空白、丢空词、夹住优先级', async () => {
  const { internals } = await loadClient()
  const out = internals.normalize({
    id: '  analyse  ',
    match: [' 分析 ', '', '  '],
    template: '{{input}}',
    matchOn: 'anywhere',
    priority: '5',
  })
  assert.equal(out.id, 'analyse')
  assert.deepEqual(out.match, ['分析'])
  assert.equal(out.priority, 5)

  const bad = internals.normalize({ id: 'a', match: [], template: '{{input}}', matchOn: 'leading', priority: 'abc' })
  assert.equal(bad.priority, 0, '非数字优先级回落到 0 而不是 NaN')
})

test('CSS 不含未插值的模板标记', async () => {
  const { internals } = await loadClient()
  assert.ok(internals.CSS.includes('.wtw-panel'))
  assert.ok(!/\$\{/.test(internals.CSS), '样式里不该残留未插值的表达式')
})
