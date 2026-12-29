import { test } from 'vitest'
import assert from 'node:assert/strict'
import { withRetry } from '../lib/retry.js'

const failing = (times, error = new Error('network')) => {
  const run = async () => {
    run.calls += 1
    if (run.calls <= times) throw error
    return 'data'
  }
  run.calls = 0
  return run
}

test('a failed request is asked again until it answers', async () => {
  const run = failing(2)
  assert.equal(await withRetry(run, [1, 1, 1]), 'data')
  assert.equal(run.calls, 3)
})

test('it gives up after the last wait, with the error', async () => {
  const run = failing(9)
  await assert.rejects(withRetry(run, [1, 1]), /network/)
  assert.equal(run.calls, 3)
})

test('a refusal is not asked again, a busy server is', async () => {
  const refused = failing(1, Object.assign(new Error('no'), { status: 404 }))
  await assert.rejects(withRetry(refused, [1]), /no/)
  assert.equal(refused.calls, 1)
  assert.equal(await withRetry(failing(1, Object.assign(new Error('busy'), { status: 429 })), [1]), 'data')
})
