// Consent picker (plan §4, decision #7): "Who is in this photo?" / "Who is
// named in this story?"
//
// Consent is recorded per PERSON, once per visit, and then attached to each
// photo they appear in. So the dialog shows people already added during this
// visit as tick boxes, plus a "+ Add a person" button. The add-person form
// (script to read aloud, name, how they agreed, guardian for a child) only
// opens when that button is tapped, as a full-screen sheet on top, so the
// list stays short and the form gets the whole screen. Consents are made
// offline with a UUID from the phone (like entries), so syncing twice can't
// duplicate one.
//
// Both use the native <dialog> element: showModal() traps focus inside, Esc
// (and Android's back gesture) closes the top one, and TalkBack announces
// it as a dialog, without any library.
import { h, field, showErrors } from './ui.js';
import { validateConsent } from './validate.js';

// Read aloud by the agent before taking the photo. The Pijin version is a
// DRAFT by Michael and must be checked by an SRCA staff member before use
// in the field (listed under "known issues" in the handoff).
const SCRIPT = {
  en: 'I work with Solomon Rise & Care. I would like to take a photo for our records. '
    + 'If you agree, we may also show it on our website or in our newsletter to supporters. '
    + 'You can say no. You can also change your mind later by telling any SRCA staff member. Is that OK?',
  pis: 'Mi waka wetem Solomon Rise & Care. Mi laek tekem foto fo olketa record blong mifala. '
    + 'Sapos yu agri, maet mifala putum long website o long newsletter fo olketa wea sapotim mifala. '
    + 'Yu save sei nomoa. Yu save chensim maen blong yu bihaen tu, taem yu talem eni staff blong SRCA. Hem oraet?',
};

const METHODS = { verbal: 'Said yes out loud', signed_paper: 'Signed a paper form', thumbprint: 'Thumbprint on a form' };

