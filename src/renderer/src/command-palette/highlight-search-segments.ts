import { foldAsciiCase } from '@shared/query-dsl/ascii-case-fold'

export interface HighlightSearchSegment {
  text: string
  matched: boolean
}

const MAX_HIGHLIGHTS = 50

/**
 * Splits plain text into safe matched/unmatched segments without building HTML or using a
 * user-controlled regular expression.
 */
export function splitHighlightSegments(
  text: string,
  keyword: string
): HighlightSearchSegment[] {
  if (text.length === 0) {
    return []
  }
  const needle = keyword.trim()
  if (needle.length === 0) {
    return [{ text, matched: false }]
  }
  const haystack = foldAsciiCase(text)
  const needleFolded = foldAsciiCase(needle)
  if (needleFolded.length === 0) {
    return [{ text, matched: false }]
  }
  const segments: HighlightSearchSegment[] = []
  let cursor = 0
  let highlights = 0
  while (cursor < text.length && highlights < MAX_HIGHLIGHTS) {
    const found = haystack.indexOf(needleFolded, cursor)
    if (found < 0) {
      break
    }
    if (found > cursor) {
      segments.push({ text: text.slice(cursor, found), matched: false })
    }
    const end = found + needle.length
    segments.push({ text: text.slice(found, end), matched: true })
    cursor = end
    highlights += 1
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false })
  }
  return mergeAdjacentSegments(segments)
}

function mergeAdjacentSegments(segments: HighlightSearchSegment[]): HighlightSearchSegment[] {
  const merged: HighlightSearchSegment[] = []
  for (const segment of segments) {
    if (segment.text.length === 0) {
      continue
    }
    const previous = merged[merged.length - 1]
    if (previous && previous.matched === segment.matched) {
      previous.text += segment.text
      continue
    }
    merged.push({ text: segment.text, matched: segment.matched })
  }
  return merged
}
