import { expect, test, vi } from 'vitest'

import { closeAfter } from '../code/failures.mjs'

function fails(message) {
  return () => {
    throw new Error(message)
  }
}

test('returns the value and closes', () => {
  const close = vi.fn()
  expect(closeAfter(() => 1, close)).toBe(1)
  expect(close).toHaveBeenCalledOnce()
})

test('keeps the first error when closing fails too', () => {
  expect(() => closeAfter(fails('first'), fails('second'))).toThrow('first')
})

test('closes after an error, and fails when only closing fails', () => {
  const close = vi.fn()
  expect(() => closeAfter(fails('first'), close)).toThrow('first')
  expect(close).toHaveBeenCalledOnce()
  expect(() => closeAfter(() => 1, fails('second'))).toThrow('second')
})
