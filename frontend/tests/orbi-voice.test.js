import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wakeCommand } from '../src/components/orbi/useSpeech.js'

test('accepts English and Hindi wake phrases with or without a command', () => {
  assert.equal(wakeCommand(' Hey Orbi, show my leads.'), 'show my leads.')
  assert.equal(wakeCommand('HEY ORBY!'), '')
  assert.equal(wakeCommand('हे ऑर्बी आज के लीड दिखाओ'), 'आज के लीड दिखाओ')
})

test('accepts the ways the speech service usually writes "Orbi"', () => {
  assert.equal(wakeCommand('Hey Orbit show my leads'), 'show my leads')
  assert.equal(wakeCommand('hi orbie, what is on my day'), 'what is on my day')
  assert.equal(wakeCommand('Hello Arby'), '')
  assert.equal(wakeCommand('ok orbi leads today'), 'leads today')
  assert.equal(wakeCommand('uh hey orbi my follow ups'), 'my follow ups')
})

test('ignores unrelated speech, partial names and mid-sentence mentions', () => {
  for (const text of ['Hey Orbiter', 'Orbi', 'Say hey Orbi, hello', 'assign leads', 'the orbit is high', '']) {
    assert.equal(wakeCommand(text), null)
  }
})
