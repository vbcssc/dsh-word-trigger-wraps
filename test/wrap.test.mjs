/**
 * `lib/wrap.js` 的单元测试：命中判定、模板填充、消息改写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fillTemplate, findWrap, replaceMessageText, collectUserText, isTypedByUser, resolveWrap } from '../lib/wrap.js'

/** 一条用户消息。 */
function userMessage(text, extra = {}) {
  return {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
    ...extra,
  }
}

/** 一条规则。 */
function rule(overrides = {}) {
  return {
    id: 'analyse',
    match: ['分析'],
    template: '请按结构回答：\n<user>{{input}}</user>',
    matchOn: 'leading',
    priority: 0,
    file: 'a.yaml',
    ...overrides,
  }
}

test('填充占位符', () => {
  assert.equal(
    fillTemplate('<a>{{input}}</a>', '原话'),
    '<a>原话</a>',
  )
})

test('模板里多处占位符全部替换', () => {
  assert.equal(
    fillTemplate('{{input}}|{{input}}', 'x'),
    'x|x',
  )
})

test('matchOn=leading 只看开头', () => {
  assert.equal(findWrap([rule()], '分析一下这个报错'), rule().id)
  assert.equal(findWrap([rule()], '帮我分析一下这个报错'), undefined)
})

test('matchOn=anywhere 看任意位置', () => {
  assert.equal(findWrap([rule({ matchOn: 'anywhere' })], '帮我分析一下这个报错'), 'analyse')
})

test('大小写不敏感', () => {
  assert.equal(findWrap([rule({ match: ['Analyse'] })], 'analyse this'), 'analyse')
})

test('leading 匹配会跳过开头的空白与标点', () => {
  // 用户常在词前打空格或全角冒号，那不该让规则失效。
  assert.equal(findWrap([rule()], '  分析一下'), 'analyse')
})

test('无命中时返回 undefined', () => {
  assert.equal(findWrap([rule()], '完全无关'), undefined)
  assert.equal(findWrap([], '分析'), undefined)
})

test('按优先级顺序取第一条命中的规则', () => {
  const rules = [
    rule({ id: 'high', match: ['分析'], priority: 9 }),
    rule({ id: 'low', match: ['分析'], priority: 1 }),
  ]
  assert.equal(findWrap(rules, '分析一下'), 'high')
})

test('只识别用户亲手打的字', () => {
  assert.equal(isTypedByUser(userMessage('分析')), true)
  assert.equal(isTypedByUser({ ...userMessage('分析'), role: 'assistant' }), false)
  assert.equal(isTypedByUser({ ...userMessage('分析'), source: { kind: 'word-trigger-hints' } }), false)
  assert.equal(isTypedByUser({ ...userMessage('分析'), source: { kind: 'runtime-context' } }), false)
  assert.equal(isTypedByUser(null), false)
})

test('收集文本块并给出下标', () => {
  const message = {
    content: [
      { type: 'text', text: '第一段' },
      { type: 'image', attachment: 'x' },
      { type: 'text', text: '第二段' },
    ],
  }
  const collected = collectUserText(message)
  assert.deepEqual(collected.indexes, [0, 2])
  assert.equal(collected.text, '第一段\n\n第二段')
})

test('没有可替换文本时返回 null', () => {
  assert.equal(collectUserText({ content: [{ type: 'image', attachment: 'x' }] }), null)
  assert.equal(collectUserText({ content: [{ type: 'text', text: '   ' }] }), null)
  assert.equal(collectUserText(null), null)
})

test('替换保留 source（尤其 rpcId）与消息 id', () => {
  const message = userMessage('分析一下', { source: { kind: 'user', rpcId: 'r-1' } })
  const collected = collectUserText(message)
  const replaced = replaceMessageText(message, collected, '包裹后')
  assert.equal(replaced.source.rpcId, 'r-1')
  assert.equal(replaced.id, 'u1')
  assert.equal(replaced.content[0].text, '包裹后')
})

test('替换不就地改动原消息', () => {
  const message = userMessage('分析一下')
  const collected = collectUserText(message)
  replaceMessageText(message, collected, '包裹后')
  assert.equal(message.content[0].text, '分析一下')
})

test('多个文本块被合并进首个块，其余被移除', () => {
  const message = {
    id: 'u2',
    role: 'user',
    content: [
      { type: 'text', text: '第一段' },
      { type: 'text', text: '第二段' },
    ],
    source: { kind: 'user' },
  }
  const collected = collectUserText(message)
  const replaced = replaceMessageText(message, collected, '合并后')
  assert.equal(replaced.content.length, 1)
  assert.equal(replaced.content[0].text, '合并后')
})

test('非文本块在替换后保留原位', () => {
  const message = {
    id: 'u3',
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image', attachment: 'a1' },
    ],
    source: { kind: 'user' },
  }
  const collected = collectUserText(message)
  const replaced = replaceMessageText(message, collected, '包裹后的看图')
  assert.equal(replaced.content.length, 2)
  assert.equal(replaced.content[1].type, 'image')
})

test('resolveWrap 组合匹配与填充', () => {
  const result = resolveWrap([rule()], '分析这个报错')
  assert.equal(result.rule.id, 'analyse')
  assert.equal(result.text, '请按结构回答：\n<user>分析这个报错</user>')
})

test('resolveWrap 未命中返回 null', () => {
  assert.equal(resolveWrap([rule()], '帮我看看'), null)
})
