import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import 'ses'
import {
  FALLBACK_BETA,
  anthropicEffort,
  anthropicRequest,
  readAnthropicText,
} from '../src/core/extras/anthropicRequest.js'
import { wrapRawCode } from '../src/core/extras/scriptCompartment.js'
import { loadClient } from './lib/clientHarness.mjs'

test('anthropic request: current models get the default fallback and an effort; older models get neither', () => {
  const base = { effort: 'high', maxTokens: 16000, system: 'S', content: 'C' }
  assert.deepEqual(anthropicRequest({ ...base, model: 'claude-opus-5-5' }), {
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    system: 'S',
    messages: [{ role: 'user', content: 'C' }],
    betas: [FALLBACK_BETA],
    fallbacks: 'default',
    output_config: { effort: 'high' },
  })
  for (const model of ['claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5-5']) {
    assert.equal(anthropicRequest({ ...base, model }).fallbacks, 'default', model)
  }
  for (const model of ['claude-sonnet-4-6', 'claude-haiku-4-5', 'e2e-mock']) {
    const params = anthropicRequest({ ...base, model })
    assert.equal('fallbacks' in params || 'betas' in params || 'output_config' in params, false, model)
  }
  assert.equal(FALLBACK_BETA, 'server-side-fallback-2026-07-01')
})

test('anthropic request: AI_EFFORT values the API does not take fall back to medium', () => {
  for (const value of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(anthropicEffort(value), value)
  for (const value of ['minimal', '', undefined, 'HIGH', 'none']) assert.equal(anthropicEffort(value), 'medium')
  assert.deepEqual(anthropicRequest({ model: 'claude-opus-5-5', effort: 'minimal', maxTokens: 1 }).output_config, {
    effort: 'medium',
  })
})

test('anthropic response: text is read by block type, past thinking and fallback blocks', () => {
  const response = {
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
      { type: 'text', text: 'app.on(' },
      { type: 'text', text: '"update", () => {})' },
    ],
  }
  assert.equal(readAnthropicText(response), 'app.on("update", () => {})')
})

test('anthropic response: refusals, cut-off replies and replies without text are errors', () => {
  const text = [{ type: 'text', text: 'partial' }]
  assert.throws(() => readAnthropicText({ stop_reason: 'refusal', content: [] }), /declined/)
  assert.throws(() => readAnthropicText({ stop_reason: 'max_tokens', content: text }), /cut off/)
  assert.throws(
    () => readAnthropicText({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] }),
    /no text/
  )
  for (const bad of [null, {}, { content: 'x' }, { content: [{ type: 'text', text: '   ' }] }]) {
    assert.throws(() => readAnthropicText(bad), /no text/)
  }
})

// ServerAI with a fake SDK: the Anthropic client sends the built request and reads the reply past thinking.
function makeAI({ env, reply, fail } = {}) {
  const calls = []
  const options = []
  const errors = []
  class Anthropic {
    constructor() {
      this.beta = {
        messages: {
          create: async (params, given) => {
            calls.push(params)
            options.push(given)
            if (fail) throw new Error(fail)
            return reply
          },
        },
      }
    }
  }
  const ServerAI = loadClient('core/systems/ServerAI.js', 'ServerAI', {
    fs: { readFileSync: () => 'DOCS' },
    path,
    __dirname: '.',
    hashFile: async () => 'hash',
    console: { log() {}, error: line => errors.push(line) },
    process: { env: { AI_PROVIDER: 'anthropic', AI_API_KEY: 'k', ...env } },
    Anthropic,
    OpenAI: class {},
    anthropicEffort,
    anthropicRequest,
    readAnthropicText,
  })
  return { ai: new ServerAI({}), calls, options, errors }
}

