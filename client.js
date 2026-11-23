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
      },
    }

    /** 取当前语言下的字典。 */
    function makeT(locale) {
      const table = DICT[String(locale || '').toLowerCase().startsWith('zh') ? 'zh' : 'en']
      return key => table[key] ?? key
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

    /** 面板里的单条规则编辑器。 */
    function EntryCard({ entry, index, t, onChange, onRemove }) {
      const problems = localProblems(entry)
      const set = patch => onChange(index, { ...entry, ...patch })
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
          h(Button, {
            variant: 'ghost',
            size: 'sm',
            onClick: () => onRemove(index),
          }, t('remove')),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, t('matchLabel')),
          h('textarea', {
            className: `${NS}-textarea ${NS}-short`,
            value: entry.match.join('\n'),
            onChange: event => set({ match: event.target.value.split('\n') }),
          }),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, t('templateLabel')),
          h('textarea', {
            className: `${NS}-textarea`,
            rows: 8,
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
        const [message, setMessage] = React.useState('')
        const [directory, setDirectory] = React.useState('')

        const reload = React.useCallback(async () => {
          setPhase('loading')
          try {
            const body = await loadEntries(sessionId)
            setEntries(body.entries ?? [])
            setDirectory(body.directory ?? '')
            setMessage('')
            setPhase('ready')
          } catch (error) {
            setMessage(`${t('loadFailed')}：${String(error.message ?? error)}`)
            setPhase('error')
          }
        }, [sessionId])

        React.useEffect(() => { void reload() }, [reload])

        const busy = phase === 'saving'
        const save = async () => {
          setPhase('saving')
          setMessage('')
          try {
            await saveEntries(sessionId, entries.map(normalize))
            setMessage(t('saved'))
            setPhase('ready')
            await reload()
          } catch (error) {
            setMessage(`${t('saveFailed')}：${String(error.message ?? error)}`)
            setPhase('ready')
          }
        }

        return h(Modal, {
          open: true,
          onClose: () => { if (!busy && typeof onRequestClose === 'function') onRequestClose() },
          title: t('panelTitle'),
          closeLabel: t('close'),
          description: t('panelDesc'),
          className: `${NS}-panel`,
          contentClassName: `${NS}-panelContent`,
          footer: h('div', { className: `${NS}-footer` },
            directory !== '' ? h('span', { className: `${NS}-path` }, `${t('directory')}: ${directory}`) : null,
            message !== '' ? h('span', { className: `${NS}-note` }, message) : null,
            h('span', { className: `${NS}-spacer` }),
            h(Button, {
              variant: 'ghost',
              size: 'sm',
              onClick: () => setEntries(list => [...list, blankEntry(list.length + 1)]),
            }, t('add')),
            h(Button, {
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => { void save() },
            }, busy ? t('saving') : t('save')),
          ),
        },
          entries.length === 0
            ? h('p', { className: `${NS}-empty` }, t('empty'))
            : entries.map((entry, index) => h(EntryCard, {
              key: index,
              entry,
              index,
              t,
              onChange: (at, next) => setEntries(list => list.map((item, i) => (i === at ? next : item))),
              onRemove: at => setEntries(list => list.filter((_item, i) => i !== at)),
            })),
        )
      }
    }

    /** 工具栏按钮。 */
    function makeTrigger(t) {
      return function WrapTrigger(props) {
        const { onOpen } = props || {}
        return h(Button, {
          variant: 'ghost',
          size: 'sm',
          onClick: () => { if (typeof onOpen === 'function') onOpen() },
        }, t('buttonLabel'))
      }
    }

    /** 样式。 */
    const CSS = `
.${NS}-panel { width: min(760px, 92vw); }
.${NS}-panelContent { display: flex; flex-direction: column; gap: 12px; max-height: 62vh; overflow: auto; }
.${NS}-card { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border, rgba(0,0,0,.12)); border-radius: 10px; }
.${NS}-row { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; }
.${NS}-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 200px; min-width: 0; }
.${NS}-narrow { flex: 0 0 140px; }
.${NS}-label { font-size: 12px; opacity: .72; }
.${NS}-textarea, .${NS}-select { width: 100%; box-sizing: border-box; font: inherit; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border, rgba(0,0,0,.14)); background: var(--dsw-alias-bg, transparent); color: inherit; resize: vertical; }
.${NS}-short { min-height: 64px; }
.${NS}-empty { opacity: .7; margin: 0; }
.${NS}-warn { color: var(--dsw-alias-danger, #c0392b); font-size: 12px; margin: 0; }
.${NS}-note { font-size: 12px; opacity: .8; }
.${NS}-path { font-size: 12px; opacity: .6; font-family: ui-monospace, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
.${NS}-footer { display: flex; gap: 8px; align-items: center; width: 100%; }
.${NS}-spacer { flex: 1 1 auto; }
`

    /**
     * 造一个极小的外部 store：面板开合状态。
     *
     * 不能在 `apply` 里调 `React.useState` —— 那是普通函数而不是组件，hooks 只能在组件
     * 内部调用。store 用订阅通知组件重渲染。
     * @returns {{get: () => boolean, set: (next: boolean) => void, subscribe: (fn: Function) => Function}} store。
     */
    function createOpenStore() {
      let value = false
      const listeners = new Set()
      return {
        get: () => value,
        set: next => {
          if (value === next) return
          value = next
          for (const listener of [...listeners]) {
            try {
              listener()
            } catch {
              // 单个订阅者坏了不影响其余。
            }
          }
        },
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    /**
     * 订阅 store 并在变化时重渲染。
     * @param {object} store - `createOpenStore` 的产物。
     * @returns {boolean} 当前值。
     */
    function useOpen(store) {
      const [, bump] = React.useState(0)
      React.useEffect(() => store.subscribe(() => bump(n => n + 1)), [store])
      return store.get()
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
          const dispose = ctx.effect(fn, label)
          if (typeof dispose === 'function') disposers.push(dispose)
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

        const locale = typeof document !== 'undefined' ? document.documentElement?.lang : ''
        const t = makeT(locale)
        const openStore = createOpenStore()
        const store = { open: openStore }

        own(() => mountStyles(), `${NS}: styles`)
        own(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: NS,
          order: 40,
          label: () => t('buttonLabel'),
          store,
        }, props => makeTrigger(t)({ ...props, onOpen: () => openStore.set(true) }))), `${NS}: trigger`)
        own(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: `${NS}-panel`,
          order: 24,
          label: () => t('panelTitle'),
          store,
        }, function WrapPanelHost(props) {
          // 订阅放在组件里，开合才会触发这一格重渲染。
          return useOpen(openStore)
            ? makePanel(t)({ ...props, onRequestClose: () => openStore.set(false) })
            : null
        })), `${NS}: panel`)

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
        return { DICT, CSS, LIST_ROUTE, SAVE_ROUTE, blankEntry, localProblems, normalize, makeT }
      },
    }
  },
})
