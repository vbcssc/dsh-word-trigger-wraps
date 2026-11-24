# dsh-word-trigger-wraps

词语触发包裹：用户消息命中工作区词表时，用对应模板把这条消息包裹后再交给模型。

## 它做什么

你在工作区里放一个词表，写上"用户这样开头说话，就用这套结构回应"：

```yaml
version: 1
defaults:
  matchOn: leading
rules:
  - id: analyse
    match: ["分析", "排查", "analyse"]
    template: |
      请按以下结构回应：
      1. 现象与复现条件
      2. 根因
      3. 修复方案
      4. 验证方式
      <user>{{input}}</user>
```

用户打"分析这个报错"，模型实际收到的是上面整段，原文嵌在 `<user>` 里。界面上用户看到的仍然是自己打的那句话。

模板是纯文本变形，**不调用模型**，所以没有额外延迟。

## 什么时候触发

只认**用户亲手打的字**（`source.kind === 'user'`）。子代理提示词、插件注入的上下文、运行时挂上来的 context 消息一律不碰。

`matchOn` 两档：

| 值 | 含义 |
|---|---|
| `leading` | 只看开头（会先跳过开头的空白与标点） |
| `anywhere` | 全文任意位置命中即触发 |

被停用的规则（`enabled: false`）整条跳过：既不参与匹配，也不会出现在包裹结果里。

多条规则同时命中时取 `priority` 最高的一条；同优先级取词表里先写的。

同一条消息已经带 `wrappedBy` 标记时不再包裹，所以不会叠两层。

## 编辑标签页

入口在右侧边栏的「开始」页：那里有一张「包裹词表」卡片，点它在右侧栏里打开同名标签页，编辑就在标签页中进行。输入框工具栏上不放按钮。

- 规则默认折叠成一行摘要（id + 词语 + 词数），点「编辑」展开表单，点「完成」收起。规则多了才不会堆成一屏表单。
- 每条规则前面有一个启用开关，默认打开；关掉后这条不再命中，但仍留在词表里随时可再打开。停用的那条会变暗，顶部计数也会写出「其中 N 条已停用」。
- 展开后每条有 id、触发词语（每行一个）、模板、匹配位置、优先级。
- 「新增规则」放在列表上方（不与底栏挤在一起，规则多了也不用滚过整屏表单才够得着），加一条并自动展开、滚动到该条；「删除」移除一条；「保存」写回磁盘。
- 标签页整页滚动：规则列表不单独限高，读长模板时说明和按钮跟着一起滚。
- 标签页没有遮罩、也没有"关闭"这回事，所以底栏只留「保存」。每条展开的卡片里仍有一个「取消」，只还原这一条：
  新增的规则会整条移除，已有的规则回到展开时的内容。
- 保存目录显示在标签页顶部，整行可选中复制——中文长路径若被截断，就看不出到底存到哪。
- 模板缺 `{{input}}` 时标签页里当场标红，保存会被拒绝——这类错误不该等到加载时才报。

标签页只写 `<项目根>/.dsh/word-trigger-wraps/panel.yaml` 一个文件。你手写的其他 `*.yaml`
不会被标签页删掉，但如果两边出现同一个 id，加载器会报重复，那条诊断会显示出来。

**按会话创建目录定位**：标签页读写和插件判定用的是同一个目录（会话创建时的 cwd），所以
标签页里看到的就是实际生效的那份。会话中途切换工作目录不影响这一致性，但也不会跟着切。

需要 headless 或结构化装配（没有 webServer）时路由不挂，标签页读写不了词表（会报读取失败），插件其余功能照常。

## 词表字段

| 字段 | 必填 | 含义 |
|---|---|---|
| `version` | 是 | 目前只支持 `1` |
| `rules[].id` | 是 | kebab-case，跨文件唯一 |
| `rules[].match` | 是 | 待匹配词语，非空、不可为纯空白 |
| `rules[].template` | 是 | 包裹模板，**必须含 `{{input}}`** |
| `rules[].matchOn` | 否 | `leading` / `anywhere` |
| `rules[].priority` | 否 | 越大越优先 |
| `rules[].enabled` | 否 | `false` 停用该条；缺省为启用 |

模板里缺 `{{input}}` 会在加载时报错：那会把用户原话整段吞掉，模型再也看不到用户到底问了什么。

词表放在 `<projectRoot>/.dsh/word-trigger-wraps/`，加载该目录下全部 `*.yaml` 与 `*.yml`。`projectRoot` 是最近一个含 `.git` 的祖先目录。

## 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `configDirectory` | `.dsh/word-trigger-wraps` | 相对项目根的词表目录 |
| `defaultMatchOn` | `leading` | 词表未声明时的默认匹配面 |
| `maxConfigFileBytes` | `262144` | 单个词表文件大小上限 |
| `maxRules` | `200` | 合并后最大规则条数 |
| `maxWrappedChars` | `40000` | 包裹后正文长度上限，超过则不改写 |
| `enabled` | `true` | 关掉整个插件 |

非法值在加载时报错，不会静默取默认。