test('server ai: Claude Opus 5.5 requests carry the fallback and effort, and the script is read past thinking', async () => {
  const { ai, calls, options } = makeAI({
    env: { AI_MODEL: 'claude-opus-5-5', AI_EFFORT: 'medium' },
    reply: {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: 'CODE' },
      ],
    },
  })
  assert.equal(ai.enabled, true)
  const signal = new AbortController().signal
  assert.equal(await ai.client.create('a cube', { signal }), 'CODE')
  assert.equal(options[0].signal, signal, 'the request can be aborted (ServerAI.run)')
  assert.equal(calls[0].model, 'claude-opus-5-5')
  assert.equal(calls[0].max_tokens, 16000)
  assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01'])
  assert.equal(calls[0].fallbacks, 'default')
  assert.deepEqual(calls[0].output_config, { effort: 'medium' })
  assert.match(calls[0].system, /DOCS/)
  assert.match(calls[0].messages[0].content, /a cube/)
  // naming is a small task: low effort and a smaller limit
  assert.equal(await ai.client.classify('a cube', { signal }), 'CODE')
  assert.deepEqual(calls[1].output_config, { effort: 'low' })
  assert.equal(calls[1].max_tokens, 4096)
  assert.equal(options[1].signal, signal)
  await ai.client.edit('old()', 'spin', { signal })
  await ai.client.fix('old()', { message: 'x' }, { signal })
  assert.deepEqual(
    calls.map(call => call.max_tokens),
    [16000, 4096, 16000, 16000]
  )
  assert.ok(options.every(given => given.signal === signal))
})

test('server ai: a failed AI call is logged, not left as an unhandled rejection', async () => {
  const { ai, errors } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, fail: 'model not found' })
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    ai.world = { blueprints: { get: () => null } }
    await ai.onAction({ name: 'create', blueprintId: 'bp', appId: 'app', prompt: 'p' })
    for (let i = 0; i < 20 && errors.length < 2; i++) await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(errors.sort(), ['[ai] classify failed: model not found', '[ai] create failed: model not found'])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('server ai: edit and fix failures are logged too, with no unhandled rejection', async () => {
  const { ai, errors } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, fail: 'overloaded' })
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const blueprint = { id: 'bp', version: 1, script: 'asset://old.js' }
    ai.world = {
      blueprints: { get: () => blueprint },
      loader: { get: () => ({ code: 'app.on("update", () => {})' }) },
    }
    // (two builders: one builder's second request waits for the first to end, aiBudget.js)
    ai.onAction({ name: 'edit', blueprintId: 'bp', appId: 'app', prompt: 'p' }, 'user:a')
    ai.onAction({ name: 'fix', blueprintId: 'bp', appId: 'app', error: { message: 'x' } }, 'user:b')
    for (let i = 0; i < 20 && errors.length < 2; i++) await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(errors.sort(), ['[ai] edit failed: overloaded', '[ai] fix failed: overloaded'])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('server ai: a refused or cut-off reply replaces no script; the next request still works', async () => {
  const replies = [
    { stop_reason: 'refusal', content: [] },
    { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'app.on("upd' }] },
    {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: 'OK()' },
      ],
    },
  ]
  const { ai, calls, errors } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' } })
  ai.client.client.beta.messages.create = async params => {
    calls.push(params)
    return replies.shift()
  }
  const blueprint = { id: 'bp', version: 1, script: 'asset://old.js' }
  const uploads = []
  const modified = []
  ai.assets = { upload: async file => uploads.push(file) }
  ai.world = {
    blueprints: { get: () => blueprint, canFit: () => true, modify: change => modified.push(change) },
    loader: { get: () => ({ code: 'app.on("update", () => {})' }) },
    network: { stopping: false, markBlueprintDirty() {}, send() {} },
  }
  for (const name of ['edit', 'edit', 'edit']) {
    await ai.onAction({ name, blueprintId: 'bp', appId: 'app', prompt: 'p' })
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(errors, [
    '[ai] edit failed: the AI declined this request',
    '[ai] edit failed: the AI reply was cut off (max_tokens)',
  ])
  assert.equal(uploads.length, 1, 'only the good reply was saved')
  assert.match(await uploads[0].text(), /OK\(\)/)
  assert.equal(modified.length, 1)
  assert.equal(calls.length, 3)
})

