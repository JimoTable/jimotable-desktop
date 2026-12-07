import { describe, expect, it } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import { readableJimoErrorMessage } from './jimo-error-message'

describe('readableJimoErrorMessage', () => {
  it('surfaces the real STORAGE_ERROR message instead of a generic data-directory hint', () => {
    expect(
      readableJimoErrorMessage(
        new JimoError('STORAGE_ERROR', 'listen EADDRINUSE: address already in use 127.0.0.1:18420')
      )
    ).toBe(
      '本地服务或存储异常：listen EADDRINUSE: address already in use 127.0.0.1:18420'
    )
  })

  it('keeps the generic fallback for an empty storage message', () => {
    expect(readableJimoErrorMessage(new JimoError('STORAGE_ERROR', ''))).toBe(
      '本地存储操作失败，请检查数据目录权限'
    )
  })
})
