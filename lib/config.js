/**
 * 包裹模板词表的解析、校验与合并——纯函数，不做 I/O。
 *
 * 词表形如：
 * ```yaml
 * version: 1
 * defaults:
 *   matchOn: leading
 * rules:
 *   - id: analyse
 *     match: ["分析", "排查"]
 *     template: |
 *       请按以下结构回应：
 *       1. 现象与复现条件
 *       2. 根因
 *       3. 修复方案
 *       <user>{{input}}</user>
 * ```
 *
 * 模板**必须**含 `{{input}}`：没有它的模板会把用户原话整段吞掉，模型再也看不到用户到底问了什么。
 *
 * @module dsh-word-trigger-wraps/lib/config
 */

import { parse as parseYaml } from 'yaml'

/** 支持的词表版本。 */
const SUPPORTED_VERSION = 1

/** 合法的 `matchOn` 取值。 */
const MATCH_ON_VALUES = ['leading', 'anywhere']

/** 顶层允许的键。 */
const TOP_LEVEL_KEYS = ['version', 'defaults', 'rules']

/** 单条规则允许的键。 */
const RULE_KEYS = ['id', 'match', 'template', 'matchOn', 'priority', 'enabled']

/** `defaults` 允许的键。 */
const DEFAULTS_KEYS = ['matchOn', 'priority']

/** 模板占位符。 */
export const INPUT_PLACEHOLDER = '{{input}}'

/** kebab-case 规则 id。 */
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** 部署默认值。 */
export const BUILTIN_DEFAULTS = {
  configDirectory: '.dsh/word-trigger-wraps',
  defaultMatchOn: 'leading',
  maxConfigFileBytes: 256 * 1024,
  maxRules: 200,
  maxWrappedChars: 40000,
  quoteUntrusted: true,
  enabled: true,
}

/**
 * 造一条 issue。
 * @param {string[]} path - 出错位置。
 * @param {string} message - 可直接呈现给人的说明。
 * @param {string} [file] - 来源文件名。
 * @returns {object} 该 issue。
 */
function issue(path, message, file) {
  return file === undefined ? { path, message } : { path, message, file }
}

/**
 * 判断一个值是否为普通对象。
 * @param {unknown} value - 待判断的值。
 * @returns {boolean} 是普通对象时为 true。
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验 `defaults` 段。
 * @param {unknown} raw - 原始值。
 * @param {object[]} issues - 收集问题的数组。
 * @returns {{matchOn?: string, priority?: number}} 规范化后的默认值。
 */
function parseDefaults(raw, issues) {
  if (raw === undefined) return {}
  if (!isPlainObject(raw)) {
    issues.push(issue(['defaults'], '`defaults` 必须是一个映射'))
    return {}
  }
  const result = {}
  for (const key of Object.keys(raw)) {
    if (!DEFAULTS_KEYS.includes(key)) {
      issues.push(issue(['defaults', key], `未知的 defaults 键 \`${key}\`；允许的是 ${DEFAULTS_KEYS.join(' / ')}`))
    }
  }
  if (raw.matchOn !== undefined) {
    if (MATCH_ON_VALUES.includes(raw.matchOn)) result.matchOn = raw.matchOn
    else issues.push(issue(['defaults', 'matchOn'], `\`matchOn\` 必须是 ${MATCH_ON_VALUES.join(' / ')} 之一，得到 ${JSON.stringify(raw.matchOn)}`))
  }
  if (raw.priority !== undefined) {
    if (Number.isSafeInteger(raw.priority)) result.priority = raw.priority
    else issues.push(issue(['defaults', 'priority'], '`priority` 必须是整数'))
  }
  return result
}

/**
 * 校验一条规则。
 * @param {unknown} raw - 原始值。
 * @param {number} index - 在 `rules` 中的下标。
 * @param {object[]} issues - 收集问题的数组。
 * @returns {object|null} 规范化后的规则（未填默认值），或 null 表示该条不可用。
 */
