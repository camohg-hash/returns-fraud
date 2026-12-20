import { useEffect } from 'react';
import type { RefObject } from 'react';
import { useToast } from './toast';

/**
 * UX-01: one shared way to show form errors.
 *  - the message is a pop-up in the fixed corner (errors stay until closed or fixed),
 *  - the message also appears next to the field it is about (or next to the submit button),
 *  - the first wrong field gets the focus and is marked as an alert (aria-invalid).
 * Call useFormErrors(formRef, errorText) in any form. When errorText becomes empty (or the person edits the
 * field) the marks and messages are removed again.
 */

const FIELD_HINTS: Array<{ words: RegExp; match: RegExp }> = [
  { words: /pass(word)?|do not match|breach|too common/i, match: /pass/i },
  { words: /e-?mail|address/i, match: /mail/i },
  { words: /user ?id|username|already taken|already exists/i, match: /user|id\b/i },
  { words: /domain|url/i, match: /domain|url/i },
  { words: /shop|merchant|store/i, match: /shop|merchant|store|name/i },
  { words: /name/i, match: /name/i },
  { words: /code|otp|6-digit/i, match: /code|otp|mfa/i },
  { words: /reason/i, match: /reason/i },
  { words: /price|amount|\$/i, match: /price|amount|value/i },
];

const MARK = 'data-form-error';

function fieldText(el: HTMLElement): string {
  const id = el.getAttribute('id') ?? '';
  const label = id ? el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent ?? '' : '';
  const wrapped = el.closest('label')?.textContent ?? '';
  return `${id} ${el.getAttribute('name') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''} ${label} ${wrapped}`;
}

export function clearFormErrors(form: HTMLElement): void {
  form.querySelectorAll(`[${MARK}]`).forEach((n) => n.remove());
  form.querySelectorAll('[aria-invalid="true"]').forEach((n) => {
    n.removeAttribute('aria-invalid');
    n.removeAttribute('aria-describedby');
    n.classList.remove('field-invalid');
  });
}

/** Marks the field the message is about (or the first empty/invalid field), puts the message next to it, focuses it. */
export function showFormError(form: HTMLElement, message: string): void {
  clearFormErrors(form);
  const fields = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea')).filter(
    (el) => !el.disabled && el.offsetParent !== null
  );
  let target: HTMLElement | undefined;
  for (const hint of FIELD_HINTS) {
    if (!hint.words.test(message)) continue;
    target = fields.find((f) => hint.match.test(fieldText(f)));
    if (target) break;
  }
  // No field named in the message: take the first field that is empty or fails its own rules.
  target = target ?? fields.find((f) => !f.checkValidity() || (f.required && !f.value));

  const note = document.createElement('p');
  note.setAttribute(MARK, 'true');
  note.setAttribute('role', 'alert');
  note.className = 'mt-1 text-xs text-red-300';
  note.textContent = message;
  note.id = `form-error-${Math.random().toString(36).slice(2, 8)}`;

  if (target) {
    target.setAttribute('aria-invalid', 'true');
    target.setAttribute('aria-describedby', note.id);
    target.classList.add('field-invalid');
    target.insertAdjacentElement('afterend', note);
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.focus({ preventScroll: true });
    const clearOnEdit = () => {
      clearFormErrors(form);
      target?.removeEventListener('input', clearOnEdit);
    };
    target.addEventListener('input', clearOnEdit);
  } else {
    // Show it right above the submit button so it is in sight of the person who just pressed it.
    const submit = form.querySelector<HTMLElement>('button[type=submit], input[type=submit]');
    (submit ?? form).insertAdjacentElement(submit ? 'beforebegin' : 'beforeend', note);
    note.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

// The form the person last submitted. An error that follows a submit is shown inside that form.
let lastSubmittedForm: HTMLFormElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'submit',
    (e) => {
      if (e.target instanceof HTMLFormElement) lastSubmittedForm = e.target;
    },
    true
  );
}

/**
 * Shows `error` as a pop-up and next to the field. `rootRef` is any element that contains the form(s) of this
 * screen; the error goes to the form that was just submitted (or just to the pop-up if it was not a form).
 */
export function useFormErrors(rootRef: RefObject<HTMLElement | null>, error: string | null | undefined): void {
  useToast(error, 'error');
  useEffect(() => {
    const root = rootRef.current;
    const form = lastSubmittedForm && root?.contains(lastSubmittedForm) && lastSubmittedForm.isConnected ? lastSubmittedForm : null;
    if (form) {
      if (error) showFormError(form, error);
      else clearFormErrors(form);
    }
  }, [rootRef, error]);
}