// The world around the AI: a blueprint with a script, and what the AI saves for it
function scriptWorld(ai, code) {
  const saved = []
  ai.world = {
    blueprints: { get: () => ({ id: 'bp', version: 1, script: 'asset://old.js' }) },
    loader: { get: () => ({ code }) },
  }
  ai.saveScript = async (_job, _id, script) => saved.push(script)
  return saved
}
const job = () => ({ signal: new AbortController().signal })
// the changelog comment as JavaScript reads it, and the code after it
const parts = script => {
  const start = script.indexOf('/**')
  const end = script.indexOf('*/', start) + 2
  return { header: script.slice(start, end), rest: script.slice(end).trim() }
}

test('server ai: whatever a request says stays in the changelog comment of the script', async () => {
  const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply })
  for (const prompt of [
    'a box */ outside() /*',
    '*/',
    '**/ outside()',
    '*/*/ outside()',
    '/* a */ b',
    'a\n*/\noutside()',
  ]) {
    const saved = scriptWorld(ai, '')
    await ai.generate({ blueprintId: 'bp', prompt }, job())
    const { header, rest } = parts(saved[0])
    assert.equal(rest, 'made()', JSON.stringify(prompt))
    assert.ok(header.startsWith('/**\n * changelog:\n * - create: '))
    // and again on an edit, with the entry it finds
    const edited = scriptWorld(ai, saved[0])
    await ai.edit({ blueprintId: 'bp', prompt }, job())
    const second = parts(edited[0])
    assert.equal(second.rest, 'made()', JSON.stringify(prompt))
    assert.match(second.header, / \* - create: [\s\S]* \* - edit: /)
  }
})

test('server ai: a request the comment can hold as it is is in the changelog word for word', async () => {
  const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply })
  const saved = scriptWorld(ai, '/**\n * changelog:\n * - create: a 2 * 3 / 4 box\n */\n\nold()')
  await ai.edit({ blueprintId: 'bp', prompt: 'make it // spin *' }, job())
  assert.equal(
    parts(saved[0]).header,
    '/**\n * changelog:\n * - create: a 2 * 3 / 4 box\n * - edit: make it // spin *\n */'
  )
})

test('server ai: an entry read from an older script stays in the comment with the next edit or fix', async () => {
  const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply })
  const old = '/**\n * changelog:\n * - create: a box */ old()\n */\n\nold()'
  for (const act of ['edit', 'fix']) {
    const saved = scriptWorld(ai, old)
    await ai[act]({ blueprintId: 'bp', prompt: 'spin', error: { message: 'x' } }, job())
    assert.ok(saved[0].startsWith("app.remove(app.get('Block'))\n/**\n * changelog:\n * - create: a box\n"), act)
    assert.equal(parts(saved[0]).rest, 'made()', act)
  }
})

// what the server saves for a request, for an edit of that script and for a fix of the edited one: the model returns the script it was given,
// or a new one
async function savedFor(prompt, { echo = false } = {}) {
  const env = { AI_MODEL: 'claude-opus-5-5' }
  const block = { type: 'text', text: 'made()' }
  const { ai } = makeAI({ env, reply: { stop_reason: 'end_turn', content: [block] } })
  const created = scriptWorld(ai, '')
  await ai.generate({ blueprintId: 'bp', prompt }, job())
  if (echo) block.text = created[0].slice(created[0].indexOf('/**'))
  const edited = scriptWorld(ai, created[0])
  await ai.edit({ blueprintId: 'bp', prompt: 'spin' }, job())
  if (echo) block.text = edited[0].slice(edited[0].indexOf('/**'))
  const fixed = scriptWorld(ai, edited[0])
  await ai.fix({ blueprintId: 'bp', error: { message: 'x' } }, job())
  return { created: created[0], edited: edited[0], fixed: fixed[0] }
}
// a script as the sandbox runs it: null, or why it does not take it
function refusal(script) {
  try {
    new Compartment().evaluate(wrapRawCode(script))
    return null
  } catch (err) {
    return err.message
  }
}

