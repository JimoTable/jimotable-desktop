/**
 * Folds only ASCII A-Z to a-z, matching SQLite's native LIKE case-insensitivity.
 * Non-ASCII code points are preserved verbatim so JS matching never disagrees with SQL.
 */
export function foldAsciiCase(value: string): string {
  let folded = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    folded += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : value[index]
  }
  return folded
}