function parseRule(raw, index, issues) {
  const at = ['rules', String(index)]
  if (!isPlainObject(raw)) {
    issues.push(issue(at, '规则必须是一个映射'))
    return null
  }
  for (const key of Object.keys(raw)) {
    if (!RULE_KEYS.includes(key)) {
      issues.push(issue([...at, key], `未知的规则键 \`${key}\`；允许的是 ${RULE_KEYS.join(' / ')}`))
    }
  }

  let usable = true

  const id = raw.id
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    issues.push(issue([...at, 'id'], `\`id\` 必须是 kebab-case 字符串（如 no-skip-tests），得到 ${JSON.stringify(id)}`))
    usable = false
  }

  const match = raw.match
  if (!Array.isArray(match) || match.length === 0) {
    issues.push(issue([...at, 'match'], '`match` 必须是非空数组'))
    usable = false
  } else {
    for (const [termIndex, term] of match.entries()) {
      if (typeof term !== 'string' || term.trim() === '') {
        // 空串会匹配一切，绝不能静默接受。
        issues.push(issue([...at, 'match', String(termIndex)], '待匹配词语必须是非空字符串——空或纯空白会匹配一切'))
        usable = false
      }
    }
  }

  const template = raw.template
  if (typeof template !== 'string' || template.trim() === '') {
    issues.push(issue([...at, 'template'], '`template` 必须是非空字符串'))
    usable = false
  } else if (!template.includes(INPUT_PLACEHOLDER)) {
    // 没有占位符的模板会把用户原话整段吞掉。
    issues.push(issue([...at, 'template'], `\`template\` 必须包含 ${INPUT_PLACEHOLDER}，否则用户原话会被丢弃`))
    usable = false
  }

  const normalized = {}
  if (raw.matchOn !== undefined) {
    if (MATCH_ON_VALUES.includes(raw.matchOn)) normalized.matchOn = raw.matchOn
    else {
      issues.push(issue([...at, 'matchOn'], `\`matchOn\` 必须是 ${MATCH_ON_VALUES.join(' / ')} 之一，得到 ${JSON.stringify(raw.matchOn)}`))
      usable = false
    }
  }
  if (raw.priority !== undefined) {
    if (Number.isSafeInteger(raw.priority)) normalized.priority = raw.priority
    else {
      issues.push(issue([...at, 'priority'], '`priority` 必须是整数'))
      usable = false
    }
  }
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === 'boolean') normalized.enabled = raw.enabled
    else {
      issues.push(issue([...at, 'enabled'], '`enabled` 必须是 true 或 false'))
      usable = false
    }
  }

  if (!usable) return null
  return { id, match: [...match], template, ...normalized }
}

/**
 * 解析一个词表文件。
 * @param {string} text - 文件全文。
 * @param {{file: string, maxRules: number, defaultMatchOn?: string}} options - 来源文件名与上限。
 * @returns {{ok: true, rules: object[]} | {ok: false, issues: object[]}} 解析结果。
 */
export function parseWrapFile(text, options) {
  const { file, maxRules } = options
  const issues = []

  let document
  try {
    document = parseYaml(text)
  } catch (error) {
    return { ok: false, issues: [issue([], `YAML 解析失败：${String(error?.message ?? error)}`, file)] }
  }

  if (!isPlainObject(document)) {
    return { ok: false, issues: [issue([], '词表顶层必须是一个映射', file)] }
  }
  for (const key of Object.keys(document)) {
    if (!TOP_LEVEL_KEYS.includes(key)) {
      issues.push(issue([key], `未知的顶层键 \`${key}\`；允许的是 ${TOP_LEVEL_KEYS.join(' / ')}`))
    }
  }
  if (document.version !== SUPPORTED_VERSION) {
    issues.push(issue(['version'], `\`version\` 必须是 ${SUPPORTED_VERSION}，得到 ${JSON.stringify(document.version)}`))
  }

  const defaults = parseDefaults(document.defaults, issues)

  if (!Array.isArray(document.rules)) {
    issues.push(issue(['rules'], '`rules` 必须是一个数组'))
    return { ok: false, issues: issues.map(entry => issue(entry.path, entry.message, file)) }
  }
  if (document.rules.length > maxRules) {
    issues.push(issue(['rules'], `规则条数 ${document.rules.length} 超过上限 ${maxRules}`))
    return { ok: false, issues: issues.map(entry => issue(entry.path, entry.message, file)) }
  }

  const rules = []
  for (const [index, raw] of document.rules.entries()) {
    const parsed = parseRule(raw, index, issues)
    if (parsed === null) continue
    rules.push({
      ...parsed,
      matchOn: parsed.matchOn ?? defaults.matchOn ?? options.defaultMatchOn ?? 'leading',
      priority: parsed.priority ?? defaults.priority ?? 0,
      // 默认启用：词表里已有的规则不会因为升级而静默失效。
      enabled: parsed.enabled ?? true,
      file,
    })
  }

  if (issues.length > 0) return { ok: false, issues: issues.map(entry => issue(entry.path, entry.message, file)) }
  return { ok: true, rules }
}