test('server ai: the sandbox takes the changelog comment whatever the request says', async () => {
  assert.match(refusal('// a --> b'), /SES_HTML_COMMENT_REJECTED/)
  for (const prompt of [
    'a sign: A --> B',
    'a page with <!-- a comment -->',
    '<!-->',
    "three from import('three')",
    'import /* all */ or import // one',
    'import/*/ x',
    'a...import("x")',
    'no eval() and no eval ("x")',
    'import\n("x") and eval\n("x")',
  ]) {
    const { created, edited, fixed } = await savedFor(prompt)
    assert.equal(refusal(created), null, prompt)
    assert.equal(refusal(edited), null, prompt)
    assert.equal(fixed, edited, prompt)
    assert.equal(parts(edited).rest, 'made()')
  }
  // what it does take is as it was asked
  const taken = 'api.eval(x), api.import(y), an import, evaluate(z), a -- > b, a <- b'
  assert.equal(refusal(`/* ${taken} */`), null)
  assert.ok((await savedFor(taken)).created.includes(` * - create: ${taken}\n`))
  const { created } = await savedFor("a --> b <!-- c, import('d'), eval(e), important, medieval (f)")
  assert.match(created, / \* - create: a -- > b < !-- c, import_\('d'\), eval_\(e\), important, medieval \(f\)\n/)
})

test('server ai: every line of a request stays in the changelog with the next edits and fixes', async () => {
  const prompt = 'a clock  \n\nwith:\n- red hands\n  - thin\n* a blue face\r\nand a bell\n'
  const lines = [
    ' * - create: a clock',
    ' *',
    ' *   with:',
    ' *   - red hands',
    ' *     - thin',
    ' *   * a blue face',
    ' *   and a bell',
  ]
  for (const echo of [false, true]) {
    const { created, edited, fixed } = await savedFor(prompt, { echo })
    assert.equal(fixed, edited)
    assert.equal(parts(created).header, ['/**', ' * changelog:', ...lines, ' */'].join('\n'))
    assert.equal(parts(edited).header, ['/**', ' * changelog:', ...lines, ' * - edit: spin', ' */'].join('\n'))
    assert.equal(parts(edited).rest, 'made()')
  }
})

test('server ai: the lines of a request in an older script are read too', async () => {
  const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply })
  const old =
    '/**\n * changelog:\n * - create: a clock\nuse blue\n\n  and red\n* - big\n*\n - round\n * - \n * - tall\n * - edit: spin\n */\n\nold()'
  const saved = scriptWorld(ai, old)
  await ai.fix({ blueprintId: 'bp', error: { message: 'x' } }, job())
  const lines = [
    ' * - create: a clock',
    ' *   use blue',
    ' *',
    ' *     and red',
    ' *   * - big',
    ' *   *',
    ' *    - round',
    ' *    * -',
    ' *    * - tall',
    ' * - edit: spin',
  ]
  assert.equal(parts(saved[0]).header, ['/**', ' * changelog:', ...lines, ' */'].join('\n'))
})

test('server ai: only the changelog comment is taken out of a reply, not code or another comment', async () => {
  const header = '/**\n * changelog:\n * - create: a clock\n */\n\n'
  for (const [reply, rest] of [
    [`${header}made()`, 'made()'],
    [`/** the hands */\n// round\n${header}made()`, '/** the hands */\n// round\nmade()'],
    ['/** hands */\nconst a = 1 // changelog: none\n/* b */ made(a)'],
    ['/**\n * A clock, with a changelog: see below\n */\nmade()'],
    ['/**\n * changelog:\n * see the readme\n */\nmade()'],
    ['/**\n * changelog:\n * Releases in 2025\n * - v1\n */\nmade()'],
    ['/**\n * changelog:\n * - v1\n * @license MIT\n */\nmade()'],
    ['/**\n * My clock\n * changelog:\n * - create: v1\n */\nmade()'],
    ['/**\n * changelog: of 2025\n * - create: v1\n */\nmade()'],
    ['const a = 1\n/** changelog: v2 */\nmade(a)'],
    ["const a = '/** changelog:'\nmade(a) /* b */"],
    ['const a = `b\n/**\n * changelog:\nc`\nmade(a)\n/* d */'],
    [`const a = \`b\n${header}c\`\nmade(a)`],
    [`/* no longer:\n${header}made()`],
    ['const a = 2\n/**\n * changelog:\n * - x */\n * 3 /* b\n */\nmade(a)'],
  ]) {
    const block = { type: 'text', text: reply }
    const { ai } = makeAI({
      env: { AI_MODEL: 'claude-opus-5-5' },
      reply: { stop_reason: 'end_turn', content: [block] },
    })
    const saved = scriptWorld(ai, `${header}old()`)
    await ai.edit({ blueprintId: 'bp', prompt: 'spin' }, job())
    assert.equal(parts(saved[0]).header, '/**\n * changelog:\n * - create: a clock\n * - edit: spin\n */')
    assert.equal(parts(saved[0]).rest, rest ?? reply)
  }
})

