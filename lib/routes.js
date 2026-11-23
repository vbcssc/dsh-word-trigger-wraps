/**
 * 编辑面板的宿主侧：两条同源路由，读写当前项目的词表。
 *
 * 路径约束：所有读写都锁在 `<sessionCwd>/<configDirectory>/panel.yaml` 内。目录来自配置，
 * 相对项目根解析；解析后必须仍在该根之下，否则拒绝——否则一个畸形配置就能把读写引到
 * 项目外。
 *
 * 写盘只碰一个文件（`panel.yaml`），手写的其他 `*.yaml` 保持不动。这是刻意的：面板不该
 * 悄悄删掉别人手写的东西。代价是同一个 id 在两个文件里出现时，加载器会报重复——那条诊断
 * 会出现在面板顶上。
 *
 * @module dsh-word-trigger-wraps/lib/routes
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { parseWrapFile, mergeWrapSets } from './config.js'
import { renderYaml, toEntries, validateEntries } from './editor.js'
import { loadRules, makeLoadCache } from './workspace.js'

/** 面板写入的文件名。 */
export const PANEL_FILE_NAME = 'panel.yaml'

/** 请求体大小上限。 */
export const MAX_BODY_BYTES = 256 * 1024

/**
 * 判断一个写请求是否来自本应用。
 * @param {object} req - HTTP 请求。
 * @returns {boolean} 可信时为 true。
 */
export function isTrustedWrite(req) {
  const site = String(req.headers?.['sec-fetch-site'] || '').toLowerCase()
  if (site === 'cross-site') return false
  const method = String(req.method || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return true
  const origin = String(req.headers?.origin || '')
  if (origin.length === 0) return true
  try {
    return new URL(origin).host === String(req.headers?.host || '')
  } catch {
    return false
  }
}

/**
 * 读取并解析请求体。
 * @param {object} req - HTTP 请求。
 * @returns {Promise<object>} 解析后的 JSON；空体为 `{}`。
 * @throws 体超限或 JSON 非法时抛错。
 */
export async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Error('413 request body too large')
    chunks.push(chunk)
  }
  if (total === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new Error(`400 invalid JSON: ${String(error?.message ?? error)}`)
  }
}

/**
 * 解析词表目录与目标文件，确保不逃逸项目根。
 * @param {string} cwd - 项目根（绝对路径）。
 * @param {string} configDirectory - 相对项目根的词表目录。
 * @returns {Promise<{directory: string, file: string}>} 目录与文件绝对路径。
 * @throws 目录逃逸项目根时抛错。
 */
export async function resolveTarget(cwd, configDirectory) {
  const root = resolve(cwd)
  const directory = isAbsolute(configDirectory) ? resolve(configDirectory) : resolve(root, configDirectory)
  const inside = relative(root, directory)
  if (inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`词表目录必须位于项目内，得到 ${directory}`)
  }
  return { directory, file: join(directory, PANEL_FILE_NAME) }
}

/**
 * 读当前词表，供面板展示。
 * @param {{cwd: string, configDirectory: string, maxRules: number, maxConfigFileBytes: number}} options - 项目根与上限。
 * @returns {Promise<object>} `{ ok, entries, directory, diagnostics }`。
 */
export async function handleGet(options) {
  const { directory } = await resolveTarget(options.cwd, options.configDirectory)
  const loaded = await loadRules({
    cwd: options.cwd,
    configDirectory: options.configDirectory,
    maxRules: options.maxRules,
    maxConfigFileBytes: options.maxConfigFileBytes,
    parseWrapFile,
    mergeWrapSets,
    cache: makeLoadCache(),
  })
  return {
    ok: true,
    entries: toEntries(loaded.rules),
    directory: loaded.projectRoot === options.cwd ? directory : directory,
    projectRoot: loaded.projectRoot,
    diagnostics: loaded.diagnostics,
  }
}

/**
 * 校验并写入面板文件。
 * @param {{cwd: string, configDirectory: string, maxRules: number, maxConfigFileBytes: number, entries: unknown}} options - 项目根、上限与提交的条目。
 * @returns {Promise<object>} `{ ok, saved, errors? }`。
 */
export async function handleSave(options) {
  const validated = validateEntries(options.entries, { maxRules: options.maxRules })
  if (!validated.ok) return { ok: false, errors: validated.errors }
  const body = renderYaml(validated.entries)
  if (body.length > options.maxConfigFileBytes) {
    return { ok: false, errors: [`生成的词表 ${body.length} 字节，超过单文件上限 ${options.maxConfigFileBytes}`] }
  }
  const { directory, file } = await resolveTarget(options.cwd, options.configDirectory)
  await mkdir(directory, { recursive: true })
  await writeFile(file, body, 'utf8')
  return { ok: true, saved: validated.entries.length, file }
}

/**
 * 读一个已有文件全文（诊断用）。
 * @param {string} file - 绝对路径。
 * @returns {Promise<string|null>} 全文，或 null 表示读不到。
 */
export async function readIfPresent(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}
