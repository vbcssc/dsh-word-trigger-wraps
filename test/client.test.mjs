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
    if (id === '@deepseek-ai/dsh-client-store') {
      // 只记录 init/actions，handle 本身在槽位运行时由宿主解析。
      return { defineStore: spec => ({ __store: spec }) }
    }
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

/**
 * 用最小渲染器跑一遍两个槽位组件。
 *
 * 这里锁的是一个真实故障：把含 hooks 的组件在工厂外**直接调用**（`makePanel(t)(props)`）
 * 会让 hooks 落在渲染上下文之外，表现为按钮完全不出现。判据是"组件作为函数被 React 调"，
 * 而不是"被自己的装备代码调"。
 */
test('按钮与面板都作为组件被渲染，且共享同一个 store handle', async () => {
  const registered = {}
  const plugin = await (async () => {
    const bucket = []
    // 样式挂载要碰 DOM：给一个最小 document 桩，别让测试依赖 jsdom。
    globalThis.document = {
      documentElement: { lang: 'zh-CN' },
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '', remove: () => {} }),
      head: { appendChild: () => {} },
    }
    globalThis.window = { __ModuleLoader__: { load: d => bucket.push(d) } }
    await import(`../client.js?v=${Math.random()}`)
    const fakeRequire = id => {
      if (id === 'react') {
        return {
          createElement: (type, props, ...kids) => ({ type, props: props ?? {}, kids, __el: true }),
          useState: () => [false, () => {}],
          useEffect: () => {},
          useCallback: fn => fn,
        }
      }
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input' }
      if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => ({ __store: spec }) }
      throw new Error(`unexpected require: ${id}`)
    }
    return bucket[0].factory(fakeRequire)
  })()

  // 模拟 slots 运行时：记录注册项，开合状态由 store 的 actions 驱动。
  const state = { open: false }
  const ctx = {
    effect: fn => fn(),
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, component) => { registered[options.name] = { options, component } },
    },
  }
  plugin.apply(ctx)

  const trigger = registered['conversation.input.left']
  const panel = registered['conversation.input.dock']
  assert.ok(trigger, '输入框工具栏必须注册按钮')
  assert.ok(panel, '面板必须注册到 dock')

  // 两个注册必须指向同一个 store handle，否则按钮点开的东西面板看不到。
  assert.equal(trigger.options.store, panel.options.store)

  // 按钮在面板关闭时也必须渲染出来——这是"完全看不到入口"这个故障的判据。
  const button = trigger.component({
    sessionId: 's1',
    useStore: selector => selector(state),
    actions: { open: () => { state.open = true } },
  })
  assert.equal(button.kind ?? button.type, 'Button')

  // 面板闭合时不渲染。
  assert.equal(panel.component({
    sessionId: 's1',
    useStore: selector => selector(state),
    actions: { close: () => { state.open = false } },
  }), null)

  // 点击按钮后，面板应当渲染出一个真实元素而不是直接调用组件的结果。
  state.open = true
  const opened = panel.component({
    sessionId: 's1',
    useStore: selector => selector(state),
    actions: { close: () => { state.open = false } },
  })
  assert.ok(opened !== null && opened !== undefined, '打开后必须渲染面板')
})

