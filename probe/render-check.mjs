/**
 * 在真实 Chromium 里渲染包裹词表面板。
 *
 * 为什么不用现成的 web profile 会话：那个 profile 的 agent preset 起不来
 * （`compaction-accumulative … never started`），会话建不成，输入框不渲染，
 * 槽位永远不会执行。所以这里提供槽位运行时与 UI 原语的最小桩，把**我的真实
 * 组件**挂到真实 React 上——验证的是渲染与交互，不是宿主原语。
 *
 * 运行：node probe/render-check.mjs
 */
import { readFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)

/**
 * playwright 与 React 都借用 harness 的 `apps/web/node_modules`：本插件刻意不把它们
 * 拉成依赖，那会让一个运行时插件多背上几百兆的测试工具。
 */
const WEB_MODULES = process.env.WTW_WEB_MODULES
  ?? 'D:/docker_and_big_models/开源仓库-分析区/deepseek-harness/apps/web/node_modules'

/** 依次尝试几个已知落点，第一个能解析的就用。 */
async function loadPlaywright() {
  const candidates = [
    join(WEB_MODULES, 'playwright', 'index.js'),
    'playwright',
  ]
  const failures = []
  for (const candidate of candidates) {
    try {
      // 绝对路径要转成 file: URL 才能 import；裸包名原样交给解析器。
      const isPath = candidate.startsWith('/') || /^[A-Za-z]:/.test(candidate)
      return await import(isPath ? pathToFileURL(candidate).href : candidate)
    } catch (error) {
      failures.push(`${candidate}: ${String(error?.code ?? error?.message ?? error)}`)
    }
  }
  throw new Error(`找不到 playwright，试过: ${failures.join(' | ')}`)
}

// playwright 的 ESM 入口把浏览器类型挂在 default 上（CJS 互操作），两处都兼容。
const playwrightModule = await loadPlaywright()
const chromium = playwrightModule.chromium ?? playwrightModule.default?.chromium
if (chromium === undefined) throw new Error('playwright 模块没有导出 chromium')

const OUT = process.env.WTW_SHOTS ?? join(process.env.TEMP ?? '.', 'wtw-shots')
mkdirSync(OUT, { recursive: true })

const clientSource = readFileSync(join(ROOT, 'client.js'), 'utf8')

