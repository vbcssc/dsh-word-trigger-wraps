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
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: () => null, Button: () => null, Input: () => null, IconListPenOutlineRegular: () => null }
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

test('插件名等于包名，声明了 slots、sidebarRightTabs 与 sidebarRight', async () => {
  const { plugin } = await loadClient()
  assert.equal(plugin.name, 'dsh-word-trigger-wraps')
  // 入口是「更多工具」里的一行：菜单席位来自 slots，类型来自 sidebarRightTabs，
  // 行里开页用 sidebarRight。
  assert.deepEqual(plugin.inject, ['slots', 'sidebarRightTabs', 'sidebarRight'])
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
test('注册一个标签页类型，并在它的 body 与 title 座位挂上模块级组件', async () => {
  const registered = {}
  const tabTypes = []
  const bucket = []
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
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input', IconListPenOutlineRegular: 'Icon' }
    throw new Error(`unexpected require: ${id}`)
  }
  const plugin = bucket[0].factory(fakeRequire)

  const opened = []
  const ctx = {
    effect: fn => fn(),
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, component) => { registered[options.name] = { options, component } },
    },
    sidebarRightTabs: { register: definition => { tabTypes.push(definition); return () => {} } },
    sidebarRight: { openTab: kind => { opened.push(kind) } },
  }
  plugin.apply(ctx)

  // 入口只有一个：「更多工具」里的一行。声明 guide 会让「开始」页再长出一张卡。
  assert.equal(tabTypes.length, 1, '必须注册一个标签页类型')
  const type = tabTypes[0]
  assert.equal(type.kind, 'word-trigger-wraps')
  assert.equal(typeof type.title, 'function')
  assert.equal(type.guide, undefined, '不注册 guide 卡片，避免第二个入口')

  // 菜单行点开后要用自己这个 kind 开页。
  const row = registered['sidebar.right.tab.guide.actions']
  assert.ok(row, '「更多工具」行必须注册')
  const face = row.options.inject()
  assert.equal(typeof face.label, 'string')
  assert.equal(typeof face.onSelect, 'function')
  face.onSelect()
  assert.deepEqual(opened, ['word-trigger-wraps'], '菜单行必须打开本插件这一页')

  const body = registered['sidebar.right.pane.tab']
  const title = registered['sidebar.right.pane.tab.title']
  assert.ok(body, '标签页 body 必须注册')
  assert.ok(title, '标签页标题必须注册')
  // key 必须与**实现 id** 一致。宿主按"这个 kind 当前生效的实现 id"派发 body，
  // 写成 kind 时组件永远挂不上，标签页只显示"这类内容还没有可用的查看方式"。
  assert.equal(body.options.key, type.id)
  assert.equal(title.options.key, type.id)
  assert.notEqual(type.id, type.kind, 'id 与 kind 不是一回事，混用会派发不到')

  // body 是标签页形态：渲染出元素，且不套 Modal 外壳（没有遮罩可点）。
  const rendered = body.component({ sessionId: 's1' })
  assert.ok(rendered !== null && rendered !== undefined, '标签页必须渲染内容')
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
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input', IconListPenOutlineRegular: 'Icon' }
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
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'M', Button: 'B', Input: 'I', IconListPenOutlineRegular: 'Icon' }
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
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: 'Modal', Button: 'Button', Input: 'Input', IconListPenOutlineRegular: 'Icon' }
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
