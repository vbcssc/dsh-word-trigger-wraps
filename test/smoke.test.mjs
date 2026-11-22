/**
 * 插件导出的冒烟测试：cordis 契约与 Config 校验。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import * as plugin from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))

test('导出 cordis 需要的四个名字，且没有 default', () => {
  assert.equal(plugin.name, 'word-trigger-wraps')
  assert.ok(Array.isArray(plugin.inject))
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(typeof plugin.Config, 'object')
  assert.equal('default' in plugin, false, '插件不得有 default export')
})

test('Config 满足 cordis 的 ~standard.validate 契约', () => {
  const schema = plugin.Config['~standard']
  assert.equal(typeof schema.validate, 'function')
  const filled = schema.validate({})
  assert.equal('value' in filled, true)
  assert.equal(filled.value.configDirectory, '.dsh/word-trigger-wraps')
  assert.equal(filled.value.enabled, true)

  const rejected = schema.validate({ maxRules: 'many' })
  assert.equal('issues' in rejected, true)
  assert.ok(rejected.issues.some(entry => entry.path[0] === 'maxRules'))
})

test('package.json 声明了 dsh.bundle.patch 与 yaml 依赖', async () => {
  const manifest = JSON.parse(await readFile(join(here, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(typeof manifest.dependencies.yaml, 'string')
  assert.equal(manifest.type, 'module')
})