/**
 * 合并多个文件的解析结果，拒绝跨文件重复 id，并按优先级降序稳定排序。
 * @param {object[]} results - 每个文件的解析结果。
 * @param {{maxRules: number}} options - 合并后的条数上限。
 * @returns {{ok: true, rules: object[]} | {ok: false, issues: object[]}} 合并结果。
 */
export function mergeWrapSets(results, options) {
  const issues = []
  const rules = []
  const seen = new Map()
  for (const result of results) {
    if (!result.ok) {
      issues.push(...(result.issues ?? []))
      continue
    }
    for (const rule of result.rules ?? []) {
      const previous = seen.get(rule.id)
      if (previous !== undefined) {
        issues.push(issue(['rules'], `规则 id \`${rule.id}\` 在 ${previous} 与 ${rule.file} 中重复`))
        continue
      }
      seen.set(rule.id, rule.file)
      rules.push(rule)
    }
  }
  if (rules.length > options.maxRules) {
    issues.push(issue(['rules'], `合并后规则条数 ${rules.length} 超过上限 ${options.maxRules}`))
  }
  if (issues.length > 0) return { ok: false, issues }
  // 优先级高的在前；同优先级保持文件内顺序，让"先写的先赢"可预期。
  const ordered = rules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => (b.rule.priority - a.rule.priority) || (a.index - b.index))
    .map(entry => entry.rule)
  return { ok: true, rules: ordered }
}

/**
 * 校验部署配置并填入默认值。
 * @param {unknown} raw - cordis.yml 里的 `config` 对象。
 * @returns {{ok: true, value: object} | {ok: false, issues: object[]}} 校验结果。
 */
export function validateConfig(raw) {
  const issues = []
  if (raw === undefined || raw === null) return { ok: true, value: { ...BUILTIN_DEFAULTS } }
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [issue([], '插件 config 必须是一个映射')] }
  }
  for (const key of Object.keys(raw)) {
    if (!(key in BUILTIN_DEFAULTS)) {
      issues.push(issue([key], `未知的配置键 \`${key}\`；允许的是 ${Object.keys(BUILTIN_DEFAULTS).join(' / ')}`))
    }
  }
  const value = { ...BUILTIN_DEFAULTS, ...raw }
  if (typeof value.configDirectory !== 'string' || value.configDirectory.trim() === '') {
    issues.push(issue(['configDirectory'], '`configDirectory` 必须是非空字符串'))
  }
  for (const key of ['maxConfigFileBytes', 'maxRules', 'maxWrappedChars']) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) {
      issues.push(issue([key], `\`${key}\` 必须是非负整数，得到 ${JSON.stringify(value[key])}`))
    }
  }
  if (value.maxRules < 1) issues.push(issue(['maxRules'], '`maxRules` 至少为 1'))
  if (value.maxConfigFileBytes < 1) issues.push(issue(['maxConfigFileBytes'], '`maxConfigFileBytes` 至少为 1'))
  if (value.maxWrappedChars < 1) issues.push(issue(['maxWrappedChars'], '`maxWrappedChars` 至少为 1'))
  if (!MATCH_ON_VALUES.includes(value.defaultMatchOn)) {
    issues.push(issue(['defaultMatchOn'], `\`defaultMatchOn\` 必须是 ${MATCH_ON_VALUES.join(' / ')} 之一`))
  }
  if (typeof value.enabled !== 'boolean') issues.push(issue(['enabled'], '`enabled` 必须是布尔值'))
  if (typeof value.quoteUntrusted !== 'boolean') issues.push(issue(['quoteUntrusted'], '`quoteUntrusted` 必须是布尔值'))
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value }
}

/**
 * 取解析器需要的默认值。
 * @param {object} config - 已校验的配置。
 * @returns {object} 传给 `parseWrapFile` / `mergeWrapSets` 的默认值。
 */
export function defaultsOf(config) {
  return {
    configDirectory: config.configDirectory ?? BUILTIN_DEFAULTS.configDirectory,
    maxConfigFileBytes: config.maxConfigFileBytes ?? BUILTIN_DEFAULTS.maxConfigFileBytes,
    maxRules: config.maxRules ?? BUILTIN_DEFAULTS.maxRules,
    maxWrappedChars: config.maxWrappedChars ?? BUILTIN_DEFAULTS.maxWrappedChars,
    defaultMatchOn: config.defaultMatchOn ?? BUILTIN_DEFAULTS.defaultMatchOn,
    quoteUntrusted: config.quoteUntrusted ?? BUILTIN_DEFAULTS.quoteUntrusted,
    enabled: config.enabled ?? BUILTIN_DEFAULTS.enabled,
  }
}
