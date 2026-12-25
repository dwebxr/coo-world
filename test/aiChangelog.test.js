import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readChangelog, writeChangelog } from '../src/server/aiChangelog.js'

// (the rules as a request meets them, through the server's AI and the sandbox, are in serverAIAnthropic.test.js)

// a repeatable choice of numbers below n
function numbers(seed) {
  let state = seed
  return n => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((state / 0x80000000) * n)
  }
}

const PIECES = ['*', '/', '-', '>', '<!', '--', ' ', '  ', '\n', '\r\n', '\r', '\u2028', 'a', '$&', 'changelog:']
PIECES.push('*/', '/**', ' * ', ' - ', 'import', 'eval', '(', '//', '.', '\t', 'create: ', '\n * - ', '\n */')
// what the sandbox does not take anywhere in a script (ses/src/transforms.js)
const REFUSED = [/<!--|-->/, /(^|[^.]|\.\.\.)\bimport(\s*(?:\(|\/[/*]))/, /(^|[^.])\beval(\s*\()/]

// a text without what the changelog may write differently: spaces, underscores, and which line end it is
const plain = text =>
  text
    .replace(/\r\n|[\r\u2028\u2029]/g, '\n')
    .replace(/[^\S\n]|_/g, '')
    .trim()

test('ai changelog: any request is one comment and one entry, and is the same after every edit', () => {
  const pick = numbers(7)
  for (let round = 0; round < 5000; round++) {
    const requests = Array.from({ length: 1 + pick(3) }, () => {
      const text = Array.from({ length: pick(12) }, () => PIECES[pick(PIECES.length)]).join('')
      return `edit: ${text}`
    })
    const script = writeChangelog('made()', requests)
    const said = JSON.stringify(requests)
    assert.equal(script.slice(script.indexOf('*/') + 2), '\n\nmade()', said)
    for (const pattern of REFUSED) assert.doesNotMatch(script, pattern, said)
    const entries = readChangelog(script)
    assert.equal(entries.length, requests.length, said)
    assert.deepEqual(entries.map(plain), requests.map(plain), said)
    assert.equal(writeChangelog(script, entries), script, said)
  }
})

test('ai changelog: a script without one has no entries, and gets one', () => {
  for (const code of [
    '',
    'made()',
    '/** a clock */\nmade()',
    '/* changelog:\n * - x\n */\nmade()',
    'a()\n/**\n * changelog:\n * - x\n */',
  ]) {
    assert.deepEqual(readChangelog(code), [])
    assert.equal(writeChangelog(code, ['create: x']), `/**\n * changelog:\n * - create: x\n */\n\n${code}`)
  }
  assert.deepEqual(readChangelog('/**\n * changelog:\n */\nmade()'), [])
})

test('ai changelog: entries an older version took from another comment stay above the requests', () => {
  const code = '/**\n * changelog:\n * - my note\n * - create: a\n * - edit: b\n */\n\nmade()'
  assert.deepEqual(readChangelog(code), ['my note', 'create: a', 'edit: b'])
  assert.equal(writeChangelog(code, readChangelog(code)), code)
})

test('ai changelog: line ends of either kind', () => {
  const code = '/**\r\n * changelog:\r\n * - create: a\r\n *   b\r\n * - edit: c\r\n */\r\nmade()'
  assert.deepEqual(readChangelog(code), ['create: a\nb', 'edit: c'])
  for (const end of ['\r', '\u2028', '\u2029']) {
    assert.deepEqual(readChangelog(code.replaceAll('\r\n', end)), ['create: a\nb', 'edit: c'])
  }
  assert.equal(
    writeChangelog(code, readChangelog(code)),
    '/**\n * changelog:\n * - create: a\n *   b\n * - edit: c\n */\n\nmade()'
  )
})

test('ai changelog: a header a builder moved to another indentation is read all the same', () => {
  for (const indent of ['', '\t', '    ']) {
    const code = `${indent}/**\n${indent}* changelog:\n${indent}* - create: a\n${indent}*   b\n${indent}* - edit: c\n${indent}*/\nmade()`
    assert.deepEqual(readChangelog(code), ['create: a\nb', 'edit: c'])
    assert.equal(
      writeChangelog(code, ['create: x']).replace(/^\s+/, ''),
      '/**\n * changelog:\n * - create: x\n */\n\nmade()'
    )
  }
})
