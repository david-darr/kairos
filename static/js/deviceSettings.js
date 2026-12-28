// The settings each window keeps on its own device, for a change asked for in a chat (services/settings_catalog.py _device;
// host feature settings_from_chat). Each entry reads and sets the value through the same module its Settings page uses, so
// the page's own checks and effects apply. set() then get() says whether it took: a value the page would not keep is not
// reported as changed. The ids match the catalogue's (scripts/test_settings_catalog.py).
import { getAppearance, updateAppearance } from './appearance.js';
import { getLayout, saveLayout, tabStyle, setTabStyle } from './layout.js';
import { callSetting, setCallSetting, callChoice, setCallChoice } from './callSettings.js';
import { getPref, setPref, applyBotsPrefs } from './botsPrefs.js';
import { prefs as noticePrefs, savePrefs as saveNoticePrefs, EXTRA_DEFAULTS } from './botNotifications.js';

const look = key => ({ get: () => getAppearance()[key], set: value => updateAppearance({ [key]: value }) });
const dial = key => ({ get: () => Math.round(getAppearance()[key] * 100), set: value => updateAppearance({ [key]: value / 100 }) });
const layout = key => ({ get: () => getLayout()[key], set: value => saveLayout({ ...getLayout(), [key]: value }) });
const call = name => ({ get: () => callSetting(name), set: value => setCallSetting(name, value) });
const choice = name => ({ get: () => callChoice(name), set: value => setCallChoice(name, value) });
const bots = name => ({ get: () => getPref(name), set: value => { setPref(name, value); applyBotsPrefs(); } });
const botsSwitch = name => ({ get: () => getPref(name) === 'true', set: value => { setPref(name, String(value)); applyBotsPrefs(); } });
const notice = key => ({ get: () => ({ ...EXTRA_DEFAULTS, ...noticePrefs() })[key], set: value => saveNoticePrefs({ [key]: value }) });

export const DEVICE_SETTINGS = {
  'look.mode': look('mode'), 'look.color': look('color'), 'look.chatStyle': look('chatStyle'), 'look.chatMessages': look('chatMessages'),
  'look.kip': look('kip'), 'look.halftone': look('halftone'), 'look.backgroundEffect': look('backgroundEffect'),
  'look.homeScene': look('homeScene'), 'look.artLook': look('artLook'), 'look.artPanels': dial('artPanels'), 'look.motion': look('motion'),
  'look.tint': dial('tint'), 'look.distortion': dial('distortion'), 'look.swirl': dial('swirl'), 'look.grainMixer': dial('grainMixer'),
  'look.grainOverlay': dial('grainOverlay'), 'look.glassWallpaper': look('glassWallpaper'), 'look.glassDesktop': look('glassDesktop'),
  'look.glassStrength': dial('glassStrength'), 'look.glassDither': dial('glassDither'), 'look.glassWindow': dial('glassWindow'),
  'look.solidChrome': look('solidChrome'),
  'layout.tabStyle': { get: tabStyle, set: setTabStyle }, 'layout.hiddenTabs': layout('hiddenTabs'), 'layout.pinned': layout('pinned'),
  'layout.hiddenHome': layout('hiddenHome'),
  'call.onTop': call('onTop'), 'call.bubbles': call('bubbles'), 'call.captions': call('captions'), 'call.transcript': call('transcript'),
  'call.captionSize': choice('captionSize'), 'call.keepDays': choice('keepDays'),
  'bots.interface': bots('interface'), 'bots.sendKey': bots('sendKey'), 'bots.width': bots('width'), 'bots.font': bots('font'),
  'bots.bubbles': botsSwitch('bubbles'), 'bots.tools': botsSwitch('tools'), 'bots.threads': botsSwitch('threads'),
  'bots.runCard': botsSwitch('runCard'), 'bots.pins': botsSwitch('pins'), 'bots.universalPins': botsSwitch('universalPins'),
  'notify.enabled': notice('enabled'), 'notify.needs_you': notice('needs_you'), 'notify.results': notice('results'),
  'notify.completions': notice('completions'), 'notify.failures': notice('failures'),
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Changes one and says what it held before. Throws when this window would not keep the value; then nothing has changed.
export function changeDeviceSetting(id, value) {
  const setting = Object.hasOwn(DEVICE_SETTINGS, id) ? DEVICE_SETTINGS[id] : null;
  if (!setting) throw new Error('This window does not have that setting.');
  const before = setting.get();
  setting.set(value);
  if (!same(setting.get(), value)) {
    setting.set(before);
    throw new Error('Kairos did not accept that value.');
  }
  return before;
}

// Undo: only while it still holds what the chat wrote.
export function undoDeviceSetting(id, wrote, before) {
  const setting = Object.hasOwn(DEVICE_SETTINGS, id) ? DEVICE_SETTINGS[id] : null;
  if (!setting || !same(setting.get(), wrote)) throw new Error('It was changed again since, so it was left as it is.');
  setting.set(before);
}

// This window's own name for the server, so only the device that changed something offers to undo it.
const DEVICE_KEY = 'kairos:setting-device';
let device = '';
export function thisDevice() {
  if (device) return device;
  try { device = localStorage.getItem(DEVICE_KEY) || ''; } catch { /* this page only */ }
  if (device.length < 8) {
    device = [...crypto.getRandomValues(new Uint8Array(12))].map(n => n.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(DEVICE_KEY, device); } catch { /* this page only */ }
  }
  return device;
}
