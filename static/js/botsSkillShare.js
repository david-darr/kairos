// Sharing one of a bot's skills (Designs/Know-how, "On a bot"; the `know_how` host feature): the skill's card with
// "Share with", what the sharing reached, and the bot asking to share. botsSectionSkills.js holds the state.
import { el } from './api.js';
import { loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';

export const SHARE_CSS = '/static/css/know-how.css';

const CHOICES = [['every', 'Every bot', 'All your bots get it now, and new ones too.'],
  ['library', 'Skill library only', 'Saved for later. No bot gets it yet.']];

const button = (label, gold, attrs = {}) => el('button', { type: 'button', class: `kh-share-btn rd-press${gold ? ' is-gold' : ''}`, text: label, ...attrs });

// view: {skill, botName, ask, result, choice, busy, error, reading}. on: {choose, share, cancel, approve, deny, read, library}.
export function shareCard(view, on) {
  loadBotsCss(SHARE_CSS);
  const { skill, botName, ask, result } = view;
  const learned = String(skill.source || '').startsWith('learned:');
  const parts = [];
  if (ask) parts.push(el('div', { class: 'kh-share-ask' }, [
    el('strong', {}, [icon('users', { size: 14 }), el('span', { text: `${botName} wants to share this` })]),
    el('span', { text: 'With every bot. Read it first if you like.' })]));
  if (skill.description) parts.push(el('p', { class: 'kh-share-what', text: skill.description }));
  parts.push(el('div', { class: 'kh-share-chips' }, [
    el('span', { text: learned ? `Learned by ${botName}` : view.origin }),
    el('span', {}, [icon('check', { size: 12 }), el('span', { text: 'On' })])]));
  const foot = [];
  if (result) {
    const reached = result.reaches !== 'library';
    parts.push(el('h3', { class: 'kh-share-title', text: 'Sharing' }), el('div', { class: 'kh-share-said', role: 'status' }, [
      el('span', { class: reached ? 'kh-share-tick' : 'kh-share-folder', 'aria-hidden': 'true' }, [icon(reached ? 'check' : 'folder', { size: 15 })]),
      el('div', {}, [el('span', { text: result.message }),
        reached ? null : el('div', { class: 'kh-share-again' }, [button('Every bot', true, { disabled: view.busy, onclick: () => on.share('every') }),
          button('Pick a bot', false, { onclick: on.library })])])]));
    foot.push(button('Open library', false, { onclick: on.library }));
  } else if (ask) {
    parts.push(el('div', {}, [button('Read the skill', false, { 'aria-expanded': String(!!view.reading), onclick: on.read })]));
    if (view.reading) parts.push(view.reading);
    foot.push(button('Don’t share', false, { disabled: view.busy, onclick: on.deny }), button('Share with every bot', true, { disabled: view.busy, onclick: on.approve }));
  } else {
    parts.push(el('h3', { class: 'kh-share-title', text: 'Share with' }), el('div', { class: 'kh-share-choices', role: 'radiogroup', 'aria-label': 'Share with' },
      CHOICES.map(([value, label, line]) => el('button', { type: 'button', role: 'radio', class: 'kh-share-choice', 'data-audience': value,
        'aria-checked': String(view.choice === value), tabindex: view.choice === value ? '0' : '-1', onclick: () => on.choose(value),
        onkeydown: event => { if (/^Arrow/.test(event.key)) { event.preventDefault(); on.choose(value === 'every' ? 'library' : 'every'); } } }, [
        el('i', { 'aria-hidden': 'true' }), el('span', {}, [el('span', { text: label }), el('small', { text: line })])]))));
    foot.push(button('Cancel', false, { onclick: on.cancel }), button('Share', true, { disabled: view.busy, onclick: () => on.share(view.choice) }));
  }
  if (view.error) parts.push(el('p', { class: 'kh-share-error', role: 'alert', text: view.error }));
  parts.push(el('div', { class: 'kh-share-foot' }, foot));
  return el('div', { class: 'kh-share' }, parts);
}
