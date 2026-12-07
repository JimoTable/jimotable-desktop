import { describe, expect, it } from 'vitest'
import { parseCliOptions } from './cli-options'

describe('CLI option parsing', () => {
  it('accepts --data-dir=<path> without consuming the next flag', () => {
    expect(parseCliOptions(['--data-dir=--lan'])).toMatchObject({
      dataDir: '--lan',
      lan: false
    })
    expect(parseCliOptions(['--data-dir=/tmp/jimo-data', '--lan'])).toMatchObject({
      dataDir: '/tmp/jimo-data',
      lan: true
    })
  })

  it('rejects a flag in place of --data-dir value', () => {
    expect(() => parseCliOptions(['--data-dir', '--lan'])).toThrowError(
      /--data-dir requires a value/
    )
    expect(() => parseCliOptions(['--data-dir'])).toThrowError(/--data-dir requires a value/)
    expect(() => parseCliOptions(['--port', '--lan'])).toThrowError(/--port requires a value/)
  })

  it('supports --port=<port> and validates numeric values', () => {
    expect(parseCliOptions(['--port=0']).port).toBe(0)
    expect(parseCliOptions(['--port', '18080']).port).toBe(18080)
    expect(() => parseCliOptions(['--port=abc'])).toThrowError(/--port requires an integer/)
  })

  it('recognizes help and rejects unknown options', () => {
    expect(parseCliOptions(['--help']).help).toBe(true)
    expect(() => parseCliOptions(['--unknown'])).toThrowError(/Unknown option/)
  })
})
