/**
 * dsh-word-trigger-wraps — 词语触发包裹插件。
 *
 * 用户消息命中工作区词表（`.dsh/word-trigger-wraps/*.yaml`）时，用该规则对应的模板把
 * 这条消息包裹后再交给模型。典型用法：用户说"分析 X"，模型收到的是"请按结构回答：
 * 1. 现象 2. 根因 3. 方案 …… <user>分析 X</user>"。
 *
 * 与 `dsh-word-trigger-hints` 的区别：那个插件是**追加**一条提醒，用户消息原样保留；
 * 本插件**改写**用户消息本身，界面上看到的仍是用户原话。
 *
 * 三条实现纪律：
 * - 只改写 `source.kind === 'user'` 的消息，保留 `source`（含 `rpcId`）。
 * - 词表写坏时不改任何消息，只出一条可见诊断。
 * - 部署取值全部走校验过的 `Config`，非法值在加载时失败。
 *
 * @module dsh-word-trigger-wraps
 */

import { defaultsOf, validateConfig } from './lib/config.js'
import { registerWraps } from './lib/inject.js'

/** Cordis 插件名。 */
export const name = 'word-trigger-wraps'

/** 不硬依赖任何服务：`fs` 可选，缺失时退回 node:fs。 */
export const inject = []

/**
 * 部署可调参数；非法值在插件加载时失败。
 * @typedef {object} Config
 * @property {string} [configDirectory] - 相对 projectRoot 的词表目录。
 * @property {'leading'|'anywhere'} [defaultMatchOn] - 词表未声明匹配面时的默认值。
 * @property {number} [maxConfigFileBytes] - 单个词表文件大小上限（字节）。
 * @property {number} [maxRules] - 合并后允许的最大规则条数。
 * @property {number} [maxWrappedChars] - 包裹后正文长度上限，超过则不改写。
 * @property {boolean} [quoteUntrusted] - 保留项：是否在模板里为用户原话加边界标记。
 * @property {boolean} [enabled] - false 时不改写任何消息。
 */

/**
 * `Config` 的校验器。
 *
 * cordis 只要求 `Config['~standard'].validate(raw)` 同步返回 `{ value }` 或 `{ issues }`
 * （`vendor/cordis/src/fiber.ts:52-60`），所以这里手写而不引入 schemastery：外部插件
 * 解析不到 `@deepseek-ai/schemastery`，而校验消息要能指明是哪个字段错了。
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-word-trigger-wraps',
    /**
     * 校验并规范化用户配置。
     * @param {unknown} raw - cordis.yml 里的原始 `config` 对象。
     * @returns {{value?: object, issues?: object[]}} `value` 为填好默认值的配置，或 `issues` 逐字段列出问题。
     */
    validate(raw) {
      const result = validateConfig(raw)
      return result.ok ? { value: result.value } : { issues: result.issues }
    },
  },
}

/**
 * 注册改写监听器。
 * @param {object} ctx - 插件上下文；监听器随它一起释放。
 * @param {Config} config - 已由 {@link Config} 校验并填好默认值的配置。
 * @returns {Promise<void>} 插件就绪时 resolve。
 */
export async function apply(ctx, config) {
  await registerWraps(ctx, defaultsOf(config))
}
