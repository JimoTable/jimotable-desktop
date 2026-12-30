import { describe, expect, it } from 'vitest'
import { splitHighlightSegments } from './highlight-search-segments'

function flatten(segments: Array<{ text: string; matched: boolean }>): string {
  return segments.map((segment) => segment.text).join('')
}

describe('splitHighlightSegments', () => {
  it('splits case-insensitively and keeps unmatched text intact', () => {
    expect(splitHighlightSegments('Hello World hello', 'HELLO')).toEqual([
      { text: 'Hello', matched: true },
      { text: ' World ', matched: false },
      { text: 'hello', matched: true }
    ])
  })

  it('returns a single unmatched segment when the keyword is empty or absent', () => {
    expect(splitHighlightSegments('Plain text', '')).toEqual([
      { text: 'Plain text', matched: false }
    ])
    expect(splitHighlightSegments('Plain text', '   ')).toEqual([
      { text: 'Plain text', matched: false }
    ])
    expect(splitHighlightSegments('Plain text', 'missing')).toEqual([
      { text: 'Plain text', matched: false }
    ])
    expect(splitHighlightSegments('', 'keyword')).toEqual([])
  })

  it('treats regular expression metacharacters as literal text', () => {
    const text = 'a.b axb [x] (y) $1 ^*+? \\'
    expect(splitHighlightSegments(text, 'a.b')).toEqual([
      { text: 'a.b', matched: true },
      { text: ' axb [x] (y) $1 ^*+? \\', matched: false }
    ])
    expect(splitHighlightSegments(text, '*+?')).toEqual([
      { text: 'a.b axb [x] (y) $1 ^', matched: false },
      { text: '*+?', matched: true },
      { text: ' \\', matched: false }
    ])
    expect(splitHighlightSegments(text, '[')).toEqual([
      { text: 'a.b axb ', matched: false },
      { text: '[', matched: true },
      { text: 'x] (y) $1 ^*+? \\', matched: false }
    ])
  })

  it('folds only ASCII case like SQLite LIKE', () => {
    expect(splitHighlightSegments('Äpfel Baum', 'Äpf')).toEqual([
      { text: 'Äpf', matched: true },
      { text: 'el Baum', matched: false }
    ])
    expect(splitHighlightSegments('Äpfel Baum', 'ÄPF')).toEqual([
      { text: 'Äpf', matched: true },
      { text: 'el Baum', matched: false }
    ])
    expect(splitHighlightSegments('Äpfel Baum', 'äpf')).toEqual([
      { text: 'Äpfel Baum', matched: false }
    ])
    expect(splitHighlightSegments('Привет мир', 'Привет')).toEqual([
      { text: 'Привет', matched: true },
      { text: ' мир', matched: false }
    ])
    expect(splitHighlightSegments('Привет мир', 'привет')).toEqual([
      { text: 'Привет мир', matched: false }
    ])
    expect(splitHighlightSegments('Hello World', 'HELLO')).toEqual([
      { text: 'Hello', matched: true },
      { text: ' World', matched: false }
    ])
  })

  it('caps the number of highlighted ranges while preserving the full text', () => {
    const text = Array.from({ length: 120 }, (_, index) => `x${index}`).join(' ')
    const segments = splitHighlightSegments(text, 'x')
    expect(flatten(segments)).toBe(text)
    const highlightCount = segments.filter((segment) => segment.matched).length
    expect(highlightCount).toBeLessThanOrEqual(50)
    expect(highlightCount).toBeGreaterThan(0)
  })

  it('returns plain text segments without HTML escaping or markup injection', () => {
    const payload = '<img src=x onerror=alert(1)> & <b>bold</b>'
    const segments = splitHighlightSegments(payload, 'img')
    expect(flatten(segments)).toBe(payload)
    expect(segments.some((segment) => segment.matched && segment.text === 'img')).toBe(true)
    expect(flatten(segments)).toContain('<img src=x onerror=alert(1)> & <b>bold</b>')
  })
})
