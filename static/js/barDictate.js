// Dictate on a prompt bar (chatComposerBar.js) that sends no chat of its own: New bot's sentence and Automations' "Say what
// should happen". Kairos's own recorder and speech model (voiceInput.js), as in Chats: click to talk, click again to stop,
// and the words are added to what is in the field. The browser's own speech recognition does not work in the desktop app.
// scripts/test_bar_dictate.cjs
import { createRecorder, transcribeBlob, getSpeechStatus, isRecordingSupported } from './voiceInput.js';
import { toast } from './api.js';

// Returns what the page calls when it goes or folds the bar away: the microphone goes off, also when it was still starting.
// The button works again after that.
export function attachBarDictate(mic, input) {
  let recorder = null, working = false, run = 0;   // `run`: a stop ends the press that was going on
  const paint = busy => {
    const on = !!recorder;
    mic.classList.toggle('recording', on); mic.classList.toggle('busy', !!busy); mic.disabled = !!busy;
    mic.setAttribute('aria-pressed', String(on));
    mic.setAttribute('aria-label', on ? 'Stop dictation' : 'Dictate a message'); mic.title = busy ? 'Transcribing…' : on ? 'Stop dictation' : 'Dictate';
  };
  mic.hidden = !isRecordingSupported();
  mic.addEventListener('click', async () => {
    if (working) return;   // one press at a time: never a second microphone
    const mine = run, gone = () => mine !== run;
    working = true;
    try {
      if (recorder) {
        const active = recorder; recorder = null; paint(true);
        const blob = await active.stop(), text = blob ? await transcribeBlob(blob) : '';
        if (!gone() && text) { input.value += `${input.value ? ' ' : ''}${text}`; input.dispatchEvent(new Event('input')); input.focus(); }
        return;
      }
      const speech = await getSpeechStatus();
      if (gone()) return;
      if (!speech?.engine_available || !speech.active_model) throw new Error('Set up speech recognition in Settings > Models and voice > Speech and voice.');
      const active = createRecorder();
      await active.start();
      if (gone()) { active.cancel(); return; }
      recorder = active;
    } catch (error) { if (!gone()) toast(error?.message || 'Dictation did not work.', 'error'); }
    finally { if (!gone()) { working = false; paint(false); } }
  });
  return () => { run++; recorder?.cancel(); recorder = null; working = false; paint(false); };
}
