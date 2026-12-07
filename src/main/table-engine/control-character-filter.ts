/** Removes C0 controls and DEL from user-visible names before disk/header use. */
export function stripControlCharacters(value: string): string {
  let result = ''
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code >= 0x20 && code !== 0x7f) {
      result += character
    }
  }
  return result
}
