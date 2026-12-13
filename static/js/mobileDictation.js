import { createRecorder, transcribeBlob, getSpeechStatus, isRecordingSupported } from './voiceInput.js';
import { toast } from './api.js';
import { mobileOn, phone, button } from './mobileShared.js';
import { mountMobileVoiceRow } from './mobileVoiceRow.js';

// Forge had no Open Mic session. Reuse Kairos's dictation engine without
// inventing a second voice conversation protocol for it.
// 2026-11-30: the button is on a desktop too (David's ask: Dictate right beside Send). `before` is the Send button: on a desktop the
// microphone sits immediately to its left, and on a phone it stays where it was, at the end of the footer.
export function mountMobileDictation(composer, input, footer, before = null) {
  let recorder = null, disposed = false, working = false;
  const mic = button('Mic', async () => {
    if (working || disposed || input.disabled || input.readOnly) return;
    working = true; mic.disabled = true;
    try {
      if (recorder) {
        const active = recorder; recorder = null; mic.classList.remove('recording'); mic.classList.add('busy');
        const blob = await active.stop(); const text = blob ? await transcribeBlob(blob) : '';
        if (!disposed && text) { input.value += `${input.value ? ' ' : ''}${text}`; input.dispatchEvent(new Event('input')); input.focus(); }
      } else {
        const status = await getSpeechStatus();
        if (disposed) return;
        if (!status?.engine_available || !status.active_model) throw new Error('Set up speech recognition in Settings > Models and voice > Speech and voice.');
        const active = createRecorder({ onLevel: level => mic.style.setProperty('--mic-level', String(level)) });
        await active.start();
        if (disposed) { active.cancel(); return; }
        recorder = active; mic.classList.add('recording'); paint();
      }
    } catch (error) { if (!disposed) toast(error.message, 'error'); }
    finally { working = false; mic.disabled = input.disabled || input.readOnly; mic.classList.remove('busy'); paint(); }
  }, 'ms-forge-mic rd-press');
  // What a press does next, said to a screen reader and in the tooltip; aria-pressed is the recording state.
  const paint = () => {
    const on = mic.classList.contains('recording');
    mic.setAttribute('aria-label', on ? 'Stop dictation' : 'Dictate a message'); mic.title = on ? 'Stop dictation' : 'Dictate'; mic.setAttribute('aria-pressed', String(on));
  };
  paint();
  mic.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>';
  const cancel = () => { recorder?.cancel(); recorder = null; mic.classList.remove('recording'); paint(); };
  mic.addEventListener('kairos:cancel-dictation', cancel);
  const unused = document.createElement('button');
  footer.append(mic);
  const voice = mountMobileVoiceRow(composer, mic, unused);
  // Where the button sits: before Send on a desktop, at the end of the footer on a phone.
  let beforeSend = false;  // moved in front of Send, so a phone gets it back at the end of the footer and is otherwise left alone
  const place = () => { if (!mobileOn() && before?.parentNode) { if (mic.nextSibling !== before) before.parentNode.insertBefore(mic, before); beforeSend = true; } else if (beforeSend) { if (mic.parentNode !== footer || footer.lastElementChild !== mic) footer.append(mic); beforeSend = false; } };
  const gate = () => { mic.hidden = !isRecordingSupported(); mic.disabled = working || input.disabled || input.readOnly; place(); };
  const stateObserver = new MutationObserver(gate); stateObserver.observe(input, { attributes: true, attributeFilter: ['disabled', 'readonly'] });
  phone.addEventListener('change', gate); document.addEventListener('kairos:appearance', gate); gate();
  return () => { disposed = true; stateObserver.disconnect(); cancel(); voice(); mic.remove(); phone.removeEventListener('change', gate); document.removeEventListener('kairos:appearance', gate); };
}
