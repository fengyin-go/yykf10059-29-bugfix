// 仅用于 node 直跑 TS 验证脚本：
// 1) '@/' 别名 → src/；2) 无扩展名相对导入补 .ts；3) .vue SFC 即时编译为 JS。
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { stripTypeScriptTypes } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = join(here, '..', 'src')

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const base = join(srcRoot, specifier.slice(2))
    for (const attempt of [base + '.ts', join(base, 'index.ts'), base + '.vue']) {
      if (existsSync(attempt)) {
        return { url: pathToFileURL(attempt).href, shortCircuit: true }
      }
    }
  }
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const base = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd()
    const candidate = join(dirname(base), specifier)
    for (const attempt of [candidate + '.ts', join(candidate, 'index.ts'), candidate + '.vue']) {
      if (existsSync(attempt)) {
        return { url: pathToFileURL(attempt).href, shortCircuit: true }
      }
    }
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.vue')) {
    const filename = fileURLToPath(url)
    const source = readFileSync(filename, 'utf8')
    const { descriptor } = parse(source, { filename })
    const id = filename
    const script = compileScript(descriptor, { id })
    let code = stripTypeScriptTypes(script.content, { mode: 'transform' })
    if (descriptor.template) {
      const tpl = compileTemplate({
        source: descriptor.template.content,
        filename,
        id,
        compilerOptions: { bindingMetadata: script.bindings },
      })
      code = code.replace('export default', 'const __component__ =')
      code += `\n${tpl.code}\n`
      code += `\n__component__.render = render\nexport default __component__\n`
    }
    return { format: 'module', source: code, shortCircuit: true }
  }
  return nextLoad(url, context)
}
