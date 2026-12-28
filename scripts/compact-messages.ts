import type { ParseAst } from 'rollup'

// 七套词典重复同一批长键。只改构建产物，保留上游源码、按需初始化和每种语言自己的枚举顺序。
export function compactMessages(code: string, parse: ParseAst) {
  const last = parse(code).body.at(-1)
  if (last?.type !== 'ExpressionStatement' || last.expression.type !== 'CallExpression') return code
  const factory = last.expression.arguments[1]
  if (factory?.type !== 'FunctionExpression') return code
  for (const statement of factory.body.body) {
    if (statement.type !== 'VariableDeclaration') continue
    const { id, init } = statement.declarations[0]
    if (id.type !== 'Identifier' || id.name !== 'dictionaries' || init?.type !== 'ObjectExpression') continue
    const keys = new Map<string, number>()
    const languages: string[] = []
    // 升级上游后若出现动态键、合并或非字面量，完整保留原实现。
    for (const lang of init.properties) {
      if (lang.type !== 'Property' || lang.computed || lang.value.type !== 'ArrowFunctionExpression'
        || lang.value.body.type !== 'ObjectExpression') return code
      const name = lang.key.type === 'Identifier' ? lang.key.name : lang.key.type === 'Literal' ? lang.key.value : null
      if (typeof name !== 'string') return code
      const pairs: (number | string)[] = []
      for (const entry of lang.value.body.properties) {
        if (entry.type !== 'Property' || entry.computed || entry.key.type !== 'Literal'
          || entry.value.type !== 'Literal' || typeof entry.key.value !== 'string'
          || typeof entry.value.value !== 'string' || entry.key.value === '__proto__') return code
        const key = entry.key.value
        if (!keys.has(key)) keys.set(key, keys.size)
        pairs.push(keys.get(key)!, entry.value.value)
      }
      languages.push(JSON.stringify(name) + ': () => unpack(' + JSON.stringify(pairs) + ')')
    }
    if (!('start' in init) || typeof init.start !== 'number' || !('end' in init) || typeof init.end !== 'number') return code
    const packed = `(() => {
      const keys = ${JSON.stringify([...keys.keys()])}
      function unpack(pairs) {
        const messages = {}
        for (let i = 0; i < pairs.length; i += 2) messages[keys[pairs[i]]] = pairs[i + 1]
        return messages
      }
      return {${languages.join(',')}}
    })()`
    return code.slice(0, init.start) + packed + code.slice(init.end)
  }
  return code
}
