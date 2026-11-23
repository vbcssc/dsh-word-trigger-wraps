/**
 * dsh-word-trigger-wraps — 浏览器半边。
 *
 * 两个注册：
 * - `conversation.input.left`：输入框工具行左侧的紧凑按钮，点开编辑面板。
 * - `conversation.input.dock`：编辑面板（整宽浮层，`Modal` portal 到 body）。
 *
 * 刻意的取舍：
 * - 只用平台共享模块（`react` / `dsh-client-store` / `dsh-client-ui-primitives`），零自带依赖。
 * - 自带 zh/en 字典，不依赖宿主语言域（与 `dsh-context-edit` 同策略）。
 * - 面板只改一个文件（`panel.yaml`）。手写的其他词表不动，重复 id 的冲突由宿主诊断呈现。
 * - 保存前先本地校验一遍：缺 `{{input}}` 的模板绝不能发出去。
 *
 * @module dsh-word-trigger-wraps/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-word-trigger-wraps',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { Modal, Button, Input } = require('@deepseek-ai/dsh-client-ui-primitives')
    // 槽位之间共享状态的正式约定：按钮与面板声明同一个 handle，渲染器按
    // 「handle × sessionId」共享实例。
    const { defineStore } = require('@deepseek-ai/dsh-client-store')

    /** 必须等于 host 包名。 */
    const name = 'dsh-word-trigger-wraps'

    /** host 注册的两条路由（与 index.js 保持一致）。 */
    const LIST_ROUTE = '/plugins/dsh-word-trigger-wraps/list'
    const SAVE_ROUTE = '/plugins/dsh-word-trigger-wraps/save'

    /** 样式前缀。 */
    const NS = 'wtw'

    /** 语言字典。 */
    const DICT = {
      zh: {
        buttonLabel: '包裹词表',
        panelTitle: '包裹词表',
        panelDesc: '用户消息命中这些词语时，用模板把消息包裹后再交给模型。',
        empty: '还没有规则。点「新增规则」开始。',
        add: '新增规则',
        save: '保存',
        saving: '保存中…',
        close: '关闭',
        remove: '删除',
        idLabel: 'id（kebab-case，唯一）',
        matchLabel: '触发词语（每行一个）',
        templateLabel: '模板（必须含 {{input}}）',
        matchOnLabel: '匹配位置',
        matchOnLeading: '只看开头',
        matchOnAnywhere: '任意位置',
        priorityLabel: '优先级（越大越优先）',
        saved: '已保存',
        loadFailed: '读取词表失败',
        saveFailed: '保存失败',
        placeholderMissing: '模板缺少 {{input}}，用户原话会被丢弃',
        directory: '保存目录',
        cancel: '取消',
        edit: '编辑',
        done: '完成',
        collapsedHint: (n) => `${n} 个词`,
        removeConfirm: '再点一次删除',
        unsaved: '有未保存的修改',
      },
      en: {
        buttonLabel: 'Wrap rules',
        panelTitle: 'Wrap rules',
        panelDesc: 'When a user message matches a term, the message is wrapped by its template before reaching the model.',
        empty: 'No rules yet. Start with "Add rule".',
        add: 'Add rule',
        save: 'Save',
        saving: 'Saving…',
        close: 'Close',
        remove: 'Remove',
        idLabel: 'id (kebab-case, unique)',
        matchLabel: 'Trigger terms (one per line)',
        templateLabel: 'Template (must contain {{input}})',
        matchOnLabel: 'Match position',
        matchOnLeading: 'Leading only',
        matchOnAnywhere: 'Anywhere',
        priorityLabel: 'Priority (higher wins)',
        saved: 'Saved',
        loadFailed: 'Failed to load rules',
        saveFailed: 'Failed to save',
        placeholderMissing: 'Template lacks {{input}}; the user text would be dropped',
        directory: 'Saved to',
        cancel: 'Cancel',
        edit: 'Edit',
        done: 'Done',
        collapsedHint: (n) => `${n} term${n === 1 ? '' : 's'}`,
        removeConfirm: 'Click again to delete',
        unsaved: 'Unsaved changes',
      },
    }

    /**
     * 取当前语言下的字典。
     * @param {string} locale - 语言标记，如 `zh-CN`。
     * @returns {Function} 按 key 取文案。
     */
    function makeT(locale) {
      const table = DICT[String(locale || '').toLowerCase().startsWith('zh') ? 'zh' : 'en']
      return key => table[key] ?? key
    }

    /**
     * 判定界面语言。
     *
     * 主依据是 `navigator.language`：桌面版不给 `<html>` 设 `lang`，早先只看那个属性，
     * 中文环境下也落到英文分支。`lang` 只作为补充，读不到任何线索时默认中文。
     * @returns {'zh'|'en'} 语言。
     */
    function pickLang() {
      try {
        const fromNavigator = typeof navigator !== 'undefined' && typeof navigator.language === 'string'
          ? navigator.language
          : ''
        if (fromNavigator !== '') return fromNavigator.toLowerCase().startsWith('zh') ? 'zh' : 'en'
        const fromDocument = typeof document !== 'undefined' ? document.documentElement?.lang : ''
        if (typeof fromDocument === 'string' && fromDocument !== '') {
          return fromDocument.toLowerCase().startsWith('zh') ? 'zh' : 'en'
        }
        return 'zh'
      } catch {
        return 'zh'
      }
    }

    /** 一条空规则。 */
    function blankEntry(index) {
      // 词语不能给空串：空串过不了校验，用户点保存会莫名其妙失败。放一个待替换的占位词。
      return {
        id: `rule-${index}`,
        match: ['关键词'],
        template: '请按以下结构回应：\n1. \n2. \n<user>{{input}}</user>',
        matchOn: 'leading',
        priority: 0,
      }
    }

    /** 请求宿主读词表。 */
    async function loadEntries(sessionId) {
      const res = await fetch(`${LIST_ROUTE}?sessionId=${encodeURIComponent(sessionId || '')}`, { cache: 'no-store' })
      const body = await res.json()
      if (body.ok !== true) throw new Error((body.errors ?? ['load failed']).join('；'))
      return body
    }

    /** 请求宿主写词表。 */
    async function saveEntries(sessionId, entries) {
      const res = await fetch(SAVE_ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, entries }),
      })
      const body = await res.json()
      if (body.ok !== true) throw new Error((body.errors ?? ['save failed']).join('；'))
      return body
    }

    /** 本地校验：模板必须含占位符，词语不能全空。 */
    function localProblems(entry) {
      const problems = []
      if (typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id)) problems.push('id')
      if (!Array.isArray(entry.match) || entry.match.filter(term => term.trim() !== '').length === 0) problems.push('match')
      if (typeof entry.template !== 'string' || !entry.template.includes('{{input}}')) problems.push('template')
      return problems
    }

    /** 把编辑态里的词语数组合并成提交形状。 */
    function normalize(entry) {
      return {
        id: entry.id.trim(),
        match: entry.match.map(term => term.trim()).filter(term => term !== ''),
        template: entry.template,
        matchOn: entry.matchOn,
        priority: Number.isSafeInteger(Number(entry.priority)) ? Number(entry.priority) : 0,
      }
    }

    /**
     * 面板里的单条规则。
     *
     * 两种形态：折叠成一行摘要（默认），或展开成编辑表单。规则一多，全部展开会把面板
     * 撑成一屏堆叠的表单，看不出有几条、哪条是哪条，所以默认折叠。
     * @param {object} props - 槽位运行时传入的组件属性。
     * @returns {object|null} 元素。
     */
    function EntryCard({ entry, index, t, expanded, onChange, onRemove, onToggle }) {
      const problems = localProblems(entry)
      const set = patch => onChange(index, { ...entry, ...patch })

      if (!expanded) {
        const terms = entry.match.filter(term => term.trim() !== '')
        return h('div', { className: `${NS}-card ${NS}-collapsed` },
          h('div', { className: `${NS}-row` },
            h('span', { className: `${NS}-id` }, entry.id),
            h('span', { className: `${NS}-terms` }, terms.join(' / ') || t('matchLabel')),
            h('span', { className: `${NS}-spacer` }),
            h('span', { className: `${NS}-hint` }, t('collapsedHint')(terms.length)),
            h(Button, { variant: 'ghost', size: 'sm', onClick: () => onToggle(index) }, t('edit')),
            h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRemove(index) }, t('remove')),
          ),
          problems.length > 0
            ? h('p', { className: `${NS}-warn` }, problems.includes('template') ? t('placeholderMissing') : t('unsaved'))
            : null,
        )
      }

      return h('div', { className: `${NS}-card` },
        h('div', { className: `${NS}-row` },
          h('label', { className: `${NS}-field` },
            h('span', { className: `${NS}-label` }, t('idLabel')),
            h(Input, {
              value: entry.id,
              onChange: event => set({ id: event.target.value }),
            }),
          ),
          h('label', { className: `${NS}-field ${NS}-narrow` },
            h('span', { className: `${NS}-label` }, t('priorityLabel')),
            h(Input, {
              type: 'number',
              value: String(entry.priority),
              onChange: event => set({ priority: Number(event.target.value) }),
            }),
          ),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onToggle(index) }, t('done')),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRemove(index) }, t('remove')),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, t('matchLabel')),
          h('textarea', {
            className: `${NS}-textarea ${NS}-terms-input`,
            rows: 3,
            value: entry.match.join('\n'),
            onChange: event => set({ match: event.target.value.split('\n') }),
          }),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, t('templateLabel')),
          h('textarea', {
            className: `${NS}-textarea`,
            rows: 6,
            value: entry.template,
            onChange: event => set({ template: event.target.value }),
          }),
        ),
        h('div', { className: `${NS}-row` },
          h('label', { className: `${NS}-field ${NS}-narrow` },
            h('span', { className: `${NS}-label` }, t('matchOnLabel')),
            h('select', {
              className: `${NS}-select`,
              value: entry.matchOn,
              onChange: event => set({ matchOn: event.target.value }),
            },
              h('option', { value: 'leading' }, t('matchOnLeading')),
              h('option', { value: 'anywhere' }, t('matchOnAnywhere')),
            ),
          ),
        ),
        problems.includes('template')
          ? h('p', { className: `${NS}-warn` }, t('placeholderMissing'))
          : null,
      )
    }

    /** 编辑面板。 */
    function makePanel(t) {
      return function WrapPanel(props) {
        const { sessionId, onRequestClose } = props || {}
        if (sessionId === undefined) return null
        const [phase, setPhase] = React.useState('loading')
        const [entries, setEntries] = React.useState([])
        /** 展开中的规则下标集合。新增的自动展开。 */
        const [expanded, setExpanded] = React.useState({})
        const [message, setMessage] = React.useState('')
        const [directory, setDirectory] = React.useState('')

        const reload = React.useCallback(async () => {
          setPhase('loading')
          try {
            const body = await loadEntries(sessionId)
            setEntries(body.entries ?? [])
            setDirectory(body.directory ?? '')
            setExpanded({})
            setMessage('')
            setPhase('ready')
          } catch (error) {
            setMessage(`${t('loadFailed')}：${String(error.message ?? error)}`)
            setPhase('error')
          }
        }, [sessionId])

        React.useEffect(() => { void reload() }, [reload])

        const busy = phase === 'saving'

        const update = (next) => {
          setEntries(next)
        }

        const change = (at, value) => update(entries.map((item, i) => (i === at ? value : item)))
        const remove = (at) => {
          update(entries.filter((_item, i) => i !== at))
          // 下标会整体前移，展开集合一律清空，避免展开错行。
          setExpanded({})
        }
        const toggle = (at) => setExpanded(current => {
          const next = { ...current }
          if (next[at] === true) delete next[at]
          else next[at] = true
          return next
        })
        const add = () => {
          const index = entries.length
          update([...entries, blankEntry(index + 1)])
          setExpanded(current => ({ ...current, [index]: true }))
        }

        /**
         * 取消：丢弃未保存的改动并关闭。
         *
         * 直接关闭、不再 reload：用户点「取消」就是要退出，重新拉一遍数据只会让面板
         * 留在原地、改动却悄悄消失，看起来像按钮没反应。
         */
        const cancel = () => {
          if (busy) return
          if (typeof onRequestClose === 'function') onRequestClose()
        }

        const save = async () => {
          setPhase('saving')
          setMessage('')
          try {
            await saveEntries(sessionId, entries.map(normalize))
            setPhase('ready')
            await reload()
            setMessage(t('saved'))
          } catch (error) {
            setMessage(`${t('saveFailed')}：${String(error.message ?? error)}`)
            setPhase('ready')
          }
        }

        return h(Modal, {
          open: true,
          onClose: cancel,
          title: t('panelTitle'),
          closeLabel: t('close'),
          description: t('panelDesc'),
          className: `${NS}-panel`,
          contentClassName: `${NS}-panelContent`,
          footer: h('div', { className: `${NS}-footer` },
            message !== '' ? h('span', { className: `${NS}-note` }, message) : null,
            h('span', { className: `${NS}-spacer` }),
            h(Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: add }, t('add')),
            h(Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: cancel }, t('cancel')),
            h(Button, {
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => { void save() },
            }, busy ? t('saving') : t('save')),
          ),
        },
          // 路径单独一行并允许换行：底部栏放不下中文长路径，截断后看不出保存到哪，
          // 而"存错目录"正是这个面板最该避免的误会。
          directory !== ''
            ? h('p', { className: `${NS}-path` }, `${t('directory')}: ${directory}`)
            : null,
          entries.length === 0
            ? h('p', { className: `${NS}-empty` }, t('empty'))
            : entries.map((entry, index) => h(EntryCard, {
              key: `${entry.id}-${index}`,
              entry,
              index,
              t,
              expanded: expanded[index] === true,
              onChange: change,
              onRemove: remove,
              onToggle: toggle,
            })),
        )
      }
    }

    /**
     * 工具栏按钮。
     *
     * 直接从槽位运行时读 `store` / `useStore` / `actions`，不再由外层工厂把 props 拼进去：
     * 槽位组件是被 React 渲染的，外层再直接调用一次就会变成普通函数调用。
     * @param {Function} t - 字典查询。
     * @returns {Function} 组件。
     */
    function makeTrigger(t) {
      return function WrapTrigger(props) {
        const { useStore, actions } = props || {}
        const active = typeof useStore === 'function' ? useStore(state => state.open) : false
        return h(Button, {
          variant: 'ghost',
          size: 'sm',
          'aria-haspopup': 'dialog',
          'aria-expanded': active,
          title: t('buttonLabel'),
          onClick: () => { if (actions) actions.open() },
        }, t('buttonLabel'))
      }
    }

    /**
     * 面板宿主：订阅 store，闭合时才渲染。
     *
     * 面板本身是普通组件（内部有 hooks），必须作为元素交给 React 渲染，
     * 不能 `makePanel(t)(props)` 直接调用——那样 hooks 会落在渲染上下文之外。
     * @param {Function} t - 字典查询。
     * @returns {Function} 组件。
     */
    function makePanelHost(t) {
      return function WrapPanelHost(props) {
        const { useStore, actions } = props || {}
        const open = typeof useStore === 'function' ? useStore(state => state.open) : false
        if (!open) return null
        return h(makePanel(t), { ...props, onRequestClose: () => { if (actions) actions.close() } })
      }
    }

    /** 样式。 */
    const CSS = `
.${NS}-panel { width: min(760px, 92vw); }
.${NS}-panelContent { display: flex; flex-direction: column; gap: 10px; max-height: 62vh; overflow: auto; }
.${NS}-card { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border, rgba(0,0,0,.12)); border-radius: 10px; }
.${NS}-collapsed { gap: 4px; }
.${NS}-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.${NS}-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
/* 只写横向伸缩。早先这里写的是 \`flex: 1 1 200px\`——在列方向的容器里，
   flex-basis 就是**高度**，于是每个输入框被钉到 200px 高，一屏只放得下一条规则。 */
.${NS}-card > .${NS}-field { flex: 0 0 auto; }
.${NS}-row > .${NS}-field { flex: 1 1 200px; }
.${NS}-narrow { flex: 0 0 140px; }
.${NS}-label { font-size: 12px; opacity: .72; }
.${NS}-id { font-family: ui-monospace, monospace; font-size: 13px; }
.${NS}-terms { font-size: 13px; opacity: .85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60%; }
.${NS}-hint { font-size: 12px; opacity: .55; }
.${NS}-textarea, .${NS}-select { width: 100%; box-sizing: border-box; font: inherit; font-size: 13px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border, rgba(0,0,0,.14)); background: var(--dsw-alias-bg, transparent); color: inherit; resize: vertical; }
.${NS}-terms-input { min-height: 60px; }
.${NS}-empty { opacity: .7; margin: 0; }
.${NS}-warn { color: var(--dsw-alias-danger, #c0392b); font-size: 12px; margin: 0; }
/* 路径占满一行、按字符断行、可选中复制。早先用 max-width: 40% + ellipsis，
   中文长路径被截成 "D:\\docker_and_big_models\\开源仓…"，看不出实际保存到哪。 */
.${NS}-path { font-size: 12px; opacity: .6; font-family: ui-monospace, monospace; margin: 0; overflow-wrap: anywhere; word-break: break-all; user-select: text; }
.${NS}-note { font-size: 12px; opacity: .8; }
.${NS}-footer { display: flex; gap: 8px; align-items: center; width: 100%; flex-wrap: nowrap; }
/* 按钮文字不许折行：底栏挤窄时「新增规则」会折成两行、「取消/保存」各占一列，
   看起来像竖排按钮。 */
.${NS}-footer button { white-space: nowrap; flex: 0 0 auto; }
.${NS}-spacer { flex: 1 1 auto; min-width: 0; }
`

    /**
     * 面板开合的共享 store。
     *
     * 按钮与面板声明**同一个 handle、同一 scope**，渲染器按「handle × sessionId」共享
     * 实例，所以按钮点开的正是面板要读的那一份。这是宿主对槽位间通信的正式约定；
     * 在 `apply` 里用 `React.useState` 自己做一份不行——那是普通函数，hooks 会落在
     * 渲染上下文之外。
     * @returns {object} `defineStore` 的 handle。
     */
    function createStore() {
      return defineStore({
        init: () => ({ open: false }),
        actions: {
          open: draft => { draft.open = true },
          close: draft => { draft.open = false },
        },
      })
    }

    /** 把样式挂到 document 上。 */
    function mountStyles() {
      if (document.getElementById(`${NS}-styles`) !== null) return () => {}
      const style = document.createElement('style')
      style.id = `${NS}-styles`
      style.textContent = CSS
      document.head.appendChild(style)
      return () => {
        try {
          style.remove()
        } catch {
          // 已经被移除就算了。
        }
      }
    }

    return {
      name,
      // 未声明的服务在 cordis 里读取会直接抛错。
      inject: ['slots'],
      apply(ctx) {
        // HMR 会重跑 apply 而不先卸载旧实例：先拆掉上一份，避免槽位重复注册。
        try {
          if (typeof window.__WTW_DISPOSE__ === 'function') window.__WTW_DISPOSE__()
        } catch {
          // 旧实例已经烂了也不影响新实例。
        }
        const disposers = []
        const own = (fn, label) => {
          // `ctx.effect` 会立即执行 fn；抛错时 disposer 拿不到，槽位就没注册上。
          // 把错误打出来，否则表现为"插件加载了但按钮没有"，无从查起。
          try {
            const dispose = ctx.effect(fn, label)
            if (typeof dispose === 'function') disposers.push(dispose)
          } catch (error) {
            console.error(`[word-trigger-wraps] ${label} failed: ${String(error?.stack ?? error?.message ?? error)}`)
          }
        }
        window.__WTW_DISPOSE__ = () => {
          for (const dispose of disposers.splice(0)) {
            try {
              dispose()
            } catch {
              // 逐个拆，坏一个不影响其余。
            }
          }
        }

        const t = makeT(pickLang())
        // 一个 handle 供两个槽位共享：按钮点开的正是面板要读的那一份。
        const store = createStore()

        own(() => mountStyles(), `${NS}: styles`)
        own(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: NS,
          // 避开「结构化」的 31 与「硬邦邦」的 30，排在它们之后。
          order: 40,
          label: () => t('buttonLabel'),
          store,
        }, makeTrigger(t))), `${NS}: trigger`)
        own(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: `${NS}-panel`,
          // 避开 20（DSH 自己的 QueueDock）与 21（结构化）：相等 order 的先后
          // 取决于插件物化次序，不确定。
          order: 22,
          label: () => t('panelTitle'),
          store,
        }, makePanelHost(t))), `${NS}: panel`)

        try {
          console.info('[word-trigger-wraps] client loaded', {
            leftEntries: typeof ctx.slots.entries === 'function' ? ctx.slots.entries('conversation.input.left').length : 'n/a',
            dockEntries: typeof ctx.slots.entries === 'function' ? ctx.slots.entries('conversation.input.dock').length : 'n/a',
          })
        } catch {
          // 自检失败不影响功能。
        }
      },
      get __internals() {
        return { DICT, CSS, LIST_ROUTE, SAVE_ROUTE, blankEntry, localProblems, normalize, makeT, pickLang }
      },
    }
  },
})
