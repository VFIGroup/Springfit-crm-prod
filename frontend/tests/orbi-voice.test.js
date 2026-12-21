import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wakeCommand } from '../src/components/orbi/useSpeech.js'

test('accepts English and Hindi wake phrases with or without a command', () => {
  assert.equal(wakeCommand(' Hey Orbi, show my leads.'), 'show my leads.')
  assert.equal(wakeCommand('HEY ORBY!'), '')
  assert.equal(wakeCommand('हे ऑर्बी आज के लीड दिखाओ'), 'आज के लीड दिखाओ')
})

test('ignores unrelated speech, partial names and mid-sentence mentions', () => {
  for (const text of ['Hey Orbit', 'Orbi', 'Say hey Orbi, hello', 'assign leads', '']) {
    assert.equal(wakeCommand(text), null)
  }
})
