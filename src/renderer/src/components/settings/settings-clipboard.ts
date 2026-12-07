/** Copies settings values with a legacy fallback for browsers without Clipboard API permission. */
export async function copyTextToClipboard(value: string): Promise<boolean> {
  if (!value) {
    return false
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      // Fall through to the legacy textarea path when clipboard permission is denied.
    }
  }
  const textarea = document.createElement('textarea')
  try {
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    return Boolean(document.execCommand('copy'))
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}
