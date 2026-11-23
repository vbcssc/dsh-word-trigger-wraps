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

    /**
     * 当前语言下的文案查询。
     *
     * 组件必须是模块级常量才能保持身份稳定（见 `WrapPanel` 的说明），所以文案查询
     * 通过这个模块级引用传给它们，而不是让组件工厂在渲染期现造一个组件。
     * @type {Function}
     */
    let translate = key => key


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
        priorityLabel: '优先级',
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
        priorityLabel: 'Priority',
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
    function EntryCard({ entry, index, expanded, onChange, onRemove, onToggle }) {
      const problems = localProblems(entry)
      const set = patch => onChange(index, { ...entry, ...patch })

      if (!expanded) {
        const terms = entry.match.filter(term => term.trim() !== '')
        return h('div', { className: `${NS}-card ${NS}-collapsed` },
          h('span', { className: `${NS}-id` }, entry.id),
          h('span', { className: `${NS}-terms` }, terms.join(' / ') || translate('matchLabel')),
          h('span', { className: `${NS}-spacer` }),
          h('span', { className: `${NS}-count` }, translate('collapsedHint')(terms.length)),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onToggle(index) }, translate('edit')),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRemove(index) }, translate('remove')),
        )
      }

      return h('div', { className: `${NS}-card` },
        h('div', { className: `${NS}-row` },
          h('label', { className: `${NS}-field` },
            h('span', { className: `${NS}-label` }, translate('idLabel')),
            h(Input, {
              value: entry.id,
              onChange: event => set({ id: event.target.value }),
            }),
          ),
          h('label', { className: `${NS}-field ${NS}-narrow` },
            h('span', { className: `${NS}-label` }, translate('priorityLabel')),
            h(Input, {
              type: 'number',
              value: String(entry.priority),
              onChange: event => set({ priority: Number(event.target.value) }),
            }),
          ),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, translate('matchLabel')),
          h('textarea', {
            className: `${NS}-textarea ${NS}-terms-input`,
            rows: 3,
            value: entry.match.join('\n'),
            onChange: event => set({ match: event.target.value.split('\n') }),
          }),
        ),
        h('label', { className: `${NS}-field` },
          h('span', { className: `${NS}-label` }, translate('templateLabel')),
          h('textarea', {
            className: `${NS}-textarea`,
            rows: 4,
            value: entry.template,
            onChange: event => set({ template: event.target.value }),
          }),
        ),
        h('div', { className: `${NS}-actions` },
          h('label', { className: `${NS}-field ${NS}-narrow` },
            h('span', { className: `${NS}-label` }, translate('matchOnLabel')),
            h('select', {
              className: `${NS}-select`,
              value: entry.matchOn,
              onChange: event => set({ matchOn: event.target.value }),
            },
              h('option', { value: 'leading' }, translate('matchOnLeading')),
              h('option', { value: 'anywhere' }, translate('matchOnAnywhere')),
            ),
          ),
          h('span', { className: `${NS}-spacer` }),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRemove(index) }, translate('remove')),
          h(Button, { variant: 'primary', size: 'sm', onClick: () => onToggle(index) }, translate('done')),
        ),
        problems.includes('template')
          ? h('p', { className: `${NS}-warn` }, translate('placeholderMissing'))
          : null,
      )
    }

    /**
     * 编辑面板。
     *
     * 组件身份必须稳定：早先写成 `makePanel(t)` 再由宿主 `h(makePanel(t), props)`，
     * 每次渲染都产生新的函数对象，React 视为另一种组件而卸载重挂整棵子树；重挂又触发
     * `useEffect → reload → setState`，于是无限循环，界面狂闪。现在文案经 props 传入。
     * @param {object} props - 槽位运行时属性加 `t`、`onRequestClose`。
     * @returns {object|null} 元素。
     */
    function WrapPanel(props) {
      const { sessionId, onRequestClose } = props || {}
      if (sessionId === undefined) return null
      const [phase, setPhase] = React.useState('loading')
      const [entries, setEntries] = React.useState([])
      /** 展开中的规则下标集合。新增的自动展开。 */
      const [expanded, setExpanded] = React.useState({})
      const [message, setMessage] = React.useState('')
      const [directory, setDirectory] = React.useState('')

      // `t` 每次渲染都是同一个字典查询，放进依赖不会引起重复拉取。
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
          setMessage(`${translate('loadFailed')}：${String(error.message ?? error)}`)
          setPhase('error')
        }
      }, [sessionId])

      React.useEffect(() => { void reload() }, [reload])

      const busy = phase === 'saving'

      const change = (at, value) => setEntries(list => list.map((item, i) => (i === at ? value : item)))
      const remove = (at) => {
        setEntries(list => list.filter((_item, i) => i !== at))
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
        setEntries(list => {
          setExpanded(current => ({ ...current, [list.length]: true }))
          return [...list, blankEntry(list.length + 1)]
        })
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
          setMessage(translate('saved'))
        } catch (error) {
          setMessage(`${translate('saveFailed')}：${String(error.message ?? error)}`)
          setPhase('ready')
        }
      }

      return h(Modal, {
        open: true,
        onClose: cancel,
        title: translate('panelTitle'),
        closeLabel: translate('close'),
        className: `${NS}-panel`,
        footer: h('div', { className: `${NS}-footer` },
          h(Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: cancel }, translate('cancel')),
          h(Button, {
            variant: 'primary',
            size: 'sm',
            disabled: busy,
            onClick: () => { void save() },
          }, busy ? translate('saving') : translate('save')),
        ),
      },
        // 说明与路径做成同一档小字元信息，紧贴内容区顶部；空状态用正文级字号。
        h('div', { className: `${NS}-meta` },
          h('p', { className: `${NS}-desc` }, translate('panelDesc')),
          directory !== '' ? h('p', { className: `${NS}-path` }, `${translate('directory')}: ${directory}`) : null,
        ),
        message !== '' ? h('p', { className: `${NS}-note` }, message) : null,
        h('div', { className: `${NS}-list` },
          entries.length === 0
            ? h('p', { className: `${NS}-empty` }, translate('empty'))
            : entries.map((entry, index) => h(EntryCard, {
              key: `${entry.id}-${index}`,
              entry,
              index,
              expanded: expanded[index] === true,
              onChange: change,
              onRemove: remove,
              onToggle: toggle,
            })),
        ),
        h('div', { className: `${NS}-addrow` },
          h(Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: add }, translate('add')),
        ),
      )
    }
    /**
     * 工具栏按钮。
     *
     * @param {object} props - 槽位运行时属性。
     * @returns {object} 元素。
     */
    function WrapTrigger(props) {
      const { useStore, actions } = props || {}
      const active = typeof useStore === 'function' ? useStore(state => state.open) : false
      return h(Button, {
        variant: 'ghost',
        size: 'sm',
        'aria-haspopup': 'dialog',
        'aria-expanded': active,
        title: translate('buttonLabel'),
        onClick: () => { if (actions) actions.open() },
      }, translate('buttonLabel'))
    }

    /**
     * 面板宿主：订阅 store，闭合时不渲染。
     * @param {object} props - 槽位运行时属性。
     * @returns {object|null} 元素。
     */
    function WrapPanelHost(props) {
      const { useStore, actions } = props || {}
      const open = typeof useStore === 'function' ? useStore(state => state.open) : false
      if (!open) return null
      return h(WrapPanel, {
        ...props,
        onRequestClose: () => { if (actions) actions.close() },
      })
    }

    /**
     * 样式。
     *
     * 三档字号，和宿主 Modal 自己的尺度对齐（标题 16 / 正文 14 / 元信息 12），
     * 不再出现"路径 12px、空状态继承 16px"这种一大一小并排的混乱。
     */
    const CSS = `
.${NS}-panel { width: min(720px, 94vw); }

/* 说明与保存目录合成一块元信息：12px、次级色、行高紧凑，与正文拉开层级。 */
.${NS}-meta { display: flex; flex-direction: column; gap: 2px; margin-bottom: 14px; }
.${NS}-desc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.${NS}-path {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
  word-break: break-all;
  user-select: text;
  opacity: .85;
}

.${NS}-list { display: flex; flex-direction: column; gap: 8px; max-height: 46vh; overflow-y: auto; }
.${NS}-empty { margin: 0; padding: 18px 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }

/* 一条规则：折叠态一行摘要，展开态才铺表单。 */
.${NS}-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-secondary, var(--dsw-alias-border, rgba(0,0,0,.1)));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.${NS}-collapsed { flex-direction: row; align-items: center; gap: 10px; padding: 8px 12px; }
.${NS}-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: var(--dsw-alias-label-primary); }
.${NS}-terms { font-size: 13px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 55%; }
.${NS}-count { font-size: 12px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); white-space: nowrap; }
.${NS}-spacer { flex: 1 1 auto; min-width: 0; }

.${NS}-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
/* 展开态底部动作行：匹配位置在左，删除与完成靠右。 */
.${NS}-actions { display: flex; gap: 8px; align-items: flex-end; }
.${NS}-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
/* 只写横向伸缩：列方向容器里 flex-basis 是**高度**，早先把输入框钉成了 200px。 */
.${NS}-card > .${NS}-field { flex: 0 0 auto; }
.${NS}-row > .${NS}-field { flex: 1 1 200px; }
.${NS}-card > .${NS}-row > .${NS}-narrow { flex: 0 0 110px; }
.${NS}-narrow { flex: 0 0 96px; }
/* Input 是宿主的块级控件，默认吃满容器；数字档位不需要那么宽。 */
.${NS}-narrow input { width: 100%; }
.${NS}-label { font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }

.${NS}-textarea,
.${NS}-select {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border, rgba(0,0,0,.14));
  background: var(--dsw-alias-bg, transparent);
  color: inherit;
  resize: vertical;
}
.${NS}-terms-input { min-height: 56px; }

.${NS}-warn { margin: 0; font-size: 12px; line-height: 16px; color: var(--dsw-alias-danger, #c0392b); }
.${NS}-note { margin: 0 0 10px; font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary); }

/* 「新增规则」贴着列表下方左对齐，不与底部动作混在一起。 */
.${NS}-addrow { display: flex; margin-top: 2px; }

.${NS}-footer { display: flex; gap: 8px; align-items: center; justify-content: flex-end; width: 100%; }
.${NS}-footer button { white-space: nowrap; flex: 0 0 auto; }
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
        translate = t
        // 一个 handle 供两个槽位共享：按钮点开的正是面板要读的那一份。
        const store = createStore()

        own(() => mountStyles(), `${NS}: styles`)
        // 注册的必须是**模块级组件**，文案作为 prop 传入：`t` 每次 `apply` 只造一份，
        // 但组件若在注册处现造，每次渲染都会变成新类型。
        own(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: NS,
          // 避开「结构化」的 31 与「硬邦邦」的 30，排在它们之后。
          order: 40,
          label: () => t('buttonLabel'),
          store,
        }, WrapTrigger)), `${NS}: trigger`)
        own(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: `${NS}-panel`,
          // 避开 20（DSH 自己的 QueueDock）与 21（结构化）：相等 order 的先后
          // 取决于插件物化次序，不确定。
          order: 22,
          label: () => t('panelTitle'),
          store,
        }, WrapPanelHost)), `${NS}: panel`)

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
