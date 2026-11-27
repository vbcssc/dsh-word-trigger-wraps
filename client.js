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
    const {
      Modal, Button, Input, Switch, IconListPenOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    // 槽位之间共享状态的正式约定：按钮与面板声明同一个 handle，渲染器按
    // 「handle × sessionId」共享实例。

    /** 必须等于 host 包名。 */
    const name = 'dsh-word-trigger-wraps'

    /** host 注册的两条路由（与 index.js 保持一致）。 */
    const LIST_ROUTE = '/plugins/dsh-word-trigger-wraps/list'
    const SAVE_ROUTE = '/plugins/dsh-word-trigger-wraps/save'

    /** 样式前缀。 */
    const NS = 'wtw'
    /** 标签页类型判别值：`openTab` 用它开页，也决定卡片点开的是哪一页。 */
    const TAB_KIND = 'word-trigger-wraps'
    /**
     * 标签页实现的唯一 id，也是 body / title 两个座位的**派发键**。
     *
     * 宿主按「这个 kind 当前生效的实现 id」派发（见 sidebar-right 的 slots 契约），
     * 不是按 kind。写成 kind 时组件永远挂不上，标签页只显示"没有可用的查看方式"。
     */
    const TAB_ID = `${NS}-tabs`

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
        ruleCount: (n) => `共 ${n} 条`,
        enabledLabel: '启用这条规则',
        enabledOn: '已启用，命中时生效',
        enabledOff: '已停用，命中时跳过',
        disabledCount: (n) => `其中 ${n} 条已停用`,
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
        ruleCount: (n) => `${n} rule${n === 1 ? '' : 's'}`,
        enabledLabel: 'Enable this rule',
        enabledOn: 'Enabled',
        enabledOff: 'Disabled, skipped on match',
        disabledCount: (n) => `${n} disabled`,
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
        uid: `new-${index}-${Date.now().toString(36)}`,
        id: `rule-${index}`,
        match: ['关键词'],
        template: '请按以下结构回应：\n1. \n2. \n<user>{{input}}</user>',
        matchOn: 'leading',
        priority: 0,
        enabled: true,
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
        enabled: entry.enabled !== false,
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
    function EntryCard({ entry, index, expanded, onChange, onRemove, onToggle, onRevert, onEdit }) {
      const problems = localProblems(entry)
      const set = patch => onChange(index, { ...entry, ...patch })

      const on = entry.enabled !== false
      const toggleOn = h(Switch, {
        checked: on,
        label: translate('enabledLabel'),
        title: on ? translate('enabledOn') : translate('enabledOff'),
        onChange: next => set({ enabled: next }),
      })

      if (!expanded) {
        const terms = entry.match.filter(term => term.trim() !== '')
        return h('div', {
          className: `${NS}-card ${NS}-collapsed${on ? '' : ` ${NS}-off`}`,
          'data-wtw-uid': entry.uid,
        },
          toggleOn,
          h('span', { className: `${NS}-id` }, entry.id),
          h('span', { className: `${NS}-terms` }, terms.join(' / ') || translate('matchLabel')),
          h('span', { className: `${NS}-spacer` }),
          h('span', { className: `${NS}-count` }, translate('collapsedHint')(terms.length)),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onEdit(index) }, translate('edit')),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRemove(index) }, translate('remove')),
        )
      }

      return h('div', {
        className: `${NS}-card${on ? '' : ` ${NS}-off`}`,
        'data-wtw-uid': entry.uid,
      },
        h('div', { className: `${NS}-row` },
          h('span', { className: `${NS}-switchField` }, toggleOn),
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
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => onRevert(index) }, translate('cancel')),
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
      /**
       * 每条规则开始编辑时的快照，用于「还原」。
       * 数组里是 `undefined` 表示这条是本次新增的（没有已保存版本，还原等于丢弃）。
       */
      const [baseline, setBaseline] = React.useState({})
      const [message, setMessage] = React.useState('')
      const [directory, setDirectory] = React.useState('')
      /** 新增后要滚到哪一条；用 uid 而不是下标，避免渲染时错位。 */
      const [pendingScroll, setPendingScroll] = React.useState(null)

      // 新增的规则可能落在列表可视区之外，把它滚进来——否则用户以为按钮没反应。
      React.useEffect(() => {
        if (pendingScroll === null) return
        const node = document.querySelector(`[data-wtw-uid="${pendingScroll}"]`)
        if (node !== null && typeof node.scrollIntoView === 'function') {
          node.scrollIntoView({ block: 'nearest' })
        }
        setPendingScroll(null)
      }, [pendingScroll, entries])

      // `t` 每次渲染都是同一个字典查询，放进依赖不会引起重复拉取。
      const reload = React.useCallback(async () => {
        setPhase('loading')
        try {
          const body = await loadEntries(sessionId)
          setEntries((body.entries ?? []).map((entry, index) => ({ ...entry, uid: `e${index}` })))
          setDirectory(body.directory ?? '')
          setExpanded({})
          setBaseline({})
          setMessage('')
          setPhase('ready')
        } catch (error) {
          setMessage(`${translate('loadFailed')}：${String(error.message ?? error)}`)
          setPhase('error')
        }
      }, [sessionId])

      React.useEffect(() => { void reload() }, [reload])

      const busy = phase === 'saving'
      /** 停用的条数：顶部计数要说清"共 N 条"里有多少不生效。 */
      const offCount = entries.filter(entry => entry.enabled === false).length

      /**
       * 一条规则的身份键。
       *
       * 用下标作键会在删除后整体错位——快照会挂到另一条规则上。`uid` 在新增时生成，
       * 载入时按下标补，所以删除、重排之后仍然指向同一条。
       * @param {object} entry - 规则。
       * @returns {string} 稳定键。
       */
      const keyOf = entry => entry.uid

      const change = (at, value) => setEntries(list => list.map((item, i) => (i === at ? value : item)))
      const remove = (at) => {
        const target = entries[at]
        setEntries(list => list.filter((_item, i) => i !== at))
        setExpanded(current => {
          const next = { ...current }
          delete next[keyOf(target)]
          return next
        })
        setBaseline(current => {
          const next = { ...current }
          delete next[keyOf(target)]
          return next
        })
      }
      const toggle = (at) => {
        const key = keyOf(entries[at])
        setExpanded(current => {
          const next = { ...current }
          if (next[key] === true) delete next[key]
          else next[key] = true
          return next
        })
      }

      /**
       * 展开一条规则并记下快照。
       * @param {number} at - 规则下标。
       * @param {boolean} isNew - 本次新增的规则没有已保存版本。
       * @returns {void}
       */
      const expand = (at, isNew) => {
        const key = keyOf(entries[at])
        setExpanded(current => ({ ...current, [key]: true }))
        // 新增的规则快照记为 null：和"没有快照键"区分开，后者只会出现在不该还原的场合。
        setBaseline(current => ({ ...current, [key]: isNew ? null : entries[at] }))
      }

      /**
       * 还原一条规则的改动。
       *
       * 新增的规则直接移除；已有规则回到展开时的内容并收起。
       * @param {number} at - 规则下标。
       * @returns {void}
       */
      const revert = (at) => {
        const key = keyOf(entries[at])
        const before = baseline[key]
        if (before === null || before === undefined) {
          remove(at)
          return
        }
        setEntries(list => list.map((item, i) => (i === at ? before : item)))
        setExpanded(current => {
          const next = { ...current }
          delete next[key]
          return next
        })
        setBaseline(current => {
          const next = { ...current }
          delete next[key]
          return next
        })
      }

      const add = () => {
        // 在 setEntries 回调里再 setState 会让 updater 变成非纯函数，React 可能重跑它，
        // 所以先算好新条目，再各自 setState 一次。
        const fresh = blankEntry(entries.length + 1)
        setEntries(list => [...list, fresh])
        setExpanded(current => ({ ...current, [fresh.uid]: true }))
        setBaseline(current => ({ ...current, [fresh.uid]: null }))
        setPendingScroll(fresh.uid)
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

      const actionBar = h('div', { className: `${NS}-footer` },
        h(Button, { variant: 'ghost', size: 'sm', disabled: busy, onClick: cancel }, translate('cancel')),
        h(Button, {
          variant: 'primary',
          size: 'sm',
          disabled: busy,
          onClick: () => { void save() },
        }, busy ? translate('saving') : translate('save')),
      )

      const body = [
        // 说明与路径做成同一档小字元信息，紧贴内容区顶部；空状态用正文级字号。
        h('div', { key: 'meta', className: `${NS}-meta` },
          h('p', { className: `${NS}-desc` }, translate('panelDesc')),
          directory !== '' ? h('p', { className: `${NS}-path` }, `${translate('directory')}: ${directory}`) : null,
        ),
        message !== '' ? h('p', { key: 'note', className: `${NS}-note` }, message) : null,
        // 「新增规则」放在列表上方而不是底部：规则多了以后，底部的按钮要滚过整屏表单
        // 才够得着，而新增这个动作和列表内容无关，位置应当固定。
        // 用 outline 而不是 ghost：ghost 变体是纯文字，夹在"共 N 条"旁边会被当成小标题。
        h('div', { key: 'add', className: `${NS}-addrow` },
          h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: add }, translate('add')),
          h('span', { className: `${NS}-spacer` }),
          entries.length > 0
            ? h('span', { className: `${NS}-count` },
                translate('ruleCount')(entries.length),
                offCount > 0 ? ` · ${translate('disabledCount')(offCount)}` : null,
              )
            : null,
        ),
        h('div', { key: 'list', className: `${NS}-list` },
          entries.length === 0
            ? h('p', { className: `${NS}-empty` }, translate('empty'))
            : entries.map((entry, index) => h(EntryCard, {
              key: entry.uid,
              entry,
              index,
              expanded: expanded[entry.uid] === true,
              onChange: change,
              onRemove: remove,
              onToggle: toggle,
              onRevert: revert,
              onEdit: at => expand(at, false),
            })),
        ),
      ]

      // 标签页里没有"关闭"这回事：取消的语义降级为"丢弃未保存改动"，
      // 按钮也就没有意义了，底部只留保存。弹窗里两者都要。
      if (props.shell === 'tab') {
        return h('div', { className: `${NS}-tab` },
          body,
          h('div', { className: `${NS}-tabActions` },
            h(Button, {
              variant: 'primary',
              size: 'sm',
              disabled: busy,
              onClick: () => { void save() },
            }, busy ? translate('saving') : translate('save')),
          ),
        )
      }

      return h(Modal, {
        open: true,
        onClose: cancel,
        title: translate('panelTitle'),
        closeLabel: translate('close'),
        className: `${NS}-panel`,
        footer: actionBar,
      }, body)
    }

    /**
     * 标签页 chip 的标题。
     * @returns {object} 元素。
     */
    function WrapTabTitle() {
      return h('span', null, translate('buttonLabel'))
    }

    /**
     * 「更多工具」菜单里的一行：点开就是本插件的词表面板。
     *
     * 行自己画而不是借 ui-primitives 的菜单项：宿主菜单项不吃自定义图标，
     * 而这里要和插件其余部分保持一致的外观。
     * @param {object} props - 行属性：label、hint、onSelect、onDismiss。
     * @returns {object} 元素。
     */
    function WrapMoreRow(props) {
      const { label, hint, onSelect, onDismiss } = props
      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: `${NS}-more-row`,
        title: hint,
        onClick: () => { onDismiss(); onSelect() },
      },
        h('span', { className: `${NS}-more-glyph`, 'aria-hidden': 'true' },
          h(IconListPenOutlineRegular, { size: 14 })),
        h('span', { className: `${NS}-more-label` }, label))
    }

    /**
     * 右侧栏里的标签页形态。
     *
     * 与弹窗共用 `WrapPanel` 的取数、校验、保存逻辑，只换外壳：标签页没有遮罩，
     * 也就没有"关闭"这回事，底部只留保存。
     * @param {object} props - 标签页运行时属性。
     * @returns {object} 元素。
     */
    function WrapTab(props) {
      return h(WrapPanel, { ...(props || {}), shell: 'tab' })
    }

    /**
     * 样式。
     *
     * 三档字号，和宿主 Modal 自己的尺度对齐（标题 16 / 正文 14 / 元信息 12），
     * 不再出现"路径 12px、空状态继承 16px"这种一大一小并排的混乱。
     */
    const CSS = `
.${NS}-panel { width: min(720px, 94vw); }

/* 「更多工具」里的一行：尺寸与配色跟宿主菜单项一致。 */
.${NS}-more-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.${NS}-more-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.${NS}-more-glyph { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; color: var(--dsw-alias-menu-icon); }
.${NS}-more-glyph svg { width: 14px; height: 14px; }
/* 行文本：撑满剩余宽度，超长省略，和宿主的 .itemLabel 一致。 */
.${NS}-more-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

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

.${NS}-list { display: flex; flex-direction: column; gap: 8px; max-height: 48vh; overflow-y: auto; padding-right: 2px; }
.${NS}-empty { margin: 0; padding: 18px 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }

/* 一条规则：折叠态一行摘要，展开态才铺表单。 */
.${NS}-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, .12));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.${NS}-collapsed { flex-direction: row; align-items: center; gap: 10px; padding: 8px 12px; }
.${NS}-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; color: var(--dsw-alias-label-primary); }
.${NS}-terms { font-size: 13px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 55%; }
.${NS}-count { font-size: 12px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); white-space: nowrap; }
.${NS}-spacer { flex: 1 1 auto; min-width: 0; }

.${NS}-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
/* 开关是固定宽度的控件，别让它被 flex 拉长。 */
.${NS}-card > .${NS}-switchField { flex: 0 0 auto; display: flex; align-items: center; }
/* 右侧栏只有 ~420px：开关 + id + 优先级并排时，200px 的 basis 会把 id 挤到下一行。
   卡片内允许 id 收得更窄，一行放得下。 */
.${NS}-card > .${NS}-row > .${NS}-field { flex: 1 1 110px; }
/* 停用的规则整条降透明度：扫一眼就知道哪条不生效，但仍可点开编辑。 */
.${NS}-off > .${NS}-id,
.${NS}-off > .${NS}-terms,
.${NS}-off .${NS}-label { opacity: .5; }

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

/* 与宿主 Input.module.css 对齐：0.5px 边框取自随主题切换的 border-l4，
   回退值用半透明白——深色主题下写 rgba(0,0,0,.14) 等于看不见边框。 */
.${NS}-textarea,
.${NS}-select {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(255, 255, 255, .2));
  /* 不能用 transparent：原生下拉弹层不继承 select 背景，透明会回落成白底，
     而文字跟随深色主题取浅色，于是白底白字。 */
  background: var(--dsw-alias-bg-layer-1, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
  resize: vertical;
}
.${NS}-textarea:hover,
.${NS}-select:hover {
  border-color: var(--dsw-alias-border-l3, rgba(255, 255, 255, .28));
}
.${NS}-textarea:focus,
.${NS}-select:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary, #4d6bfe);
}
/* 弹层由系统绘制，靠 option 自己的颜色兜住。 */
.${NS}-select option {
  background: var(--dsw-alias-bg-layer-2, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
}
.${NS}-terms-input { min-height: 56px; }

.${NS}-warn { margin: 0; font-size: 12px; line-height: 16px; color: var(--dsw-alias-danger, #c0392b); }
.${NS}-note { margin: 0 0 10px; font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary); }

/* 「新增规则」贴着列表下方左对齐，不与底部动作混在一起。 */
.${NS}-addrow { display: flex; margin-top: 2px; }

.${NS}-footer { display: flex; gap: 8px; align-items: center; justify-content: flex-end; width: 100%; }
.${NS}-footer button { white-space: nowrap; flex: 0 0 auto; }

/* 右侧栏标签页形态：没有遮罩和固定标题栏，占满宿主给的高度并自己滚动。
   用 flex:1 + min-height:0 而不是 height:100%——宿主的标签页容器没有确定高度时，
   height:100% 会退化成内容高度，长表单就溢出到框外。 */
.${NS}-tab {
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  flex: 1 1 auto;
  min-height: 0;
  padding: 16px 16px 8px;
  overflow-y: auto;
}
/* 侧栏窄，列表不再限高（外框已经滚），展开的表单也就能整块读。 */
.${NS}-tab .${NS}-list { max-height: none; flex: 0 0 auto; }
/* 保存贴底：内容短时也别让它飘在中间。margin-top:auto 在列方向 flex 里推开上边距。 */
.${NS}-tabActions { display: flex; justify-content: flex-end; gap: 8px; flex: 0 0 auto; margin-top: auto; padding: 8px 0 4px; }
`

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
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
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
        own(() => mountStyles(), `${NS}: styles`)

        // 入口是「更多工具」菜单里的一行：类型照常注册，但省略 guide 卡片，
        // 否则「开始」页上会多出第二个入口。
        // 只注册卡片刻画而不注册类型是不行的——卡片列表来自已注册类型，点击要能开一个页面。
        own(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: () => t('panelTitle'),
        }), `${NS}: tab type`)

        // 「更多工具」里的一行。slots.inject 等的是那个席位被声明出来——它属于宿主的
        // 引导页，本插件没装或顺序不同都不会报错，声明到了再挂上。
        own(() => ctx.slots.inject('sidebar.right.tab.guide.actions', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide.actions',
          id: TAB_ID,
          inject: () => ({
            label: t('buttonLabel'),
            hint: t('panelDesc'),
            // openTab 会自己把侧边栏展开。
            onSelect: () => ctx.sidebarRight.openTab(TAB_KIND),
          }),
        }, WrapMoreRow)), `${NS}: more-tools row`)

        // body 与 title 是标签页真正渲染的两处；组件必须是模块级常量，否则 React
        // 每次渲染都当成新类型，卸载重挂整棵子树。
        own(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
        }, WrapTab)), `${NS}: tab body`)
        own(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: TAB_ID,
        }, WrapTabTitle)), `${NS}: tab title`)

        try {
          console.info('[word-trigger-wraps] client loaded')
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
