/**
 * 改写接线：在 `agent/pre-step` 上把命中的用户消息换成包裹版。
 *
 * 为什么这里是唯一可行的改写点：`decision.messages` 就是最终落库成 `user/message`、
 * 也是模型真正读到的那份文本（`packages/core/agent-loop/src/agent.ts:464-478`）。
 * `agent/request` 做不到——它的配置没有 messages 通道。
 *
 * 三条纪律：
 * - 只改写 `source.kind === 'user'` 的消息；子代理提示词、插件注入的上下文一律不碰。
 * - 保留整个 `source`（尤其 `rpcId`）：服务端靠它去重，丢了重发会被重复入库。
 * - 往回传决策时展开 `decision`，否则会丢掉 `startsRequestSeries` 之类的字段。
 *
 * @module dsh-word-trigger-wraps/lib/inject
 */

import { boundContextSummary, createUserMessage } from './message.js'
import { BUILTIN_DEFAULTS, parseWrapFile, mergeWrapSets } from './config.js'
import { loadRules, makeLoadCache } from './workspace.js'
import { collectUserText, isTypedByUser, replaceMessageText, resolveWrap } from './wrap.js'

/** 诊断消息的 `source.kind`。 */
export const DIAGNOSTIC_SOURCE_KIND = 'word-trigger-wraps-diagnostics'

/**
 * 造一条诊断消息。
 * @param {{file: string, message: string}} problem - 出问题的文件与说明。
 * @returns {object} 一条诊断来源的 user 消息。
 */
export function buildDiagnostic(problem) {
  const text = `包裹词表问题（${problem.file}）：${problem.message}。这条提示不影响对话，修好文件后下一条消息自动生效。`
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: DIAGNOSTIC_SOURCE_KIND,
      file: problem.file,
      form: 'notice',
      summary: boundContextSummary(`包裹词表问题：${problem.file}`),
    },
  })
}

/**
 * 对一次 pre-step 的决策做包裹改写——纯函数，不注册任何东西。
 * @param {{decision: object, rules: object[], maxWrappedChars?: number}} input - 决策、词表与长度上限。
 * @returns {{decision: object, wrapped: number, reason?: string}} 处理后的决策与被改写的条数。
 */
export function applyWraps(input) {
  const { decision, rules } = input
  if (decision.kind !== 'enter') return { decision, wrapped: 0 }
  if (rules.length === 0) return { decision, wrapped: 0 }

  const messages = []
  let wrapped = 0
  let reason
  for (const message of decision.messages) {
    if (!isTypedByUser(message)) {
      messages.push(message)
      continue
    }
    // 幂等：已经由本插件（或同族的另一个插件）包裹过的消息不再套一层。
    if (typeof message.source?.wrappedBy === 'string') {
      messages.push(message)
      continue
    }
    const collected = collectUserText(message)
    if (collected === null) {
      messages.push(message)
      continue
    }
    const resolved = resolveWrap(rules, collected.text)
    if (resolved === null) {
      messages.push(message)
      continue
    }
    if (input.maxWrappedChars !== undefined && resolved.text.length > input.maxWrappedChars) {
      // 包裹后过长会挤占上下文；宁可不改，也不要悄悄把用户的话截断。
      reason = 'too-long'
      messages.push(message)
      continue
    }
    const replaced = replaceMessageText(message, collected, resolved.text)
    messages.push({
      ...replaced,
      source: { ...replaced.source, wrappedBy: resolved.rule.id, wrappedTerm: resolved.term },
    })
    wrapped += 1
  }

  if (wrapped === 0 && reason === undefined) return { decision, wrapped }
  return { decision: { ...decision, messages }, wrapped, ...reason === undefined ? {} : { reason } }
}

/**
 * 注册 pre-step 监听器。
 * @param {object} ctx - 插件上下文。
 * @param {object} config - 已填好默认值的部署配置。
 * @returns {Promise<void>} 就绪时 resolve。
 */
export async function registerWraps(ctx, config) {
  if (config.enabled === false) return

  const cache = makeLoadCache()
  /** 已经报过诊断的文件签名，避免同一版本每条消息都报一次。 */
  const reportedDiagnostics = new Set()

  const resolver = {
    configDirectory: config.configDirectory ?? BUILTIN_DEFAULTS.configDirectory,
    maxConfigFileBytes: config.maxConfigFileBytes ?? BUILTIN_DEFAULTS.maxConfigFileBytes,
    maxRules: config.maxRules ?? BUILTIN_DEFAULTS.maxRules,
    maxWrappedChars: config.maxWrappedChars ?? BUILTIN_DEFAULTS.maxWrappedChars,
    defaultMatchOn: config.defaultMatchOn ?? BUILTIN_DEFAULTS.defaultMatchOn,
    parseWrapFile,
    mergeWrapSets,
    cache,
  }

  /**
   * 取当前会话的词表；配置问题降级为诊断，绝不抛错。
   * @param {object} agent - 当前 agent。
   * @returns {Promise<{rules: object[], diagnostics: object[]}>} 词表与诊断。
   */
  const rulesFor = async agent => {
    const fs = typeof ctx.get === 'function' ? ctx.get('fs') : undefined
    const cwd = agent.session?.header?.cwd ?? process.cwd()
    return await loadRules({ cwd, fs, ...resolver })
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    const loaded = await rulesFor(agent)
    const result = applyWraps({
      decision,
      rules: loaded.rules,
      maxWrappedChars: resolver.maxWrappedChars,
    })

    const fresh = loaded.diagnostics.filter(problem => {
      const key = `${problem.file}\u0000${problem.message}`
      if (reportedDiagnostics.has(key)) return false
      reportedDiagnostics.add(key)
      return true
    })
    if (fresh.length === 0) return result.decision

    const messages = [...result.decision.messages, ...fresh.map(buildDiagnostic)]
    return { ...result.decision, messages }
  }, { prepend: true })
}