test('server ai: the changelog is found below comments a builder wrote above it, and is not taken from those', async () => {
  const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply })
  const entries = async code => {
    const saved = scriptWorld(ai, code)
    await ai.edit({ blueprintId: 'bp', prompt: 'spin' }, job())
    return parts(saved[0]).header.split('\n').slice(2, -1)
  }
  const mine = '/** my clock\n * - not an entry\n */\n// changelog: none\n/**\n * changelog:\n * - v1\n * - v2\n */\n'
  assert.deepEqual(await entries(`${mine}/**\n * changelog:\n * - create: a clock\n */\n\nold()`), [
    ' * - create: a clock',
    ' * - edit: spin',
  ])
  assert.deepEqual(await entries(`${mine}old()\n/* - b */`), [' * - edit: spin'])
})

test('server ai: the line the server puts above the changelog is the first code of the script, with either line end', async () => {
  const { ai, calls } = makeAI({
    env: { AI_MODEL: 'claude-opus-5-5' },
    reply: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'made()' }] },
  })
  const line = "app.remove(app.get('Block'))\n"
  const header = '/**\n * changelog:\n * - create: a clock\n */\n\n'
  for (const [code, asked] of [
    [`${line}${header}old()`, `${header}old()`],
    [`${line}${header}old()`.replaceAll('\n', '\r\n'), `${header}old()`.replaceAll('\n', '\r\n')],
    [`// ${line}${header}old()`, `// ${line}${header}old()`],
    [`app.remove(app.get("Block"));\n${header}old()`, `${header}old()`],
    [`// my clock\n${line}${header}old()`, `// my clock\n${header}old()`],
    [`${header}if (a) {\n${line}}`, `${header}if (a) {\n${line}}`],
    [`/* no longer:\n${line}*/\n${header}old()`, `/* no longer:\n${line}*/\n${header}old()`],
  ]) {
    const saved = scriptWorld(ai, code)
    await ai.edit({ blueprintId: 'bp', prompt: 'spin' }, job())
    assert.ok(calls.at(-1).system.endsWith(asked), JSON.stringify(code))
    assert.equal(saved[0], `${line}/**\n * changelog:\n * - create: a clock\n * - edit: spin\n */\n\nmade()`)
  }
})

test('server ai: a fix of a script without a changelog writes one without entries, and the next edit finds it', async () => {
  const block = { type: 'text', text: 'made()' }
  const { ai } = makeAI({ env: { AI_MODEL: 'claude-opus-5-5' }, reply: { stop_reason: 'end_turn', content: [block] } })
  const fixed = scriptWorld(ai, 'old()')
  await ai.fix({ blueprintId: 'bp', error: { message: 'x' } }, job())
  assert.equal(parts(fixed[0]).header, '/**\n * changelog:\n */')
  block.text = fixed[0].slice(fixed[0].indexOf('/**'))
  const edited = scriptWorld(ai, fixed[0])
  await ai.edit({ blueprintId: 'bp', prompt: 'spin' }, job())
  assert.equal(parts(edited[0]).header, '/**\n * changelog:\n * - edit: spin\n */')
  assert.equal(parts(edited[0]).rest, 'made()')
})
