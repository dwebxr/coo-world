import { test } from 'node:test'
import assert from 'node:assert/strict'
import moment from 'moment'
import { createTimestampFormats } from '../src/core/extras/timestampFormat.js'
import { loadClient } from './lib/clientHarness.mjs'

const REFUSED = {
  length: /\[app\] world\.getTimestamp: a format of more than 128 characters/,
  app: /\[app\] world\.getTimestamp: more than 32 different formats/,
  all: /\[app\] world\.getTimestamp: the apps here use more than 1024 different formats/,
  kind: /\[app\] world\.getTimestamp: the format must be a string/,
}

// what a script gets as world.getTimestamp
function script(id) {
  const Apps = loadClient('core/systems/Apps.js', 'Apps')
  const apps = new Apps({ network: {}, events: {} })
  return format => apps.worldMethods.getTimestamp({ data: { id } }, format)
}

test('world.getTimestamp: formats as before; without one, the ISO time', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 25, 9, 5, 7) })
  const getTimestamp = script('clock')
  for (const none of [undefined, null, '']) assert.equal(getTimestamp(none), new Date().toISOString())
  assert.equal(getTimestamp('YYYY-MM-DD HH:mm:ss'), '2026-12-25 09:05:07')
  assert.equal(getTimestamp('[It is] h:mm A'), 'It is 9:05 AM')
  assert.equal(getTimestamp('LLLL'), moment().format('LLLL'))
  assert.equal(getTimestamp('Y'.repeat(4).padEnd(128, '-')).length, 128)
})

test('world.getTimestamp: a format has a limited length, and is a string', () => {
  const getTimestamp = script('long')
  assert.throws(() => getTimestamp('-'.repeat(129)), REFUSED.length)
  for (const other of [5, true, ['YYYY'], { length: 1, toString: () => 'YYYY' }]) {
    assert.throws(() => getTimestamp(other), REFUSED.kind)
  }
})

test('world.getTimestamp: an app has a limited number of different formats; the ones it has go on working', () => {
  const getTimestamp = script('many')
  for (let i = 0; i < 32; i++) assert.equal(getTimestamp(`[many ${i}]`), `many ${i}`)
  for (let i = 32; i < 100; i++) assert.throws(() => getTimestamp(`[many ${i}]`), REFUSED.app)
  for (let i = 0; i < 32; i++) assert.equal(getTimestamp(`[many ${i}]`), `many ${i}`)
  assert.ok(getTimestamp())
  assert.equal(script('another')('[another]'), 'another', 'another app has its own')
})

test('timestamp formats: a limited number for all apps together', () => {
  const formats = createTimestampFormats()
  for (let i = 0; i < 1024; i++) formats.check(`${i}`, `app ${Math.floor(i / 32)}`)
  assert.throws(() => formats.check('new', 'app 99'), REFUSED.all)
  formats.check('5', 'app 99')
})

test('timestamp formats: one that is in use already counts for nobody else', () => {
  const formats = createTimestampFormats()
  for (let i = 0; i < 32; i++) formats.check(`${i}`, 'first')
  for (let i = 0; i < 32; i++) formats.check(`${i}`, 'second')
  for (let i = 32; i < 64; i++) formats.check(`${i}`, 'second')
  assert.throws(() => formats.check('64', 'second'), REFUSED.app)
})

// (last: it fills the store the scripts of this process share)
test('world.getTimestamp: all apps together have a limited number of different formats', () => {
  let refused = null
  let made = 0
  for (let app = 0; app < 33 && !refused; app++) {
    const getTimestamp = script(`filler ${app}`)
    for (let i = 0; i < 32 && !refused; i++) {
      try {
        getTimestamp(`[${app} ${i}]`)
        made++
      } catch (err) {
        refused = err
      }
    }
  }
  assert.match(refused?.message, REFUSED.all)
  assert.ok(made > 900 && made <= 1024, `${made} beside those of the tests before`)
  assert.equal(script('late')('[0 0]'), '0 0')
  assert.ok(script('late')())
})
