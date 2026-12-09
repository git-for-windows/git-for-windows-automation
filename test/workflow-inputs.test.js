const test = require('node:test')
const assert = require('node:assert/strict')
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

function block(source, key) {
  const indent = key.search(/\S/) + 1
  const pattern = `^${key}:[ \\t]*\\n((?:^ {${indent},}.*\\n|^[ \\t]*\\n)*)`
  return source.match(new RegExp(pattern, 'm'))?.[1] ?? ''
}

test('manual workflow inputs have environment variables', () => {
  const dir = join(__dirname, '..', '.github', 'workflows')
  const missing = []
  for (const file of readdirSync(dir).filter(name => /\.ya?ml$/.test(name))) {
    const source = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n')
    const dispatch = block(block(source + '\n', 'on'), '  workflow_dispatch')
    const inputs = block(dispatch, '    inputs')
    const env = block(source + '\n', 'env')
    const mapped = new Set()
    for (const [, value] of env.matchAll(/^ {2}\w+:[ \t]*(.*)$/gm)) {
      const match = value.match(/^["']?\$\{\{[^}]*?\binputs\.([\w-]+)/)
      if (match) mapped.add(match[1])
    }
    for (const [, name] of inputs.matchAll(/^ {6}([\w-]+):/gm)) {
      if (!mapped.has(name)) missing.push(`${file}: ${name}`)
    }
  }
  assert.deepEqual(missing, [], 'Inputs missing from the workflow environment')
})
