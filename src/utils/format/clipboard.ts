/**
 * Clipboard utilities for Zotero Cover Grid
 * Supports modern Web Clipboard API, Firefox/Gecko XPCOM, and DOM textarea fallback
 */

/**
 * Robust cross-environment clipboard writer
 */
export async function copyTextToClipboard(text: string, win?: any): Promise<boolean> {
  const targetWin = win || (typeof window !== 'undefined' ? window : (globalThis as any).Zotero?.getMainWindow?.());
  // 1. Try modern navigator.clipboard
  try {
    if (targetWin?.navigator?.clipboard?.writeText) {
      await targetWin.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}

  // 2. Try Gecko XPCOM clipboard helper
  try {
    const Cc =
      targetWin?.Cc ||
      targetWin?.Components?.classes ||
      (globalThis as any).Cc ||
      (globalThis as any).Components?.classes;
    const Ci =
      targetWin?.Ci ||
      targetWin?.Components?.interfaces ||
      (globalThis as any).Ci ||
      (globalThis as any).Components?.interfaces;
    if (Cc && Ci) {
      const helper = Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper);
      helper.copyString(text);
      return true;
    }
  } catch {}

  // 3. Fallback: textarea execCommand (XUL/XHTML-safe)
  try {
    const doc = targetWin?.document || (typeof document !== 'undefined' ? document : null);
    const mountTarget = doc?.body || doc?.documentElement;
    if (doc && mountTarget) {
      const textarea = (
        typeof doc.createElementNS === 'function'
          ? doc.createElementNS('http://www.w3.org/1999/xhtml', 'textarea')
          : doc.createElement('textarea')
      ) as HTMLTextAreaElement;
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      mountTarget.appendChild(textarea);
      try {
        textarea.select();
        const copied = doc.execCommand('copy');
        return Boolean(copied);
      } finally {
        textarea.remove();
      }
    }
  } catch {}

  return false;
}