// visitConsents: consents already recorded this visit (shared across the
// photos of one form, and kept by "Add another here").
// Resolves with { consentIds, newConsents } or null if cancelled.
export function pickConsents({ title, visitConsents, selectedIds = [], userId }) {
  return new Promise((resolve) => {
    const selected = new Set(selectedIds);
    const added = [];
    let lang = 'en';

    const list = h('div', { class: 'stack' });
    const drawList = () => {
      const people = [...visitConsents, ...added];
      list.replaceChildren(
        people.length
          ? h('fieldset', {},
              h('legend', {}, 'People who already gave consent this visit'),
              people.map((c) => h('label', { class: 'choice' },
                h('input', {
                  type: 'checkbox', checked: selected.has(c.consent_id),
                  onchange: (e) => (e.target.checked ? selected.add(c.consent_id) : selected.delete(c.consent_id)),
                }),
                `${c.person_name}${c.is_minor ? ' (child, guardian: ' + c.guardian_name + ')' : ''}`)))
          : h('p', {}, 'Nobody has given consent yet this visit. Add each person in it.')
      );
    };

    const scriptText = h('p', { lang: 'en' }, SCRIPT.en);
    const langBtn = h('button', {
      type: 'button', class: 'srca-button srca-button--secondary', 'aria-pressed': 'false',
      onclick: () => {
        lang = lang === 'en' ? 'pis' : 'en';
        scriptText.textContent = SCRIPT[lang];
        // lang="pis" lets TalkBack pick the right pronunciation (plan §6).
        scriptText.setAttribute('lang', lang);
        langBtn.setAttribute('aria-pressed', String(lang === 'pis'));
        langBtn.textContent = lang === 'pis' ? 'Show in English' : 'Show in Pijin';
        draftNote.hidden = lang !== 'pis';
      },
    }, 'Show in Pijin');
    const draftNote = h('p', { class: 'srca-help', hidden: true }, 'Pijin text is a draft until SRCA staff check it.');

    const nameInput = h('input', { type: 'text', autocomplete: 'off', maxlength: 100 });
    const guardianInput = h('input', { type: 'text', autocomplete: 'off', maxlength: 100 });
    const guardianField = field({ id: 'c-guardian', label: 'Parent or guardian’s name', input: guardianInput });
    guardianField.hidden = true;
    const minorBox = h('input', { type: 'checkbox', onchange: (e) => { guardianField.hidden = !e.target.checked; } });
    const websiteBox = h('input', { type: 'checkbox' });
    const newsletterBox = h('input', { type: 'checkbox' });
    const methodRadios = Object.entries(METHODS).map(([value, label]) =>
      h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'c-method', value, id: value === 'verbal' ? 'c-method' : undefined }), label));

    const resetAddForm = () => {
      nameInput.value = ''; guardianInput.value = '';
      minorBox.checked = false; websiteBox.checked = false; newsletterBox.checked = false;
      guardianField.hidden = true;
      sheet.querySelectorAll('input[name=c-method]').forEach((r) => { r.checked = false; });
      showErrors(sheet, {});
    };

    const savePerson = () => {
      const consent = {
        consent_id: crypto.randomUUID(),
        user_id: userId,
        person_name: nameInput.value.trim(),
        method: sheet.querySelector('input[name=c-method]:checked')?.value,
        is_minor: minorBox.checked,
        guardian_name: minorBox.checked ? guardianInput.value.trim() : null,
        allow_website: websiteBox.checked,
        allow_newsletter: newsletterBox.checked,
        given_at: new Date().toISOString(),
        synced: false,
      };
      if (!showErrors(sheet, validateConsent(consent))) return;
      added.push(consent);
      // The new person comes back already ticked for this photo or story.
      selected.add(consent.consent_id);
      drawList();
      closeSheet();
      addStatus.textContent = `${consent.person_name} added and ticked.`;
    };

    // The add-person sheet: a second modal <dialog>, full screen, on top of
    // the picker. Focus goes to its heading on open and back to "+ Add a
    // person" on close (Save, Cancel, Esc or back).
    const sheet = h('dialog', { class: 'sheet', 'aria-labelledby': 'c-sheet-title' },
      h('h2', { id: 'c-sheet-title', tabindex: '-1' }, 'Add a person'),
      h('div', { class: 'script' }, h('p', { class: 'srca-help' }, 'Read this to them first:'), scriptText, draftNote, langBtn),
      field({ id: 'c-name', label: 'Their name', input: nameInput }),
      h('fieldset', { 'aria-describedby': 'c-method-error' }, h('legend', {}, 'How did they give consent?'), methodRadios, h('p', { class: 'srca-error', id: 'c-method-error' })),
      h('label', { class: 'choice' }, minorBox, 'Under 18?'),
      guardianField,
      h('label', { class: 'choice' }, websiteBox, 'OK to show on the SRCA website?'),
      h('label', { class: 'choice' }, newsletterBox, 'OK to use in the newsletter?'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'srca-button', onclick: savePerson }, 'Save person'),
        h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => closeSheet() }, 'Cancel')));
    sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });

    const addBtn = h('button', {
      type: 'button', class: 'srca-button srca-button--secondary', 'aria-haspopup': 'dialog',
      onclick: () => {
        resetAddForm();
        addStatus.textContent = '';
        dialog.append(sheet);
        sheet.showModal();
        sheet.scrollTop = 0;
        sheet.querySelector('h2').focus();
      },
    }, h('span', { 'aria-hidden': 'true' }, '+ '), 'Add a person');
    function closeSheet() {
      if (sheet.open) sheet.close();
      sheet.remove();
      addBtn.focus();
    }
    // Says who was just added, inside the dialog so TalkBack reads it
    // (the page's own live region is behind the modal).
    const addStatus = h('p', { class: 'srca-help', role: 'status' });

    const close = (result) => {
      dialog.close();
      dialog.remove();
      resolve(result);
    };

    const dialog = h('dialog', { 'aria-labelledby': 'consent-title' },
      h('h2', { id: 'consent-title', tabindex: '-1' }, title),
      list,
      addBtn,
      addStatus,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'srca-button', onclick: () => close({ consentIds: [...selected], newConsents: added.filter((c) => selected.has(c.consent_id)) }) }, 'Done'),
        h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => close(null) }, 'Cancel')));
    // Esc = cancel, same as the button. (With the sheet open, Esc reaches
    // the sheet only: it is the top dialog.)
    dialog.addEventListener('cancel', (e) => { if (e.target !== dialog) return; e.preventDefault(); close(null); });

    drawList();
    document.body.append(dialog);
    dialog.showModal();
  });
}