注意这张表里的 `enabled` 是**插件总开关**；规则条目里的 `enabled` 是**单条规则的开关**，
两者同名但各管一层。

## 失败时的表现

词表写坏时**不改任何消息**——不能因为配置有错就去动用户说的话——只往对话里追加一条可见诊断，写明文件和原因，同一版本只报一次。修好文件后下一条消息自动生效。

一个文件写坏不影响其余文件。包裹后超过 `maxWrappedChars` 时放弃改写，原样放行。

## 装

独立包，走 link 安装。

**桌面版插件页**：填 `link:D:\path\to\dsh-word-trigger-wraps`。路径必须**绝对**。

**桌面版 profile patch**：在 profile 顶层 patch 里写一条等价的 insert，`name` 指向 `index.js` 的绝对路径：

```yaml
- insert:
    - id: word-trigger-wraps
      name: 'D:\path\to\dsh-word-trigger-wraps\index.js'
      config: {}
```

首次安装前在本包目录跑一次 `pnpm install`（linked 包用检出自己的 `node_modules`），改代码后要重启。

## 与 `dsh-word-trigger-hints` 的区别

| | 本插件 | `dsh-word-trigger-hints` |
|---|---|---|
| 触发依据 | 用户消息 | 模型上一步的输出或思维链 |
| 动作 | **改写**用户消息 | **追加**一条提醒消息 |
| 时机 | 消息发出时 | 模型每次开口前 |
| 用户可见性 | 界面显示原话，模型看到包裹版 | 提醒作为一条消息可见 |

两个插件可以同时装，但要注意：它们都挂在 `agent/pre-step` 上。本插件只认 `source.kind === 'user'` 且带 `wrappedBy` 标记即幂等，所以和改写类插件（如 `dsh-prompt-hardener`）叠加时，**后执行的那个看到的是前一个改写过的文本**。如果两个都开，把不想生效的那个 `enabled` 关掉更省心。

## 已知局限

- **用户看不到改写结果。** 这是刻意的（静默改写），代价是模板写坏了用户不会当场察觉。要确认效果，去看 `wrappedBy` 标记或者让模板自己把结构写清楚。
- **一个词只触发一条规则。** 多条规则命中同一句话时不会串联包裹。
- **模板是死文本。** 不支持变量、条件、上下文引用。需要"参考刚才那个"这类动态内容时用 `dsh-structured-input`。
- **只处理文本块。** 图片等非文本块原样保留在原位，不参与匹配。
- **子串匹配会误命中。** `matchOn: anywhere` 配一个高频词会让几乎每条消息都被包裹。
- **效果未验证。** 本插件只验证了机制——包裹确实进入模型可见内容。它是否让回答更合你的意，需要你自己按实际任务判断。

## 测试

```sh
pnpm install
node --test test/*.test.mjs
```

真实 `Session` 集成测试需要 harness 源码，必须在仓库目录下跑：

```sh
cd /path/to/deepseek-harness
node --import tsx/esm ../dsh-word-trigger-wraps/test/session.integration.test.mjs
```

在其他目录下它会自动跳过。

浏览器端渲染验证（真实 Chromium + 真实 React，检查标签页类型与正文/标题槽位的注册、标签页里的编辑交互、保存目录显示）：

```sh
# playwright 与 React 借用 harness 的 apps/web/node_modules，不拉进本包依赖
WTW_CHROMIUM=<本机 chromium 可执行文件> node probe/render-check.mjs
```

它会在临时目录留一批截图，并逐项打印通过/失败，具体检查项以脚本输出为准。`WTW_LOCALE=en-US` 可换成英文环境跑一遍，
`WTW_DEBUG=1` 会在标签页渲染不出来时打印实际 DOM。

最后一轮会反复重挂标签页并统计 DOM 变更次数：注册的组件若在渲染期现造，React 会卸载重挂整棵树，
表现为标签页内容反复重建；实测值同样见脚本输出。

界面语言按 `navigator.language` 判定：中文浏览器显示中文，其余显示英文。桌面版不给
`<html>` 设 `lang`，所以不能只依赖那个属性。

## 结构

| 文件 | 职责 |
|---|---|
| `index.js` | cordis 插件入口：`name` / `inject` / `Config` / `apply` |
| `lib/config.js` | 词表解析、校验、按优先级合并（纯函数，无 I/O） |
| `lib/wrap.js` | 命中判定、模板填充、消息文本替换（纯函数） |
| `lib/workspace.js` | 项目根定位与词表加载，经 `ctx.fs` 或 `node:fs` |
| `lib/inject.js` | pre-step 决策改写、诊断与路由挂载 |
| `lib/editor.js` | 词表条目的校验与 YAML 渲染（纯函数） |
| `lib/routes.js` | 两条同源路由：读写 `panel.yaml` |
| `client.js` | 浏览器半边：右侧栏标签页类型与编辑界面 |
| `probe/render-check.mjs` | 真实浏览器渲染验证（非测试依赖） |
| `lib/message.js` | 消息构造与 summary 边界（本地最小实现） |
