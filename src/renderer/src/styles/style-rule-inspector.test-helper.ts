/**
 * Test-only helpers for reading CSS out of `.vue` scoped blocks and `.css` files,
 * so layout regressions can be asserted without a browser layout engine.
 */

export function scopedStyleOf(source: string, fileName = 'component'): string {
  const match = source.match(/<style scoped>([\s\S]*?)<\/style>/)
  if (!match) {
    throw new Error(`missing <style scoped> block in ${fileName}`)
  }
  return match[1]
}

/** Returns the body of the first rule whose selector matches exactly. */
export function findRuleBody(style: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = style.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`))
  if (!match) {
    throw new Error(`missing CSS rule for ${selector}`)
  }
  return match[1]
}

/**
 * Reads a repo-relative source file. jsdom test environments here do not expose
 * `node:fs` through ESM, so use the runtime builtin registry (same pattern as
 * the main-process SQLite loader).
 */
export function readRepoSource(relativePath: string): string {
  const fs = process.getBuiltinModule('node:fs')
  return fs.readFileSync(`${process.cwd()}/${relativePath}`, 'utf8')
}

export function declarationsOf(ruleBody: string): Map<string, string> {
  const declarations = new Map<string, string>()
  for (const part of ruleBody.split(';')) {
    const separator = part.indexOf(':')
    if (separator < 0) continue
    declarations.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim())
  }
  return declarations
}
