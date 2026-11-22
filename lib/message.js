/**
 * 消息构造与边界——与 harness 的 `dsh-llm` 同契约的最小本地实现。
 *
 * 外部插件在 link 安装时按自己的 `node_modules` 解析依赖，拿不到
 * `@deepseek-ai/dsh-llm`，所以这里复刻两份东西：
 * - `createUserMessage`：生成带稳定 id 的 user 消息并冻结
 *   （契约见 `packages/llm/llm/src/message.ts:246-253`）。消息在落盘时会被再次
 *   校验，所以字段必须与 harness 一致。
 * - `boundContextSummary`：把 `form:'notice'` 的 summary 收进 120 字符
 *   （同文件 `:114-130`，含省略号策略）。
 *
 * @module dsh-word-trigger-wraps/lib/message
 */

/** `form: 'notice'` 的 summary 长度上限，与 harness 保持一致。 */
export const CONTEXT_SUMMARY_MAX_CHARS = 120

/**
 * 把一行说明收进上限，超长时以省略号截断。
 * @param {string} summary - 任意长度的说明。
 * @returns {string} 不超过 {@link CONTEXT_SUMMARY_MAX_CHARS} 的说明。
 */
export function boundContextSummary(summary) {
  if (summary.length <= CONTEXT_SUMMARY_MAX_CHARS) return summary
  return `${summary.slice(0, CONTEXT_SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * 深冻结一个值，使消息不可被下游就地改写。
 * @param {any} value - 待冻结的值。
 * @returns {any} 同一引用。
 */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return Object.freeze(value)
}

/**
 * 造一条 user 消息并冻结。
 * @param {{content: object[], source: object}} input - 内容块与来源。
 * @returns {object} 带稳定 id 的只读 user 消息。
 */
export function createUserMessage(input) {
  return deepFreeze({
    id: globalThis.crypto.randomUUID(),
    role: 'user',
    content: structuredClone(input.content),
    source: { ...input.source },
  })
}
