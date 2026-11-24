/**
 * 浏览器半边与宿主共用的纯函数：词表 ↔ 可编辑条目。
 *
 * 面板编辑的是"一条规则 = id + 词列表 + 模板 + 匹配面 + 优先级"。读写都经过这里，
 * 保证"面板上看到的"与"YAML 里存的"是同一套字段，不会因为各写一份而漂移。
 *
 * @module dsh-word-trigger-wraps/lib/editor
 */

/** 编辑条目允许的字段。 */
const EDITABLE_FIELDS = ['id', 'match', 'template', 'matchOn', 'priority', 'enabled']

/** 合法的 `matchOn` 取值。 */
const MATCH_ON_VALUES = ['leading', 'anywhere']

/** kebab-case 规则 id。 */
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** 模板占位符。 */
const INPUT_PLACEHOLDER = '{{input}}'

/**
 * 校验一条编辑条目。
 * @param {unknown} raw - 面板提交的条目。
 * @param {number} index - 下标，用于定位错误。
 * @returns {{ok: true, value: object} | {ok: false, errors: string[]}} 校验结果。
 */
export function validateEntry(raw, index) {
  const at = `第 ${index + 1} 条`
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: [`${at}：必须是一个对象`] }
  }
  const errors = []

  const unknown = Object.keys(raw).filter(key => !EDITABLE_FIELDS.includes(key))
  if (unknown.length > 0) errors.push(`${at}：未知字段 ${unknown.join(' / ')}`)

  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    errors.push(`${at}：id 必须是 kebab-case（如 analyse），得到 ${JSON.stringify(raw.id)}`)
  }

  const match = raw.match
  if (!Array.isArray(match) || match.length === 0) {
    errors.push(`${at}：词语至少要有一个`)
  } else {
    for (const term of match) {
      if (typeof term !== 'string' || term.trim() === '') {
        errors.push(`${at}：词语不能为空或纯空白`)
        break
      }
    }
  }

  const template = raw.template
  if (typeof template !== 'string' || template.trim() === '') {
    errors.push(`${at}：模板不能为空`)
  } else if (!template.includes(INPUT_PLACEHOLDER)) {
    // 没有占位符的模板会把用户原话整段吞掉。
    errors.push(`${at}：模板必须包含 ${INPUT_PLACEHOLDER}，否则用户原话会丢失`)
  }

  if (raw.matchOn !== undefined && !MATCH_ON_VALUES.includes(raw.matchOn)) {
    errors.push(`${at}：匹配面必须是 ${MATCH_ON_VALUES.join(' / ')} 之一`)
  }
  if (raw.priority !== undefined && !Number.isSafeInteger(raw.priority)) {
    errors.push(`${at}：优先级必须是整数`)
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    errors.push(`${at}：启用开关必须是 true 或 false`)
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      id: raw.id,
      match: [...raw.match],
      template: raw.template,
      matchOn: raw.matchOn ?? 'leading',
      priority: raw.priority ?? 0,
      enabled: raw.enabled ?? true,
    },
  }
}

/**
 * 校验整份词表提交。
 * @param {unknown} entries - 面板提交的条目数组。
 * @param {{maxRules: number}} options - 条数上限。
 * @returns {{ok: true, entries: object[]} | {ok: false, errors: string[]}} 校验结果。
 */
export function validateEntries(entries, options) {
  if (!Array.isArray(entries)) return { ok: false, errors: ['规则必须是一个数组'] }
  if (entries.length > options.maxRules) {
    return { ok: false, errors: [`规则条数 ${entries.length} 超过上限 ${options.maxRules}`] }
  }
  const errors = []
  const values = []
  const seen = new Set()
  for (const [index, raw] of entries.entries()) {
    const result = validateEntry(raw, index)
    if (!result.ok) {
      errors.push(...result.errors)
      continue
    }
    if (seen.has(result.value.id)) errors.push(`第 ${index + 1} 条：id \`${result.value.id}\` 重复`)
    seen.add(result.value.id)
    values.push(result.value)
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, entries: values }
}

/**
 * 把条目渲染成 YAML 片段。
 *
 * 模板用字面量块（`|`）承载多行文本；含特殊字符时回退到双引号转义，保证读回等价。
 * @param {object[]} entries - 已校验的条目。
 * @returns {string} YAML 全文。
 */
export function renderYaml(entries) {
  const lines = [
    '# 由 dsh-word-trigger-wraps 的编辑标签页生成。',
    '# 手改同样有效：下一次保存会以标签页里的内容为准，覆盖整个文件。',
    'version: 1',
  ]
  if (entries.length === 0) {
    lines.push('rules: []')
    return `${lines.join('\n')}\n`
  }
  lines.push('rules:')
  for (const entry of entries) {
    lines.push(`  - id: ${quoteScalar(entry.id)}`)
    lines.push('    match:')
    for (const term of entry.match) lines.push(`      - ${quoteScalar(term)}`)
    // `|-` 剥离末尾换行：`|` 会在读回时多带一个换行，往返就不再等价。
    lines.push('    template: |-')
    for (const line of entry.template.replace(/\n+$/, '').split('\n')) lines.push(`      ${line}`)
    if (entry.matchOn !== 'leading') lines.push(`    matchOn: ${entry.matchOn}`)
    if (entry.priority !== 0) lines.push(`    priority: ${entry.priority}`)
    // 默认启用，所以只写 false：文件里不出现一堆 enabled: true。
    if (entry.enabled === false) lines.push('    enabled: false')
  }
  return `${lines.join('\n')}\n`
}

/**
 * 按需给标量加引号。
 * @param {string} value - 原值。
 * @returns {string} 可安全写进 YAML 的标量。
 */
function quoteScalar(value) {
  // 只在这些情况下才需要引号；其余保持裸值，让文件更好读。
  if (value === '' || /^[\s]|[\s]$/.test(value) || /[:#[\]{}&*!|>'"%@`,]/.test(value) || /^(true|false|null|~|-?\d)/i.test(value)) {
    return JSON.stringify(value)
  }
  return value
}

/**
 * 把已加载的规则还原成编辑条目。
 * @param {object[]} rules - `loadRules` 的产物。
 * @returns {object[]} 面板可直接编辑的条目。
 */
export function toEntries(rules) {
  return rules.map(rule => ({
    id: rule.id,
    match: [...rule.match],
    template: rule.template,
    matchOn: rule.matchOn,
    priority: rule.priority ?? 0,
    enabled: rule.enabled !== false,
  }))
}
