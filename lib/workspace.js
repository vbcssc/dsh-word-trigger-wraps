/**
 * 工作区词表的定位与加载。
 *
 * 两处判断与 harness 保持一致：
 * - `projectRoot` 是最近一个含 `.git` 的祖先目录，没有时用会话 cwd
 *   （`packages/skill/skill-filesystem/src/index.ts:959-969`）。
 * - 有 `ctx.fs` 时所有探测与读取都走它，没有时退回 `node:fs`
 *   （同文件 `:971-988` 的双路做法），这样远程或沙箱工作区不会读到宿主路径。
 *
 * 文件读取按 `(mtimeMs, size)` 缓存：词表变动靠改动时间发现，不做目录监听。
 *
 * @module dsh-word-trigger-wraps/lib/workspace
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 词表文件扩展名。 */
const EXTENSIONS = ['.yaml', '.yml']

/** 诊断里表示"问题不来自单个文件"的占位名。 */
const MERGED_LABEL = '(合并)'

/**
 * 判断路径是否存在。
 * @param {string} path - 绝对路径。
 * @param {object|undefined} fs - harness 的文件系统服务，缺省时用 node:fs。
 * @returns {Promise<boolean>} 存在且可 stat 时为 true。
 */
async function pathExists(path, fs) {
  if (fs !== undefined) {
    try {
      const target = await fs.resolve(path)
      return (await fs.stat(target)) !== undefined
    } catch {
      // 后端可能拒绝或隐藏这个候选路径；继续向上走即可。
      return false
    }
  }
  try {
    return (await stat(path)) !== undefined
  } catch {
    // 缺失或不可读都按"不存在"处理，由上层回退。
    return false
  }
}

/**
 * 求项目根目录：最近一个含 `.git` 的祖先，没有时返回给定 cwd。
 * @param {string} cwd - 起始目录（绝对路径）。
 * @param {object} [fs] - harness 的文件系统服务。
 * @returns {Promise<string>} 项目根目录。
 */
export async function findProjectRoot(cwd, fs) {
  let current = cwd
  while (true) {
    if (await pathExists(join(current, '.git'), fs)) return current
    const parent = dirname(current)
    if (parent === current) return cwd
    current = parent
  }
}

/**
 * 列出目录里的词表文件名（已排序）。
 * @param {string} directory - 词表目录绝对路径。
 * @param {object|undefined} fs - harness 的文件系统服务。
 * @returns {Promise<string[]|null>} 文件名列表；目录不存在时为 null。
 */
async function listHintFiles(directory, fs) {
  if (fs !== undefined) {
    try {
      const target = await fs.resolve(directory)
      const entries = await fs.listDir(target)
      return entries
        .filter(entry => entry.kind !== 'directory')
        .map(entry => entry.name)
        .filter(name => EXTENSIONS.some(ext => name.endsWith(ext)))
        .sort()
    } catch {
      // 目录不存在或后端拒绝：当作没有词表。
      return null
    }
  }
  try {
    const names = await readdir(directory)
    return names.filter(name => EXTENSIONS.some(ext => name.endsWith(ext))).sort()
  } catch {
    // 目录不存在：当作没有词表。
    return null
  }
}

/**
 * 读文件全文。
 * @param {string} path - 绝对路径。
 * @param {object|undefined} fs - harness 的文件系统服务。
 * @returns {Promise<string>} 文件全文。
 */
async function readText(path, fs) {
  if (fs !== undefined) {
    return await fs.readText(await fs.resolve(path))
  }
  return await readFile(path, 'utf8')
}

/**
 * 取文件的大小与修改时间。
 * @param {string} path - 绝对路径。
 * @param {object|undefined} fs - harness 的文件系统服务。
 * @returns {Promise<{size: number, mtimeMs: number}>} 缓存键需要的元数据。
 */
async function fileSignature(path, fs) {
  if (fs !== undefined) {
    const info = await fs.stat(await fs.resolve(path))
    return { size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0 }
  }
  const info = await stat(path)
  return { size: info.size, mtimeMs: info.mtimeMs }
}

/**
 * 造一个跨调用复用的解析缓存。
 * @returns {{files: Map<string, {signature: {size: number, mtimeMs: number}, result: object}>}} 空缓存。
 */
export function makeLoadCache() {
  return { files: new Map() }
}

/**
 * 加载工作区词表。
 * @param {{cwd: string, configDirectory: string, maxRules: number, maxConfigFileBytes: number, fs?: object, cache?: object, parseWrapFile: Function, mergeWrapSets: Function, defaultMatchOn?: string}} options - 定位、上限、解析器与缓存。
 * @returns {Promise<{projectRoot: string, rules: object[], diagnostics: object[], parsedFiles: number}>} 加载结果；诊断不抛错。
 */
export async function loadRules(options) {
  const { cwd, configDirectory, fs, cache } = options
  const projectRoot = await findProjectRoot(cwd, fs)
  const directory = join(projectRoot, configDirectory)
  const names = await listHintFiles(directory, fs)
  if (names === null) {
    return { projectRoot, rules: [], diagnostics: [], parsedFiles: 0 }
  }

  const diagnostics = []
  const results = []
  let parsedFiles = 0
  for (const name of names) {
    const path = join(directory, name)
    let signature
    try {
      signature = await fileSignature(path, fs)
    } catch (error) {
      diagnostics.push({ file: name, message: `读不到文件属性：${String(error?.message ?? error)}` })
      continue
    }
    if (signature.size > options.maxConfigFileBytes) {
      diagnostics.push({ file: name, message: `文件 ${signature.size} 字节，超过上限 ${options.maxConfigFileBytes}，已跳过` })
      continue
    }
    const cached = cache?.files.get(path)
    if (cached !== undefined
      && cached.signature.size === signature.size
      && cached.signature.mtimeMs === signature.mtimeMs) {
      results.push(cached.result)
      continue
    }
    let text
    try {
      text = await readText(path, fs)
    } catch (error) {
      diagnostics.push({ file: name, message: `读不到文件：${String(error?.message ?? error)}` })
      continue
    }
    const result = options.parseWrapFile(text, {
      file: name,
      maxRules: options.maxRules,
      
      defaultMatchOn: options.defaultMatchOn,
    })
    parsedFiles += 1
    cache?.files.set(path, { signature, result })
    results.push(result)
  }

  // 一个词表写坏不应该让其余词表一起失效：坏文件只贡献诊断，好文件照常合并。
  const merged = options.mergeWrapSets(results.filter(result => result.ok), { maxRules: options.maxRules })
  for (const result of results) {
    if (result.ok) continue
    for (const problem of result.issues ?? []) {
      diagnostics.push({ file: problem.file ?? MERGED_LABEL, message: problem.message })
    }
  }
  if (!merged.ok) {
    for (const problem of merged.issues) {
      diagnostics.push({ file: MERGED_LABEL, message: problem.message })
    }
    return { projectRoot, rules: [], diagnostics, parsedFiles }
  }
  return { projectRoot, rules: merged.rules, diagnostics, parsedFiles }
}
