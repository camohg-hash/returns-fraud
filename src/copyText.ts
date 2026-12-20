import { toast } from './toast';

/**
 * UX-02: one copy function for the whole app.
 * Tries the modern clipboard first (needs https or localhost), then an older method
 * that also works on plain http addresses. Always tells the person if it failed.
 */
export async function copyText(text: string, options: { silent?: boolean } = {}): Promise<boolean> {
  let ok = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    toast.error('Could not copy. Select the text and press Ctrl+C (or Cmd+C) instead.');
  } else if (!options.silent) {
    toast.success('Copied to clipboard');
  }
  return ok;
}
