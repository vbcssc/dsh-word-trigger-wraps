/**
 * 包裹：判断用户这条消息命中哪条规则，把原文填进模板，并改写消息。
 *
 * 三条纪律（前两条来自 `dsh-prompt-hardener` 已经踩过的坑）：
 * - 只改写 `source.kind === 'user'` 的消息。子代理提示词、插件注入的上下文、运行时挂上来的
 *   context 消息一律不碰。
 * - 替换时保留整个 `source`（尤其 `source.rpcId`）：服务端靠它给重复提交去重。
 * - 不就地修改消息：原消息是冻结的，替换返回新对象。
 *
 * @module dsh-word-trigger-wraps/lib/wrap
 */

import { INPUT_PLACEHOLDER } from './config.js'

/** 用户在词前常打的装饰性字符；`leading` 匹配置前会先跳过它们。 */
const LEADING_NOISE = /^[\s\u3000:：,，.。!！?？\-—*#>`"'「」『』【】()[\]{}]+/u

/**
 * 把模板里的占位符换成原文。
 * @param {string} template - 含 `{{input}}` 的模板。
 * @param {string} text - 用户原文。
 * @returns {string} 填充后的文本。
 */
export function fillTemplate(template, text) {
  return template.split(INPUT_PLACEHOLDER).join(text)
}

/**
 * 判断一条消息是否属于"用户亲手打的字"。
 * @param {object|null} message - 消息。
 * @returns {boolean} 是则返回 true。
 */
export function isTypedByUser(message) {
  if (message === null || typeof message !== 'object') return false
  if (message.role !== 'user') return false
  return message.source?.kind === 'user'
}

/**
 * 取消息里所有文本块，合并成一段并记下各自下标。
 * @param {object|null} message - 消息。
 * @returns {{text: string, indexes: number[]}|null} 文本与下标；没有可用文本时为 null。
 */
export function collectUserText(message) {
  if (message === null || typeof message !== 'object') return null
  if (!Array.isArray(message.content)) return null
  const indexes = []
  const parts = []
  for (const [index, block] of message.content.entries()) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      indexes.push(index)
      parts.push(block.text)
    }
  }
  if (indexes.length === 0) return null
  const text = parts.join('\n\n')
  if (text.trim() === '') return null
  return { text, indexes }
}

/**
 * 判断原文是否命中某个词。
 * @param {string} text - 用户原文。
 * @param {string[]} terms - 待匹配词语。
 * @param {'leading'|'anywhere'} matchOn - 匹配面。
 * @returns {string|undefined} 命中的那个词。
 */
export function matchTerm(text, terms, matchOn) {
  if (matchOn === 'leading') {
    const trimmed = text.replace(LEADING_NOISE, '').toLowerCase()
    for (const term of terms) {
      if (trimmed.startsWith(term.toLowerCase())) return term
    }
    return undefined
  }
  const haystack = text.toLowerCase()
  for (const term of terms) {
    if (haystack.includes(term.toLowerCase())) return term
  }
  return undefined
}

/**
 * 找出第一条命中的规则。
 * @param {object[]} rules - 按优先级排好序的规则。
 * @param {string} text - 用户原文。
 * @returns {string|undefined} 命中的规则 id。
 */
export function findWrap(rules, text) {
  for (const rule of rules) {
    if (matchTerm(text, rule.match, rule.matchOn) !== undefined) return rule.id
  }
  return undefined
}

/**
 * 命中则给出包裹后的文本。
 * @param {object[]} rules - 按优先级排好序的规则。
 * @param {string} text - 用户原文。
 * @returns {{rule: object, term: string, text: string}|null} 包裹结果；未命中为 null。
 */
export function resolveWrap(rules, text) {
  for (const rule of rules) {
    const term = matchTerm(text, rule.match, rule.matchOn)
    if (term !== undefined) return { rule, term, text: fillTemplate(rule.template, text) }
  }
  return null
}

/**
 * 用新文本替换消息里的文本块，返回新对象。
 *
 * 多余文本块会被合并进第一个，其余移除；非文本块（图片等）保留原位。
 * @param {object} message - 原消息（冻结，不就地修改）。
 * @param {{indexes: number[]}} collected - `collectUserText` 的结果。
 * @param {string} text - 新的正文。
 * @returns {object} 新消息，`source` 与 `id` 原样保留。
 */
export function replaceMessageText(message, collected, text) {
  const first = collected.indexes[0]
  const drop = new Set(collected.indexes.slice(1))
  const content = []
  for (const [index, block] of message.content.entries()) {
    if (drop.has(index)) continue
    content.push(index === first ? { ...block, text } : block)
  }
  return { ...message, content }
}
