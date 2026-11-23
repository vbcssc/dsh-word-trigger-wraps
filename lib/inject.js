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
import { handleGet, handleSave, isTrustedWrite, readJsonBody } from './routes.js'

/** 诊断消息的 `source.kind`。 */
export const DIAGNOSTIC_SOURCE_KIND = 'word-trigger-wraps-diagnostics'

/** 面板读词表。 */
export const LIST_ROUTE = '/plugins/dsh-word-trigger-wraps/list'

/** 面板写词表。 */
export const SAVE_ROUTE = '/plugins/dsh-word-trigger-wraps/save'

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

  mountRoutes(ctx, resolver)
}

/**
 * 挂两条同源路由，供编辑面板读写当前项目的词表。
 *
 * `webServer` 通常晚于本插件就绪：裸访问 `ctx.webServer` 会抛
 * `cannot get property "webServer" without inject`，路由一次都注册不上，所以必须走
 * `ctx.inject(['webServer'], ...)` 延迟到它可用之后再注册。
 * @param {object} ctx - 插件上下文。
 * @param {object} resolver - 词表定位与上限。
 * @returns {void}
 */
function mountRoutes(ctx, resolver) {
  /**
   * 取会话 cwd；面板据此定位项目根。
   *
   * 会话 id 可能来自查询串（GET）或请求体（POST），所以由调用方显式传入，不在这里猜。
   * 早先只读查询串，导致保存落到进程 cwd 而不是会话目录——面板显示一个目录、
   * 却写进另一个，是最难察觉的一类错误。
   * @param {object} req - HTTP 请求，用来兜底读查询串。
   * @param {string} [explicitId] - 调用方已知的会话 id。
   * @returns {string} 会话工作目录；缺失时退回进程 cwd。
   */
  const cwdOf = (req, explicitId) => {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const url = new URL(String(req.url || '/'), 'http://localhost')
    const sessionId = explicitId || url.searchParams.get('sessionId') || ''
    if (sessions !== undefined && typeof sessions.get === 'function' && sessionId !== '') {
      try {
        const session = sessions.get(sessionId)
        const cwd = session?.header?.cwd
        if (typeof cwd === 'string' && cwd !== '') return cwd
      } catch {
        // 会话不在线：退回进程 cwd，面板会显示实际用的目录。
      }
    }
    return process.cwd()
  }

  /** 统一的 JSON 回应。 */
  const send = (res, status, payload) => {
    try {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(payload))
    } catch {
      // 连接已经断了就算了。
    }
  }

  const listHandler = async (req, res) => {
    if (!isTrustedWrite(req)) return send(res, 403, { ok: false, errors: ['forbidden'] })
    try {
      const result = await handleGet({
        cwd: cwdOf(req),
        configDirectory: resolver.configDirectory,
        maxRules: resolver.maxRules,
        maxConfigFileBytes: resolver.maxConfigFileBytes,
      })
      send(res, 200, result)
    } catch (error) {
      send(res, 500, { ok: false, errors: [String(error?.message ?? error)] })
    }
  }

  const saveHandler = async (req, res) => {
    if (!isTrustedWrite(req)) return send(res, 403, { ok: false, errors: ['forbidden'] })
    try {
      const body = await readJsonBody(req)
      const result = await handleSave({
        cwd: cwdOf(req, typeof body.sessionId === 'string' ? body.sessionId : undefined),
        configDirectory: resolver.configDirectory,
        maxRules: resolver.maxRules,
        maxConfigFileBytes: resolver.maxConfigFileBytes,
        entries: body.entries,
      })
      send(res, result.ok ? 200 : 400, result)
    } catch (error) {
      const message = String(error?.message ?? error)
      send(res, message.startsWith('413') ? 413 : 400, { ok: false, errors: [message] })
    }
  }

  // 没有 effect/inject 的运行环境（结构化桩、headless 装配）不挂路由：面板是可选能力，
  // 挂不上不该让整个插件起不来。
  if (typeof ctx.effect !== 'function' || typeof ctx.inject !== 'function') return

  ctx.effect(() => {
    let fiber = null
    try {
      fiber = ctx.inject(['webServer'], child => {
        const disposers = []
        for (const route of [
          { path: LIST_ROUTE, handler: listHandler },
          { path: SAVE_ROUTE, handler: saveHandler },
        ]) {
          try {
            disposers.push(child.webServer.register({ kind: 'exact', path: route.path, handler: route.handler }))
          } catch (error) {
            ctx.logger?.warn?.(`word-trigger-wraps: route ${route.path} failed: ${String(error?.message ?? error)}`)
          }
        }
        return () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // 已经卸掉就算了。
            }
          }
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`word-trigger-wraps: route mount failed: ${String(error?.message ?? error)}`)
    }
    return () => {
      try {
        if (fiber && typeof fiber.dispose === 'function') void fiber.dispose()
      } catch {
        // 同上。
      }
    }
  }, 'word-trigger-wraps: routes')
}
