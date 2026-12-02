export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Support local network HTTP pages where Clipboard API is unavailable.
    const previousFocus = document.activeElement
    const input = document.createElement('textarea')
    input.value = text
    input.readOnly = true
    input.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    document.body.appendChild(input)
    try {
      input.focus({ preventScroll: true })
      input.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      input.remove()
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
    }
  }
}
