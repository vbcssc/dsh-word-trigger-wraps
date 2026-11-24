/**
 * `lib/editor.js` 的单元测试：条目校验、YAML 渲染、往返一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { validateEntry, validateEntries, renderYaml, toEntries } from '../lib/editor.js'
import { parseWrapFile } from '../lib/config.js'

/** 一条合法条目。 */
function entry(overrides = {}) {
  return {
    id: 'analyse',
    match: ['分析'],
    template: '请按结构回答：\n<user>{{input}}</user>',
    matchOn: 'leading',
    priority: 0,
    // 默认启用：往返必须还原成 true，而不是丢掉这个字段。
    enabled: true,
    ...overrides,
  }
}

test('接受合法条目并补默认值', () => {
  const result = validateEntry({ id: 'analyse', match: ['分析'], template: '{{input}}' }, 0)
  assert.equal(result.ok, true)
  assert.equal(result.value.matchOn, 'leading')
  assert.equal(result.value.priority, 0)
})

test('拒绝缺 {{input}} 的模板', () => {
  const result = validateEntry(entry({ template: '没有占位符' }), 0)
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /\{\{input\}\}/)
})

test('拒绝空词语与空模板', () => {
  assert.equal(validateEntry(entry({ match: [''] }), 0).ok, false)
  assert.equal(validateEntry(entry({ match: ['   '] }), 0).ok, false)
  assert.equal(validateEntry(entry({ match: [] }), 0).ok, false)
  assert.equal(validateEntry(entry({ template: '' }), 0).ok, false)
})

test('拒绝非 kebab-case id 与非法 matchOn', () => {
  assert.equal(validateEntry(entry({ id: 'Bad_Id' }), 0).ok, false)
  assert.equal(validateEntry(entry({ matchOn: 'middle' }), 0).ok, false)
})

test('拒绝未知字段', () => {
  const result = validateEntry({ ...entry(), tempalte: 'x' }, 0)
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /tempalte/)
})

test('整份词表拒绝重复 id 与超限', () => {
  const dup = validateEntries([entry(), entry()], { maxRules: 10 })
  assert.equal(dup.ok, false)
  assert.match(dup.errors.join(' '), /重复/)

  const many = validateEntries([entry({ id: 'a' }), entry({ id: 'b' })], { maxRules: 1 })
  assert.equal(many.ok, false)
})

test('空词表是合法的', () => {
  const result = validateEntries([], { maxRules: 10 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.entries, [])
})

test('渲染出的 YAML 能被解析器读回，且字段等价', () => {
  const entries = [
    entry(),
    entry({
      id: 'refactor',
      match: ['重构', 'refactor'],
      template: '先说明影响面：\n<user>{{input}}</user>',
      matchOn: 'anywhere',
      priority: 5,
    }),
  ]
  const yaml = renderYaml(entries)
  const parsed = parseWrapFile(yaml, { file: 'panel.yaml', maxRules: 10 })
  assert.equal(parsed.ok, true, JSON.stringify(parsed.issues ?? []))
  assert.deepEqual(toEntries(parsed.rules), entries)
})

test('含特殊字符的值往返后仍等价', () => {
  const entries = [
    entry({ id: 'colon', match: ['a: b', '带#号', 'true', '007'], template: '注意: 这里 # 有井号\n<user>{{input}}</user>' }),
  ]
  const yaml = renderYaml(entries)
  const parsed = parseWrapFile(yaml, { file: 'panel.yaml', maxRules: 10 })
  assert.equal(parsed.ok, true, JSON.stringify(parsed.issues ?? []))
  assert.deepEqual(toEntries(parsed.rules), entries)
})

test('空词表渲染成可解析的形式', () => {
  const yaml = renderYaml([])
  const parsed = parseWrapFile(yaml, { file: 'panel.yaml', maxRules: 10 })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.rules, [])
})

test('模板末尾多余的换行被裁掉，不影响语义', () => {
  const yaml = renderYaml([entry({ template: '<user>{{input}}</user>\n\n\n' })])
  const parsed = parseWrapFile(yaml, { file: 'p.yaml', maxRules: 10 })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.rules[0].template, '<user>{{input}}</user>')
})
