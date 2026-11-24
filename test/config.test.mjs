/**
 * `lib/config.js` 的单元测试：包裹模板词表的解析、校验与合并。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseWrapFile, mergeWrapSets, validateConfig, defaultsOf } from '../lib/config.js'

/** 最小合法词表。 */
function valid(extra = '') {
  return `version: 1
${extra}rules:
  - id: analyse
    match: ["分析"]
    template: |
      请按结构回答：
      <user>
      {{input}}
      </user>
`
}

test('解析最小合法词表', () => {
  const result = parseWrapFile(valid(), { file: 'a.yaml', maxRules: 10 })
  assert.equal(result.ok, true)
  assert.equal(result.rules.length, 1)
  assert.equal(result.rules[0].id, 'analyse')
  assert.deepEqual(result.rules[0].match, ['分析'])
  assert.match(result.rules[0].template, /\{\{input\}\}/)
})

test('defaults 被单条规则继承', () => {
  const text = `version: 1
defaults:
  matchOn: leading
  priority: 3
rules:
  - id: a
    match: ["甲"]
    template: "A{{input}}A"
  - id: b
    match: ["乙"]
    template: "B{{input}}B"
    matchOn: anywhere
`
  const result = parseWrapFile(text, { file: 'a.yaml', maxRules: 10 })
  assert.equal(result.ok, true)
  const [a, b] = result.rules
  assert.equal(a.matchOn, 'leading')
  assert.equal(a.priority, 3)
  assert.equal(b.matchOn, 'anywhere')
})

test('拒绝缺失或不支持的 version', () => {
  for (const text of ['rules: []', 'version: 2\nrules: []', 'version: "1"\nrules: []']) {
    const result = parseWrapFile(text, { file: 'a.yaml', maxRules: 10 })
    assert.equal(result.ok, false, `应拒绝: ${text}`)
    assert.ok(result.issues.some(issue => issue.path[0] === 'version'))
  }
})

test('拒绝模板缺少 {{input}} 占位符', () => {
  const text = `version: 1
rules:
  - id: a
    match: ["甲"]
    template: "只有模板没有占位符"
`
  const result = parseWrapFile(text, { file: 'a.yaml', maxRules: 10 })
  assert.equal(result.ok, false)
  const joined = result.issues.map(issue => issue.message).join(' ')
  assert.match(joined, /\{\{input\}\}/)
})

test('拒绝空 match 项——否则等于匹配一切', () => {
  const text = `version: 1
rules:
  - id: a
    match: [""]
    template: "{{input}}"
`
  const result = parseWrapFile(text, { file: 'a.yaml', maxRules: 10 })
  assert.equal(result.ok, false)
  assert.match(result.issues.map(issue => issue.message).join(' '), /空|空白/)
})

test('拒绝缺失 id、非 kebab-case id', () => {
  for (const id of ['', 'Bad_Id', '-lead', 'has space']) {
    const text = `version: 1
rules:
  - id: ${JSON.stringify(id)}
    match: ["甲"]
    template: "{{input}}"
`
    assert.equal(parseWrapFile(text, { file: 'a.yaml', maxRules: 10 }).ok, false, `应拒绝 id=${JSON.stringify(id)}`)
  }
})

test('拒绝非法 matchOn 与未知键', () => {
  const badMatchOn = `version: 1
rules:
  - id: a
    match: ["甲"]
    template: "{{input}}"
    matchOn: middle
`
  assert.equal(parseWrapFile(badMatchOn, { file: 'a.yaml', maxRules: 10 }).ok, false)

  const unknown = `version: 1
rules:
  - id: a
    match: ["甲"]
    template: "{{input}}"
    tempalte: "{{input}}"
`
  const result = parseWrapFile(unknown, { file: 'a.yaml', maxRules: 10 })
  assert.equal(result.ok, false)
  assert.ok(result.issues.some(issue => issue.message.includes('tempalte')))
})

test('拒绝超出 maxRules 与非法 YAML', () => {
  const rules = Array.from({ length: 3 }, (_, i) => `  - id: r${i}\n    match: ["甲"]\n    template: "{{input}}"\n`)
  assert.equal(parseWrapFile(`version: 1\nrules:\n${rules.join('')}`, { file: 'a.yaml', maxRules: 2 }).ok, false)
  assert.equal(parseWrapFile('version: 1\n  bad: [\n', { file: 'a.yaml', maxRules: 10 }).ok, false)
})

test('跨文件重复 id 被拒绝，并带上来源文件', () => {
  const one = parseWrapFile(valid(), { file: 'a.yaml', maxRules: 10 })
  const two = parseWrapFile(valid(), { file: 'b.yaml', maxRules: 10 })
  const merged = mergeWrapSets([one, two], { maxRules: 10 })
  assert.equal(merged.ok, false)
  assert.ok(merged.issues.some(issue => issue.message.includes('analyse')))
})

test('合并按优先级稳定排序', () => {
  const one = parseWrapFile(`version: 1
rules:
  - id: low
    match: ["甲"]
    template: "L{{input}}"
    priority: 1
`, { file: 'a.yaml', maxRules: 10 })
  const two = parseWrapFile(`version: 1
rules:
  - id: high
    match: ["乙"]
    template: "H{{input}}"
    priority: 9
`, { file: 'b.yaml', maxRules: 10 })
  const merged = mergeWrapSets([one, two], { maxRules: 10 })
  assert.equal(merged.ok, true)
  assert.deepEqual(merged.rules.map(rule => rule.id), ['high', 'low'])
})

test('validateConfig 填默认值并拒绝非法值', () => {
  const filled = validateConfig({})
  assert.equal(filled.ok, true)
  assert.equal(filled.value.configDirectory, '.dsh/word-trigger-wraps')
  assert.equal(filled.value.enabled, true)
  assert.equal(filled.value.quoteUntrusted, true)

  for (const raw of [{ maxRules: 0 }, { enabled: 'yes' }, { defaultMatchOn: 'middle' }, { maxWrappedChars: -1 }]) {
    assert.equal(validateConfig(raw).ok, false, `应拒绝 ${JSON.stringify(raw)}`)
  }
})

test('defaultsOf 产出解析器需要的默认值', () => {
  const defaults = defaultsOf({})
  assert.equal(defaults.configDirectory, '.dsh/word-trigger-wraps')
  assert.equal(defaults.defaultMatchOn, 'leading')
  assert.equal(defaults.quoteUntrusted, true)
})

test('规则级 enabled：默认启用，false 生效，非法值报错', () => {
  const base = 'version: 1\nrules:\n  - id: a\n    match:\n      - 分析\n    template: "{{input}}"\n'
  // 缺省即启用：升级前写下的词表不会因此失效。
  const omitted = parseWrapFile(base, { file: 'a.yaml', maxRules: 10 })
  assert.equal(omitted.ok, true, JSON.stringify(omitted.issues ?? []))
  assert.equal(omitted.rules[0].enabled, true)

  const off = parseWrapFile(`${base}    enabled: false\n`, { file: 'a.yaml', maxRules: 10 })
  assert.equal(off.ok, true, JSON.stringify(off.issues ?? []))
  assert.equal(off.rules[0].enabled, false)

  // 和插件级的总开关不是一回事：那条在顶层 defaults/config 里。
  const bad = parseWrapFile(`${base}    enabled: yes\n`, { file: 'a.yaml', maxRules: 10 })
  assert.equal(bad.ok, false)
  assert.match(JSON.stringify(bad.issues), /enabled/)
})