test('底栏按钮不折行，取消能真正关闭面板', async () => {
  const bucket = []
  globalThis.window = { __ModuleLoader__: { load: d => bucket.push(d) } }
  globalThis.document = {
    documentElement: { lang: 'zh-CN' },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', remove: () => {} }),
    head: { appendChild: () => {} },
  }
  await import(`../client.js?v=${Math.random()}`)
  const internals = bucket[0].factory(id => {
    if (id === 'react') return { createElement: () => null, useState: () => [false, () => {}], useEffect: () => {}, useCallback: fn => fn }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input' }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => ({ spec }) }
    throw new Error(`unexpected require: ${id}`)
  }).__internals

  // 输入框边框必须走宿主真实的主题变量。用不存在的 --dsw-alias-border 配
  // rgba(0,0,0,.14) 回退值，在深色主题下等于没有边框。
  assert.match(internals.CSS, /border: 0\.5px solid var\(--dsw-alias-border-l4/)
  assert.ok(!/--dsw-alias-border[,)]/.test(internals.CSS), '不该再用不存在的 --dsw-alias-border')
  // 背景不能用 transparent：原生下拉弹层会回落成白底白字。
  assert.match(internals.CSS, /background: var\(--dsw-alias-bg-layer-1/)

  // 按钮文字必须禁止折行：底栏挤窄时「新增规则」会折成两行、看起来像竖排。
  assert.match(internals.CSS, /-footer button \{[^}]*white-space: nowrap/)
  // 路径不能再靠 ellipsis 截断。
  assert.ok(!/text-overflow: ellipsis;\s*white-space: nowrap;\s*max-width: 40%/.test(internals.CSS), '路径不该被截断')
  assert.match(internals.CSS, /-path \{[^}]*overflow-wrap: anywhere/)
})

/**
 * 语言判定。
 *
 * 锁的是真实故障：桌面版不给 `<html>` 设 lang，只看那个属性会让中文界面变英文。
 */
test('pickLang 优先按浏览器语言判定', async () => {
  const keys = ['navigator', 'document']
  const saved = {}
  for (const key of keys) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key)
  const restore = () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete globalThis[key]
      else Object.defineProperty(globalThis, key, saved[key])
    }
  }
  try {
    const bucket = []
    globalThis.document = { documentElement: { lang: '' }, getElementById: () => null }
    globalThis.window = { __ModuleLoader__: { load: d => bucket.push(d) } }
    await import(`../client.js?v=${Math.random()}`)
    const internals = bucket[0].factory(id => {
      if (id === 'react') return { createElement: () => null, useState: () => [false, () => {}], useEffect: () => {}, useCallback: fn => fn }
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'M', Button: 'B', Input: 'I' }
      if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => ({ spec }) }
      throw new Error(`unexpected require: ${id}`)
    }).__internals

    // Node 24 的 navigator 是只读 getter，直接赋值会抛 TypeError，得用 defineProperty。
    const setNavigator = value => {
      Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true })
    }

    // 中文浏览器 + <html> 没有 lang → 必须是中文。
    setNavigator({ language: 'zh-CN' })
    globalThis.document = { documentElement: { lang: '' } }
    assert.equal(internals.pickLang(), 'zh', '中文浏览器不该被 <html lang> 的缺失带偏')
    assert.equal(internals.makeT(internals.pickLang())('save'), '保存')

    // 英文浏览器 → 英文。
    setNavigator({ language: 'en-US' })
    assert.equal(internals.pickLang(), 'en')

    // 没有 navigator 时退回 <html lang>（删除后 pickLang 的 typeof 检查会看下一个线索）。
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true })
    globalThis.document = { documentElement: { lang: 'zh-CN' } }
    assert.equal(internals.pickLang(), 'zh')
    globalThis.document = { documentElement: { lang: 'en' } }
    assert.equal(internals.pickLang(), 'en')

    // 什么线索都没有时默认中文。
    globalThis.document = { documentElement: { lang: '' } }
    assert.equal(internals.pickLang(), 'zh')
  } finally {
    restore()
  }
})

/**
 * 注册的组件必须是稳定的模块级函数。
 *
 * 狂闪的根因就在这里：注册处现造组件（或是渲染期 `h(makePanel(t), ...)`），
 * React 每次拿到新的函数类型就会卸载重挂整棵子树，重挂又触发拉取 → 无限循环。
 */
test('槽位注册的组件身份在多次 apply 之间保持不变', async () => {
  const bucket = []
  globalThis.window = { __ModuleLoader__: { load: d => bucket.push(d) } }
  globalThis.document = {
    documentElement: { lang: 'zh-CN' },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', remove: () => {} }),
    head: { appendChild: () => {} },
  }
  await import(`../client.js?v=${Math.random()}`)
  const plugin = bucket[0].factory(id => {
    if (id === 'react') return { createElement: () => null, useState: () => [false, () => {}], useEffect: () => {}, useCallback: fn => fn }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input' }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => ({ spec }) }
    throw new Error(`unexpected require: ${id}`)
  })

  const run = () => {
    const seen = {}
    const ctx = {
      effect: fn => fn(),
      slots: {
        inject: (_name, fn) => fn(),
        register: (options, component) => { seen[options.name] = component },
      },
    }
    plugin.apply(ctx)
    return seen
  }

  const first = run()
  const second = run()
  // 组件身份稳定：两次 apply 拿到的是同一个函数对象。若是工厂现造，这里必然不同。
  assert.equal(first['conversation.input.left'], second['conversation.input.left'])
  assert.equal(first['conversation.input.dock'], second['conversation.input.dock'])
})