const harness = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #1b1b1f; color: #e8e8ea; }
  #root { padding: 16px; }
  /* 右侧栏「开始」页：一张卡片 + 打开后的面板。 */
  .wtw-guide { display: flex; flex-direction: column; gap: 10px; padding: 12px;
    border: 1px dashed #666; border-radius: 8px; margin-bottom: 16px; }
  .wtw-guide-label { font-size: 12px; opacity: .6; }
  .wtw-card-entry { text-align: left; font: inherit; font-size: 15px; padding: 16px 18px;
    border-radius: 10px; cursor: pointer; color: inherit;
    border: 1px solid rgba(255,255,255,.14); background: rgb(35,35,36); }
  .wtw-pane { box-sizing: border-box; width: 420px; height: 620px; overflow: hidden;
    display: flex; flex-direction: column; border-radius: 10px;
    border: 1px solid rgba(255,255,255,.14); background: rgb(15,17,21); }
  .wtw-pane.empty { align-items: center; justify-content: center; opacity: .5; font-size: 13px; }
  .wtw-pane-chip { padding: 8px 12px; font-size: 12px; opacity: .7;
    border-bottom: 1px solid rgba(255,255,255,.1); }
  .wtw-pane > *:last-child { flex: 1; min-height: 0; }

  /* 还原宿主 Modal.module.css 的布局尺寸，否则截图看不出真实间距：
     title 行 22/14/12/24、body 左右 24、footer 右对齐 24、卡片 380px 起。 */
  .ui-modal-backdrop { position: fixed; inset: 0; display: flex; align-items: center;
    justify-content: center; padding: 24px; background: rgba(0,0,0,.45); }
  .ui-modal { box-sizing: border-box; display: flex; flex-direction: column; gap: 20px;
    width: min(380px, 100%); padding: 0 0 24px; overflow: hidden; border-radius: 12px;
    background: #24242a; box-shadow: 0 12px 40px rgba(0,0,0,.5); }
  .ui-modal-head { display: flex; align-items: center; justify-content: space-between;
    gap: 8px; padding: 22px 14px 12px 24px; }
  .ui-modal-head h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
  .ui-modal-x { border: 0; background: transparent; color: inherit; cursor: pointer;
    width: 28px; height: 28px; border-radius: 6px; font-size: 14px; }
  .ui-modal-content { display: flex; flex-direction: column; }
  .ui-modal-body { display: flex; flex-direction: column; min-width: 0; margin-top: 20px; padding: 0 24px; }
  .ui-modal-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 24px; }
  /* 抄宿主 Input.module.css：容器 32px 高、0.5px border-l4、layer-1 背景。 */
  .ui-input-wrap { display: inline-flex; align-items: center; gap: 6px; width: 100%;
    box-sizing: border-box; height: 32px; padding: 0 8px;
    border: 0.5px solid var(--dsw-alias-border-l4, rgba(255,255,255,.2));
    border-radius: var(--dsw-radius-md, 8px);
    background: var(--dsw-alias-bg-layer-1, #232324); }
  .ui-input-wrap:focus-within { border-color: var(--dsw-alias-state-business-primary, #7aaaff); }
  .ui-input { flex: 1; min-width: 0; border: none; outline: none; background: transparent;
    color: var(--dsw-alias-label-primary, #f9fafb); font: inherit; font-size: 13px; }
  /* 抄宿主 Switch：34x20 轨道 + 旋钮，选中时用强调色。 */
  .ui-switch { position: relative; width: 34px; height: 20px; padding: 0; cursor: pointer;
    border-radius: 999px; border: 1px solid rgba(255,255,255,.2); background: rgba(255,255,255,.12); }
  .ui-switch[aria-checked="true"] { background: var(--dsw-alias-state-business-primary, #7aaaff);
    border-color: transparent; }
  .ui-switch-knob { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
    border-radius: 50%; background: #fff; transition: transform .12s ease; }
  .ui-switch[aria-checked="true"] .ui-switch-knob { transform: translateX(14px); }
  .ui-btn { font: inherit; font-size: 13px; padding: 5px 12px; border-radius: 8px; cursor: pointer;
    border: 1px solid rgba(255,255,255,.18); background: transparent; color: inherit; }
  .ui-btn.ui-primary { background: #f5f5f7; color: #1b1b1f; border-color: transparent; }
  /* 抄宿主 .outline：透明 border 保布局，可见描边靠 inset shadow。 */
  .ui-btn.ui-outline { border-color: transparent;
    box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3, rgba(255,255,255,.16)); }
  .ui-modal-card { width: min(720px, 94vw); }
  /* 复现宿主深色主题。取值直接抄自宿主 design-platform.css 的深色段，
     不是随手编的：变量名或回退值写错时（例如用不存在的 --dsw-alias-border）
     截图看不出问题，只有拿真实值才暴露"边框不可见"。 */
  :root {
    --dsw-alias-bg-base: rgb(15,17,21);
    --dsw-alias-bg-layer-1: rgb(35,35,36);
    --dsw-alias-bg-layer-2: rgb(46,46,48);
    --dsw-alias-label-primary: rgb(249,250,251);
    --dsw-alias-label-secondary: rgb(207,211,214);
    --dsw-alias-label-tertiary: rgb(173,178,184);
    --dsw-alias-border-l2: rgba(255,255,255,.12);
    --dsw-alias-border-l3: rgba(255,255,255,.16);
    --dsw-alias-border-l4: rgba(255,255,255,.2);
    --dsw-alias-state-business-primary: rgb(122,170,255);
    --dsw-radius-md: 8px;
  }
</style></head>
<body>
<div id="root"></div>
<script>${readFileSync(join(WEB_MODULES, 'react/umd/react.development.js'), 'utf8')}</script>
<script>${readFileSync(join(WEB_MODULES, 'react-dom/umd/react-dom.development.js'), 'utf8')}</script>
<script>
const h = React.createElement;

/** 槽位运行时最小桩：登记注册项。 */
window.__REGS__ = {};
/** 同名槽位的全部注册项：keyed 座位会注册多条，只看最后一条会拿错。 */
window.__REG_LIST__ = {};
/** 已注册的标签页类型。 */
window.__TAB_TYPES__ = [];
window.__LOGS__ = [];
const record = (kind, text) => window.__LOGS__.push(kind + ': ' + text);

/** 原语桩：只保证是真 DOM 元素，交互行为交给浏览器。 */
function Button(props) {
  const { variant, size, children, ...rest } = props;
  return h('button', { className: 'ui-btn ui-' + (variant || 'ghost'), ...rest }, children);
}
// 宿主 Input 是"带边框的容器 + 无边框的 input"两层，桩也要还原，否则白底黑字
// 是桩的假象，会误导成插件缺陷。
function Input(props) {
  return h('span', { className: 'ui-input-wrap' }, h('input', { className: 'ui-input', ...props }));
}
// 宿主 Switch 是 role="switch" 的按钮，桩照此还原，才能用 getByRole('switch') 找到。
function Switch(props) {
  const { checked, onChange, label, disabled, title, className } = props;
  return h('button', {
    type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, title,
    className: 'ui-switch' + (className ? ' ' + className : ''),
    disabled: disabled === true,
    onClick: () => onChange(!checked),
  }, h('span', { className: 'ui-switch-knob' }));
}

function Modal(props) {
  const { open, onClose, title, footer, children, className, contentClassName, closeLabel } = props;
  if (!open) return null;
  return h('div', { className: 'ui-modal-backdrop' },
    h('div', { className: 'ui-modal ' + (className || ''), role: 'dialog', 'aria-label': title },
      h('div', { className: 'ui-modal-content' + (contentClassName ? ' ' + contentClassName : '') },
        h('div', { className: 'ui-modal-head' },
          h('h2', null, title),
          h('button', { className: 'ui-modal-x', 'aria-label': closeLabel || 'close', onClick: onClose }, '✕'),
        ),
        children === undefined ? null : h('div', { className: 'ui-modal-body' }, children),
      ),
      footer === undefined ? null : h('div', { className: 'ui-modal-foot' }, footer),
    ),
  );
}

/**
 * 宿主：模拟右侧栏「开始」页 + 打开后的标签页。
 *
 * 卡片的真实来源是已注册的标签页类型的 guide 条目，点击打开该 kind；
 * 标签页 body 按 kind 派发到 sidebar.right.pane.tab 的注册项。这里照此还原。
 */
function Host() {
  const [openKind, setOpenKind] = React.useState(null);
  window.__SET_OPEN_KIND__ = setOpenKind;
  const type = window.__TAB_TYPES__[0];
  // 宿主的派发规则：按这个 kind 当前生效的**实现 id**取注册项，不是按 kind。
  // 桩也必须照这条走，否则 key 写错时测试照样通过（真机上是一片"没有可用的查看方式"）。
  const providerId = type === undefined ? undefined : type.id;
  const pick = name => {
    const reg = window.__REG_LIST__[name] ?? [];
    return reg.find(entry => entry.options.key === providerId);
  };
  const chip = pick('sidebar.right.pane.tab.title');
  const body = pick('sidebar.right.pane.tab');
  const cards = type && Array.isArray(type.guide) ? type.guide : [];
  return h('div', null,
    h('div', { className: 'wtw-guide' },
      h('div', { className: 'wtw-guide-label' }, '开始页卡片 →'),
      cards.length === 0
        ? h('span', null, '(未注册卡片)')
        : cards.map(entry => h('button', {
            key: entry.id,
            className: 'wtw-card-entry',
            onClick: () => setOpenKind(type.kind),
          }, entry.title())),
    ),
    openKind === null
      ? h('div', { className: 'wtw-pane empty' }, '(右侧栏未打开)')
      : h('div', { className: 'wtw-pane' },
          h('div', { className: 'wtw-pane-chip' },
            chip === undefined ? h('span', null, '(无标题注册)') : h(chip.component, {}),
          ),
          body === undefined ? h('span', null, '(未注册 body)') : h(body.component, { sessionId: 's1' }),
        ),
  );
}

/** 载入插件：它自己会调 window.__ModuleLoader__.load。 */
window.__ModuleLoader__ = { load: descriptor => { window.__PLUGIN__ = descriptor; } };
</script>
<script>${clientSource}</script>
<script>
(function boot() {
  const descriptor = window.__PLUGIN__;
  const requireStub = id => {
    if (id === 'react') return React;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal, Button, Input, Switch };
    throw new Error('unexpected require: ' + id);
  };

  // 插件源码是 ESM 包装的工厂，这里不给 require 之外的平台模块。
  const plugin = descriptor.factory(requireStub);

  const ctx = {
    effect(fn) { try { return fn(); } catch (e) { record('effect-error', String(e && e.stack || e)); return () => {}; } },
    slots: {
      inject(_name, fn) { try { return fn(); } catch (e) { record('inject-error', String(e && e.stack || e)); return () => {}; } },
      register(options, component) {
        window.__REGS__[options.name] = { options, component };
        const list = window.__REG_LIST__[options.name] ?? (window.__REG_LIST__[options.name] = []);
        list.push({ options, component });
        return () => {
          delete window.__REGS__[options.name];
          const at = list.findIndex(entry => entry.component === component);
          if (at >= 0) list.splice(at, 1);
        };
      },
      entries(name) { return window.__REGS__[name] ? [window.__REGS__[name]] : []; },
    },
    sidebarRightTabs: {
      register(definition) {
        window.__TAB_TYPES__.push(definition);
        return () => { window.__TAB_TYPES__ = window.__TAB_TYPES__.filter(t => t !== definition); };
      },
    },
  };

  plugin.apply(ctx);

  record('registered', Object.keys(window.__REGS__).join(', ') || '(none)');
  record('tabTypes', window.__TAB_TYPES__.map(t => t.kind).join(', ') || '(none)');
  // 测试钩子：模拟标签页被关闭（真实宿主里是点标签页的 ×）。
  window.__CLOSE_TAB__ = () => window.__SET_OPEN_KIND__(null);
  ReactDOM.createRoot(document.getElementById('root')).render(h(Host));
})();
</script>
</body></html>`

const browser = await chromium.launch({
  headless: true,
  ...(process.env.WTW_CHROMIUM === undefined ? {} : { executablePath: process.env.WTW_CHROMIUM }),
})
// 桌面版中文环境下 `<html>` 没有 lang，所以这里刻意不设 lang，只给浏览器语言，
// 复现真实条件。
const page = await browser.newPage({
  viewport: { width: 1100, height: 900 },
  locale: process.env.WTW_LOCALE ?? 'zh-CN',
})

const problems = []
const note = m => { problems.push(m); console.log('  ✗', m) }
const pass = m => console.log('  ✓', m)

page.on('console', m => {
  const t = m.text()
  if (m.type() === 'error' || /wtw|word-trigger/.test(t)) console.log(`  [${m.type()}] ${t.slice(0, 400)}`)
})
page.on('pageerror', e => note(`页面异常: ${e.message.slice(0, 300)}`))

await page.setContent(harness, { waitUntil: 'load' })
await page.waitForTimeout(1200)

const logs = await page.evaluate(() => window.__LOGS__)
console.log('  插件日志:', logs.join(' | ') || '(无)')

// 1. 注册的是标签页类型 + body + title，不再碰输入框工具栏
const regs = await page.evaluate(() => Object.keys(window.__REGS__))
const tabTypes = await page.evaluate(() => window.__TAB_TYPES__.map(t => t.kind))
if (regs.some(name => name.startsWith('conversation.input.'))) note('仍在往输入框工具栏注册，应已移除')
else pass('不再注册输入框工具栏槽位')
if (tabTypes.length !== 1) note(`应注册 1 个标签页类型，实际 ${tabTypes.length}`)
else pass(`标签页类型已注册: ${tabTypes[0]}`)
if (!regs.includes('sidebar.right.pane.tab')) note('标签页 body 未注册')
else pass('标签页 body 已注册')
if (!regs.includes('sidebar.right.pane.tab.title')) note('标签页标题未注册')
else pass('标签页标题已注册')

// 2. 语言：中文浏览器 + <html> 无 lang 时应渲染中文，而不是英文
const expectZh = (process.env.WTW_LOCALE ?? 'zh-CN').startsWith('zh')
const card = page.locator('.wtw-card-entry').first()
const rendered = await card.innerText().catch(() => '')
if (expectZh && rendered !== '包裹词表') note(`应为中文，实际渲染: ${JSON.stringify(rendered)}`)
else if (!expectZh && rendered !== 'Wrap rules') note(`应为英文，实际渲染: ${JSON.stringify(rendered)}`)
else pass(`语言正确: ${rendered}`)

// 3. 「开始」页必须有这张卡片；没有卡片等于入口不存在
if (await card.count() === 0) {
  note('「开始」页没有渲染出卡片')
  await page.screenshot({ path: `${OUT}/r01-no-card.png` })
} else pass('「开始」页卡片已渲染')
await page.screenshot({ path: `${OUT}/r01-guide.png` })

// 4. 点卡片后右侧栏里出现面板
await card.click()
await page.waitForTimeout(600)
if (await page.locator('.wtw-tab').count() === 0) {
  note('点击卡片后标签页没打开')
  await page.screenshot({ path: `${OUT}/r02-no-panel.png` })
} else pass('标签页已打开')
// 标签页里不应出现遮罩式弹窗
if (await page.getByRole('dialog').count() > 0) note('标签页形态不应再渲染 Modal 遮罩')
else pass('标签页形态没有遮罩')
await page.screenshot({ path: `${OUT}/r02-empty.png` })

// 4. 空态
if (await page.locator('.wtw-empty').count() > 0) pass('显示空态提示')
else note('没有空态提示')

// 后续断言按当前语言取文案：英文环境下按钮名不同。
const L = expectZh
  ? { add: '新增规则', cancel: '取消', save: '保存', done: '完成', remove: '删除', edit: '编辑' }
  : { add: 'Add rule', cancel: 'Cancel', save: 'Save', done: 'Done', remove: 'Remove', edit: 'Edit' }

// 诊断：打印对话框里实际渲染了什么
if (process.env.WTW_DEBUG === '1') {
  const dump = await page.locator('[role="dialog"]').first().innerHTML().catch(() => '(no dialog)')
  console.log('  [debug] dialog HTML:', dump.slice(0, 1200))
}

// 5. 标签页里的动作：新增在列表上方，底部只有保存（没有遮罩，也就没有面板级取消）
for (const label of [L.add, L.save]) {
  if (await page.getByRole('button', { name: label }).count() === 0) note(`标签页缺少「${label}」`)
  else pass(`标签页有「${label}」`)
}
if (await page.locator('.wtw-footer').getByRole('button', { name: L.cancel }).count() > 0) {
  note('标签页底部不该有面板级「取消」')
} else pass('标签页底部没有面板级「取消」')

// 6. 新增
await page.getByRole('button', { name: L.add }).click()
await page.waitForTimeout(500)
if (await page.locator('.wtw-card').count() === 0) note('点「新增规则」没有出现卡片')
else pass('新增规则出现卡片')
await page.screenshot({ path: `${OUT}/r03-added.png` })

// 7. 输入框高度（此前被 flex-basis 钉成 200px）
const boxes = await page.locator('.wtw-textarea').all()
if (boxes.length < 2) note(`应有 2 个输入框，实际 ${boxes.length}`)
else {
  const heights = []
  for (const b of boxes) { const box = await b.boundingBox(); if (box) heights.push(Math.round(box.height)) }
  pass(`输入框高度: ${heights.join(' / ')}px`)
  if (heights.some(v => v > 170)) note(`有输入框过高: ${heights.join('/')}`)
}

// 8. 展开态有完成/删除
for (const label of [L.done, L.remove, L.cancel]) {
  if (await page.getByRole('button', { name: label }).count() === 0) note(`展开态缺少「${label}」`)
  else pass(`展开态有「${label}」`)
}

// 9. 折叠 → 有编辑
await page.getByRole('button', { name: L.done }).first().click()
await page.waitForTimeout(400)
if (await page.getByRole('button', { name: L.edit }).count() === 0) note('折叠后缺少「编辑」')
else pass('折叠后有「编辑」')
await page.screenshot({ path: `${OUT}/r04-collapsed.png` })

// 10. 编辑 → 再展开
await page.getByRole('button', { name: L.edit }).first().click()
await page.waitForTimeout(400)
if (await page.locator('.wtw-textarea').count() < 2) note('点「编辑」没展开')
else pass('点「编辑」能展开')

// 11. 填内容并检查路径完整显示
await page.locator('.wtw-card input').first().fill('analyse')
await page.locator('.wtw-terms-input').first().fill('分析')
await page.locator('.wtw-textarea').nth(1).fill('请按结构回答：\n<user>{{input}}</user>')
await page.waitForTimeout(300)
await page.screenshot({ path: `${OUT}/r05-filled.png` })

// 12. 占位符缺失应标红
await page.locator('.wtw-textarea').nth(1).fill('没有占位符的模板')
await page.waitForTimeout(300)
if (await page.locator('.wtw-warn').count() === 0) note('缺 {{input}} 时没有提示')
else pass('缺 {{input}} 时有提示')
await page.screenshot({ path: `${OUT}/r06-warn.png` })
await page.locator('.wtw-textarea').nth(1).fill('请按结构回答：\n<user>{{input}}</user>')
await page.waitForTimeout(200)

// 12b. 规则级取消：新增的规则点取消应直接消失
// 先收起所有已展开的卡片，避免前面的步骤留下展开态干扰这里的计数。
for (let guard = 0; guard < 10; guard += 1) {
  const open = page.locator('.wtw-card').getByRole('button', { name: L.done })
  if (await open.count() === 0) break
  await open.first().click()
  await page.waitForTimeout(250)
}
const beforeNewCancel = await page.locator('.wtw-card').count()
await page.getByRole('button', { name: L.add }).click()
await page.waitForTimeout(400)
// 新增那条是展开的，只有它有卡片内的「取消」；先确认它确实是新加的那张。
const expandedCards = page.locator('.wtw-card').filter({ has: page.getByRole('button', { name: L.done }) })
if (await expandedCards.count() !== 1) note(`展开中的卡片应恰好 1 张，实际 ${await expandedCards.count()}`)
await expandedCards.getByRole('button', { name: L.cancel }).first().click()
await page.waitForTimeout(400)
const afterNewCancel = await page.locator('.wtw-card').count()
if (afterNewCancel !== beforeNewCancel) note(`新增后点取消应移除该条: ${beforeNewCancel} → ${afterNewCancel}`)
else pass('新增的规则点「取消」会整条移除')

// 12c. 规则级取消：改回已有规则的字段后点取消应还原
await page.getByRole('button', { name: L.add }).click()
await page.waitForTimeout(400)
await page.locator('.wtw-card input').first().fill('to-revert')
await page.locator('.wtw-terms-input').first().fill('回滚词')
await page.locator('.wtw-textarea').nth(1).fill('原样 {{input}}')
await page.getByRole('button', { name: L.done }).first().click()
await page.waitForTimeout(300)
await page.getByRole('button', { name: L.edit }).first().click()
await page.waitForTimeout(300)
await page.locator('.wtw-card input').first().fill('changed-after-edit')
await page.waitForTimeout(200)
await page.locator('.wtw-card').getByRole('button', { name: L.cancel }).first().click()
await page.waitForTimeout(400)
// 按内容找那条规则，不能取 .first()——排在前面的可能是不相干的旧规则。
const restoredIds = await page.locator('.wtw-id').allInnerTexts().catch(() => [])
if (!restoredIds.includes('to-revert')) note(`取消应还原为展开时的值，实际 ${JSON.stringify(restoredIds)}`)
else if (restoredIds.includes('changed-after-edit')) note(`取消没有还原改动，仍是 ${JSON.stringify(restoredIds)}`)
else pass('已有规则点「取消」还原到编辑前')

// 13. 删除（折叠态与展开态都有「删除」，这里在折叠态删一条）
const beforeDelete = await page.locator('.wtw-card').count()
await page.locator('.wtw-collapsed').getByRole('button', { name: L.remove }).first().click()
await page.waitForTimeout(400)
const afterDelete = await page.locator('.wtw-card').count()
if (afterDelete >= beforeDelete) note(`删除无效: ${beforeDelete} → ${afterDelete}`)
else pass(`删除生效: ${beforeDelete} → ${afterDelete}`)

// 14. 关闭标签页后面板消失
await page.evaluate(() => window.__CLOSE_TAB__())
await page.waitForTimeout(500)
if (await page.locator('.wtw-tab').count() > 0) note('关闭标签页后面板仍在')
else pass('关闭标签页后面板消失')
await page.screenshot({ path: `${OUT}/r07-closed.png` })

// 15. 反复开合不得狂闪。
// 成因：注册处每次渲染现造组件类型，React 卸载重挂整棵子树，重挂又触发拉取 → 无限循环。
await page.evaluate(() => {
  window.__MUTATIONS__ = 0
  window.__OBS__ = new MutationObserver(records => { window.__MUTATIONS__ += records.length })
  window.__OBS__.observe(document.getElementById('root'), { childList: true, subtree: true })
})
for (let round = 0; round < 3; round += 1) {
  await page.locator('.wtw-card-entry').first().click()
  await page.waitForTimeout(800)
  await page.evaluate(() => window.__CLOSE_TAB__())
  await page.waitForTimeout(800)
}
const mutations = await page.evaluate(() => { window.__OBS__.disconnect(); return window.__MUTATIONS__ })
// 3 轮开关的合理上限；狂闪时这个数会是几百到上千。
if (mutations > 200) note(`开关 3 轮 DOM 变更 ${mutations} 次，疑似狂闪`)
else pass(`开关 3 轮 DOM 变更 ${mutations} 次，无狂闪`)

// 16. 规则很多时：新增按钮仍在固定位置，且新规则会滚进可视区。
await page.locator('.wtw-card-entry').first().click()
await page.waitForTimeout(900)
for (let i = 0; i < 6; i += 1) {
  const addBtn = page.getByRole('button', { name: L.add })
  if (await addBtn.count() === 0) { note('新增按钮不见了'); break }
  await addBtn.click()
  await page.waitForTimeout(250)
}
const cardCount = await page.locator('.wtw-card').count()
if (cardCount < 5) note(`规则没加够，实际 ${cardCount} 条`)
else pass(`规则增至 ${cardCount} 条`)

// 新增按钮必须常驻可见，不随内容滚走
if (!(await page.getByRole('button', { name: L.add }).isVisible().catch(() => false))) {
  note('规则多时「新增规则」不可见')
} else pass('规则多时「新增规则」仍可见')

// 17. 每条规则都有自己的启用开关，默认打开，能关掉。
const switches = page.locator('.wtw-card [role="switch"]')
const switchCount = await switches.count()
const cardCountNow = await page.locator('.wtw-card').count()
if (cardCountNow === 0) note('没有规则可测开关（用例位置错了，会假通过）')
else if (switchCount !== cardCountNow) note(`每条规则应各有一个开关：${cardCountNow} 条 / ${switchCount} 个`)
else pass(`每条规则都有开关（${switchCount} 个）`)

const firstSwitch = switches.first()
if (await firstSwitch.getAttribute('aria-checked') !== 'true') note('新建的规则应默认启用')
else pass('规则默认启用')

await firstSwitch.click()
await page.waitForTimeout(300)
if (await firstSwitch.getAttribute('aria-checked') !== 'false') note('点开关没有关掉该条')
else pass('点开关能停用该条')
if (await page.locator('.wtw-off').count() === 0) note('停用后没有视觉标记')
else pass('停用的规则有视觉标记')
if ((await page.locator('.wtw-count').first().innerText()).includes('停用')) pass('顶部计数显示停用条数')
else note('顶部计数没有反映停用条数')
await page.screenshot({ path: `${OUT}/r09-disabled.png` })

// 再点回来，确认是双向的
await firstSwitch.click()
await page.waitForTimeout(300)
if (await firstSwitch.getAttribute('aria-checked') !== 'true') note('再点开关没有恢复启用')
else pass('再点开关恢复启用')

// 最后一条（正在编辑）应已滚进列表可视区
const layout = await page.evaluate(() => {
  const list = document.querySelector('.wtw-list')
  const cards = [...document.querySelectorAll('.wtw-card')]
  const last = cards.at(-1)
  if (list === null || last === undefined) return null
  const lr = list.getBoundingClientRect()
  const cr = last.getBoundingClientRect()
  return { visible: cr.top < lr.bottom && cr.bottom > lr.top, scrolls: list.scrollHeight > list.clientHeight }
})
if (layout === null) note('拿不到列表与卡片位置')
else {
  if (!layout.visible) note('新增的规则没有滚进可视区')
  else pass('新增后自动滚到该条')
  pass(layout.scrolls ? '列表自身可滚动，头部按钮固定' : '内容未超出，无需滚动')
}
await page.screenshot({ path: `${OUT}/r08-many.png` })

console.log(problems.length === 0 ? '\n全部通过' : `\n问题 ${problems.length} 项:\n` + problems.map(p => '  - ' + p).join('\n'))
await browser.close()
process.exit(problems.length === 0 ? 0 : 1)
