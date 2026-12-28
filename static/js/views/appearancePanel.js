import { el } from '../api.js';
import { PICTURE_EFFECTS, ART_LOOKS, OWN_ART } from '../backgroundEffectPreferences.js';
import { ART_CATALOG, ART_CATEGORIES } from '../artCatalog.js';
import { mountArt, DEFAULT_ART_PIECE } from '../artPlayer.js';
import { mountBackgroundEffect } from '../backgroundEffects.js';
import { group, row, toggle, staggerEntrance } from '../settingsKit.js';
import { fieldFeatureOn } from '../fieldFeatures.js';
import { SCENES, ROTATE_ID, ROTATE_MS } from '../homeScenes.js';
import { kipChoices } from '../kipPicker.js';
import { getAppearance, updateAppearance, setAppearanceImage, removeAppearanceImage,
  resetAppearance, setAppearancePreview, halftoneSource, GLASS_WALLPAPERS, canSeeThroughWindow, setHalftoneImage, removeHalftoneImage, setHalftoneFocus,
  setAppearanceArt, removeAppearanceArt, ownArtSource, halftoneIsCustom } from '../appearance.js';

// The three halftone slots (Build spec, 2026-10-08): Home's banner and the
// chat's two scenes. Each is optional - an empty slot keeps the Kairos picture.
const HALFTONE_SLOTS = [
  ['home', 'Home', "Your dashboard's banner."],
  ['figure', 'New chat', 'The chat scene before any messages.'],
  ['sky', 'Conversation', 'The chat scene once a chat has messages.'],
];

export function renderAppearancePanel(content, _status, page) {
  const root = el('section', { class: 'appearance-panel' });
  const status = el('p', { class: 'appearance-status meta', role: 'status', 'aria-live': 'polite' });
  const preview = el('canvas', { width: '640', height: '280', 'aria-hidden': 'true' });
  const previewScene = el('div', { class: 'appearance-preview-scene', 'aria-hidden': 'true' });
  let previewSceneKey = '', stopPreviewScene = null;
  const previewFrame = el('div', { class: 'appearance-preview' }, [preview, previewScene,
    el('div', { class: 'appearance-preview-copy' }, [el('span', { text: 'KAIROS' }), el('strong', { text: 'Not more time. The right time.' })]),
    el('span', { class: 'appearance-preview-badge', text: 'Live preview' }),
  ]);
  const modeButtons = new Map();
  const modes = el('div', { class: 'appearance-modes', role: 'group', 'aria-label': 'Background style' });
  for (const [mode, title, subtitle] of [['night', 'Night', 'Warm and dark'], ['default', 'Kairos', 'Parchment & bistre'], ['color', 'Color', 'A clean canvas'], ['image', 'Image', 'Your perspective'], ['shader', 'Flow', 'Color in motion'], ['glass', 'Liquid glass', 'A see-through window'], ['animated', 'Animated', 'Art sets the colours']]) {
    const button = el('button', { type: 'button', class: 'appearance-mode', 'data-mode': mode, onclick: () => {
      updateAppearance({ mode }); sync();
    } }, [el('span', { class: `appearance-mode-art art-${mode}`, 'aria-hidden': 'true' }), el('strong', { text: title }), el('span', { text: subtitle })]);
    modeButtons.set(mode, button); modes.append(button);
  }
  // Chat style (David's ask 2026-09-25): Terminal reads like a terminal
  // harness - monospace, prompt lines instead of bubbles. Also /terminal.
  const styleButtons = new Map();
  const chatStyles = el('div', { class: 'appearance-chat-styles', role: 'group', 'aria-label': 'Chat style' });
  for (const [style, title, subtitle] of [['standard', 'Standard', 'Bubbles and prose'], ['terminal', 'Terminal', 'Monospace prompt lines']]) {
    const button = el('button', { type: 'button', class: 'appearance-chat-style', 'data-chat-style': style, onclick: () => {
      updateAppearance({ chatStyle: style }); sync();
    } }, [el('span', { class: `appearance-chat-art art-${style}`, 'aria-hidden': 'true', text: style === 'terminal' ? '❯ _' : 'Aa' }),
      el('strong', { text: title }), el('span', { text: subtitle })]);
    styleButtons.set(style, button); chatStyles.append(button);
  }
  // Kip style (David, 2026-10-25): flat, halftone, pixel or hidden.
  const kip = kipChoices();
  kip.node.id = 'appearance-kip';
  const mascotSection = el('div', { class: 'appearance-mascot-setting' }, [
    group({}, [row({ title: 'Kip', description: 'Kip, the Kairos mascot, on Home, in the chat while it works, on empty pages and in calls. Hidden shows the plain markers. Bots keep their faces.', below: kip.node, stack: true })]),
  ]);
  // Chat messages (desktop redesign): plain text on the backdrop, or cards.
  const messageButtons = new Map();
  const chatMessages = el('div', { class: 'appearance-chat-styles appearance-chat-messages', role: 'group', 'aria-label': 'Chat messages' });
  for (const [value, title, subtitle] of [['plain', 'Plain', 'Text on the backdrop'], ['cards', 'Cards', 'Each message in a card']]) {
    const button = el('button', { type: 'button', class: 'appearance-chat-style', 'data-chat-messages': value, onclick: () => {
      updateAppearance({ chatMessages: value }); sync();
    } }, [el('span', { class: `appearance-chat-art art-${value}`, 'aria-hidden': 'true', text: value === 'plain' ? '| Aa' : '[ Aa ]' }),
      el('strong', { text: title }), el('span', { text: subtitle })]);
    messageButtons.set(value, button); chatMessages.append(button);
  }
  const chatStyleSection = el('section', { class: 'appearance-chat-style-setting' }, [
    el('h3', { text: 'Chat messages' }), chatMessages,
    el('p', { class: 'meta', text: 'How messages sit in a desktop chat.' }),
    el('h3', { text: 'Chat style' }), chatStyles,
    el('p', { class: 'meta', text: 'Terminal changes how chats look, not what Kairos can do. Type /terminal in a chat to switch.' }),
  ]);
  const color = el('input', { type: 'color', id: 'appearance-color', 'aria-label': 'Custom base color' });
  const hex = el('span', { class: 'appearance-color-value' });
  const swatches = el('div', { class: 'appearance-swatches', role: 'group', 'aria-label': 'Base colors' });
  for (const [name, value] of [['Parchment', '#f3eadb'], ['Linen', '#e9e4da'], ['Stone', '#a7aca5'], ['Clay', '#533c32'], ['Plum', '#3c2943'], ['Ocean', '#233447'], ['Forest', '#23302e'], ['Graphite', '#202127'], ['Espresso', '#18130f']]) {
    swatches.append(el('button', { type: 'button', title: name, 'aria-label': name, 'data-color': value,
      style: `--swatch:${value}`, onclick: () => { updateAppearance({ color: value }); sync(); } }));
  }
  color.addEventListener('input', () => { updateAppearance({ color: color.value }); sync(); });
  const palette = el('div', { class: 'appearance-palette' }, [
    el('label', { for: 'appearance-color', class: 'title', text: 'Base color' }),
    el('div', { class: 'appearance-color-row' }, [swatches, color, hex]),
    el('p', { class: 'meta', text: 'Your sidebar follows in a slightly darker shade.' }),
  ]);

  // Halftone (David, 2026-10-07): Kairos and Color only; Image and Shader
  // have their own background.
  const halftone = toggle({ label: 'Halftone backgrounds', onChange: (on) => { updateAppearance({ halftone: on }); sync(); } });
  halftone.id = 'appearance-halftone';
  // Custom halftone pictures (Build spec, 2026-10-08): one optional picture
  // per slot, stored device-local the same way as the Image background.
  // Clicking the thumbnail sets where it's anchored when cropped to the card.
  function halftoneCard(slot, title, description) {
    const thumb = el('img', { class: 'appearance-halftone-thumb', alt: '' });
    const focusBtn = el('button', { type: 'button', class: 'appearance-halftone-thumb-btn', 'aria-label': `Set the focus point for ${title}` }, [thumb]);
    focusBtn.addEventListener('click', (event) => {
      const box = focusBtn.getBoundingClientRect();
      const keyboard = !event.detail && !event.clientX && !event.clientY;
      setHalftoneFocus(slot, keyboard ? .5 : (event.clientX - box.left) / box.width, keyboard ? .5 : (event.clientY - box.top) / box.height);
      sync();
    });
    focusBtn.addEventListener('keydown', event => {
      const delta = { ArrowLeft: [-.05, 0], ArrowRight: [.05, 0], ArrowUp: [0, -.05], ArrowDown: [0, .05] }[event.key];
      if (!delta) return;
      event.preventDefault();
      const info = getAppearance().halftoneSlots[slot];
      setHalftoneFocus(slot, Math.max(0, Math.min(1, info.focusX + delta[0])), Math.max(0, Math.min(1, info.focusY + delta[1])));
      sync();
    });
    const upload = el('input', { type: 'file', id: `appearance-halftone-${slot}`, accept: 'image/png,image/jpeg,image/webp' });
    const uploadLabel = el('label', { for: upload.id, class: 'btn quiet', text: 'Replace' });
    const reset = el('button', { type: 'button', class: 'btn quiet', text: 'Reset', onclick: async () => {
      try { await removeHalftoneImage(slot); sync(); } catch { status.textContent = 'Picture could not be removed. Try again.'; }
    } });
    upload.addEventListener('change', async () => {
      const file = upload.files[0]; if (!file) return;
      upload.disabled = true; status.textContent = 'Preparing your picture…';
      try { await setHalftoneImage(slot, file); sync(); }
      catch (error) { status.textContent = error.message; }
      finally { upload.disabled = false; upload.value = ''; }
    });
    const card = el('div', { class: 'appearance-halftone-card' }, [
      focusBtn,
      el('div', { class: 'appearance-halftone-card-body' }, [
        el('strong', { text: title }), el('p', { class: 'meta', text: description }),
        el('div', { class: 'appearance-halftone-card-actions' }, [
          el('span', { class: 'appearance-halftone-replace' }, [uploadLabel, upload]), reset,
        ]),
      ]),
    ]);
    return { card, thumb, reset };
  }
  const halftoneCards = Object.fromEntries(HALFTONE_SLOTS.map(([slot, title, description]) => [slot, halftoneCard(slot, title, description)]));
  // Home scene (2.4.0, host feature home_scenes): the built-in Home figure, one of four paintings, or Rotate.
  const sceneButtons = new Map();
  const sceneNote = el('p', { class: 'meta appearance-scenes-note', role: 'status' });
  const scenePicker = el('div', { class: 'appearance-scenes', hidden: true }, [
    el('h3', { text: 'Home scene' }),
    el('div', { class: 'appearance-scene-grid', role: 'radiogroup', 'aria-label': 'Home scene' },
      [...SCENES.map((scene) => [scene.id, scene.title, scene.src]), [ROTATE_ID, 'Rotate', '']].map(([id, title, src]) => {
        const button = el('button', { type: 'button', class: `appearance-scene${id === ROTATE_ID ? ' is-rotate' : ''}`, role: 'radio', 'aria-checked': 'false',
          'data-scene': id, onclick: () => { updateAppearance({ homeScene: id }); sync(); } }, [
          src ? el('img', { class: 'appearance-scene-thumb', src, alt: '', loading: 'lazy' })
            : el('span', { class: 'appearance-scene-thumb appearance-scene-cycle', 'aria-hidden': 'true' }, [el('span'), el('span'), el('span'), el('span')]),
          el('span', { class: 'appearance-scene-name', text: title }),
        ]);
        sceneButtons.set(id, button); return button;
      })),
    sceneNote,
  ]);
  fieldFeatureOn('home_scenes').then((on) => { scenePicker.hidden = !on; }).catch(() => {});
  const halftoneSection = el('div', { class: 'appearance-halftone-setting' }, [
    scenePicker,
    group({}, [row({ title: 'Halftone backgrounds', description: "Home's card and the chat's figure and sky, drawn with your chosen background effect.", control: halftone })]),
    el('div', { class: 'appearance-halftone-grid' }, HALFTONE_SLOTS.map(([slot]) => halftoneCards[slot].card)),
    el('p', { class: 'meta', text: 'Replace any scene with your own picture. PNG, JPEG or WebP · Up to 12 MB · Stored only on this device.' }),
  ]);

  const effectChoices = new Map();
  const effectGrid = el('div', { class: 'appearance-effects-grid' });
  const effectTitles = ['Dithered', 'Halftone dots', 'ASCII', 'Numbers', 'Binary'];
  for (const [index, effect] of PICTURE_EFFECTS.entries()) {
    const input = el('input', { type: 'radio', name: 'background-effect', value: effect,
      id: `appearance-effect-${effect}` });
    const thumb = el('span', { class: 'appearance-effect-thumb', 'aria-hidden': 'true' });
    input.addEventListener('change', () => { if (input.checked) { updateAppearance({ backgroundEffect: effect }); sync(); } });
    effectChoices.set(effect, { input, thumb });
    effectGrid.append(el('label', { class: 'appearance-effect-choice', for: input.id }, [
      thumb, el('span', { class: 'appearance-effect-label' }, [input, el('span', { text: effectTitles[index] })]),
    ]));
  }
  // Animated (David, 2026-10-28): a background style of its own. Any of ASCII Magic's pieces, shown
  // unchanged behind the app, with the theme taken from its colours (appearance.js refreshArtColors).
  // The list is every piece under its category, narrowed by the search above it.
  const ownOption = el('option', { value: OWN_ART, text: 'Your own animation' });
  const piece = el('select', { id: 'appearance-art-piece', size: '9', 'aria-label': 'Art' });
  const pieceSearch = el('input', { type: 'search', id: 'appearance-art-search', placeholder: `Search ${ART_CATALOG.length} pieces`, 'aria-label': 'Search art', autocomplete: 'off' });
  const fillPieces = () => {
    const query = pieceSearch.value.trim().toLowerCase(), current = getAppearance().animatedPiece;
    const groups = ART_CATEGORIES.map(([id, title]) => {
      const options = ART_CATALOG.filter(([slug, name, category]) => category === id && (!query || `${name} ${title} ${slug}`.toLowerCase().includes(query)))
        .map(([value, text]) => el('option', { value, text }));
      return options.length ? el('optgroup', { label: title }, options) : null;
    }).filter(Boolean);
    piece.replaceChildren(el('optgroup', { label: 'Yours' }, [ownOption]), ...groups);
    piece.value = current;
  };
  pieceSearch.addEventListener('input', fillPieces);
  piece.addEventListener('change', () => { updateAppearance({ animatedPiece: piece.value }); sync(); });
  const pieceRow = el('div', { class: 'appearance-art-picker' }, [el('label', { for: pieceSearch.id, text: 'Art' }), pieceSearch, piece]);
  const artUpload = el('input', { type: 'file', id: 'appearance-art-file', accept: 'image/gif,image/webp,image/png,image/apng,video/mp4,video/webm' });
  const artLabel = el('label', { for: artUpload.id, class: 'appearance-upload', text: 'Choose your own animation' });
  const artRemove = el('button', { type: 'button', class: 'btn quiet', text: 'Remove', onclick: async () => {
    try { await removeAppearanceArt(); sync(); } catch { status.textContent = 'Your animation could not be removed. Try again.'; }
  } });
  artUpload.addEventListener('change', async () => {
    const file = artUpload.files[0]; if (!file) return;
    artUpload.disabled = true; status.textContent = 'Preparing your animation…';
    try { await setAppearanceArt(file); sync(); }
    catch (error) { status.textContent = error.message; }
    finally { artUpload.disabled = false; artUpload.value = ''; }
  });
  // The ASCII Magic player's own looks: the piece as made, or redrawn in other characters.
  const lookButtons = new Map();
  const looks = el('div', { class: 'appearance-art-looks', role: 'group', 'aria-label': 'Look' });
  for (const [id, title] of ART_LOOKS) {
    const thumb = el('span', { class: 'appearance-art-look-thumb', 'aria-hidden': 'true' });
    const button = el('button', { type: 'button', class: 'appearance-art-look', 'data-look': id, onclick: () => { updateAppearance({ artLook: id }); sync(); } },
      [thumb, el('span', { text: title })]);
    lookButtons.set(id, { button, thumb }); looks.append(button);
  }
  const lookRow = el('div', { class: 'appearance-effect-control appearance-look-row' }, [el('span', { text: 'Look' }), looks]);
  let lookPreviewKey = '', lookPreviewStops = [];
  const density = el('input', { type: 'range', min: '3', max: '24', step: '1', id: 'appearance-effect-density' });
  const densityValue = el('output', { for: density.id });
  const densityRow = el('label', { class: 'appearance-effect-control', for: density.id }, [el('span', { text: 'Density (cell size)' }), density, densityValue]);
  const tint = el('select', { id: 'appearance-effect-tint' }, [
    el('option', { value: 'original', text: 'Original palette' }),
    el('option', { value: 'theme', text: 'Theme accent' }), el('option', { value: 'picture', text: 'Picture colours' }),
  ]);
  function saveEffect(patch) {
    const a = getAppearance(), key = a.backgroundEffect;
    updateAppearance({ effectOptions: { ...a.effectOptions, [key]: { ...a.effectOptions[key], ...patch } } }); sync();
  }
  density.addEventListener('input', () => saveEffect({ density: Number(density.value) }));
  tint.addEventListener('change', () => saveEffect({ tint: tint.value }));
  const effectMotion = toggle({ label: 'Animate effect', onChange: motion => saveEffect({ motion }) });
  const effectSection = el('fieldset', { class: 'appearance-effect-section', 'aria-describedby': 'appearance-effect-note' }, [
    el('legend', { text: 'Background effect' }), effectGrid,
    densityRow,
    el('label', { class: 'appearance-effect-control', for: tint.id }, [el('span', { text: 'Tint' }), tint]),
    group({}, [row({ title: 'Animate effect', description: 'Motion pauses when hidden. Reduced motion shows a still frame.', control: effectMotion })]),
    el('p', { class: 'meta', id: 'appearance-effect-note', text: 'Options are saved separately for each effect on this device. Smaller cells show more detail. Original palette preserves the existing dithered look. Dithered motion controls scene transitions. Halftone dots stay still.' }),
  ]);
  const saveArt = patch => {
    const a = getAppearance();
    updateAppearance({ effectOptions: { ...a.effectOptions, animated: { ...a.effectOptions.animated, ...patch } } }); sync();
  };
  const artMotion = toggle({ label: 'Animate art', onChange: motion => saveArt({ motion }) });
  const artPanels = el('input', { type: 'range', min: '0', max: '100', step: '1', id: 'appearance-artPanels' });
  const artPanelsValue = el('output', { for: artPanels.id });
  artPanels.addEventListener('input', () => { updateAppearance({ artPanels: Number(artPanels.value) / 100 }); sync(); });
  const artUploadRow = el('div', { class: 'appearance-upload-row' }, [artLabel, artUpload, artRemove]);
  const artOptions = el('div', { class: 'appearance-art-options' }, [
    el('h3', { class: 'rd-appearance-label', text: 'Animated' }),
    pieceRow, artUploadRow,
    el('p', { class: 'meta', text: 'GIF, animated WebP or PNG, MP4 or WebM · Up to 12 MB · Stored only on this device. It plays as it is.' }),
    lookRow,
    el('label', { class: 'appearance-effect-control', for: artPanels.id }, [el('span', { text: 'Show art through panels' }), artPanels, artPanelsValue]),
    group({}, [row({ title: 'Animate art', description: 'Motion pauses when hidden. Reduced motion shows a still frame.', control: artMotion })]),
    el('p', { class: 'meta', text: 'Each piece is shown whole and unchanged, as on ascii-magic.com. The app takes its colours from it: its background becomes yours, and its brightest colour your accent.' }),
    el('p', { class: 'meta appearance-effect-credit' }, [el('span', { text: 'Credits: Animated art by ' }),
      el('a', { href: 'https://github.com/kailashsr38/ascii-magic-art', target: '_blank', rel: 'noopener noreferrer', text: 'ASCII Magic' }),
      el('span', { text: ' (MIT).' })]),
  ]);
  let effectPreviewSource = '', effectPreviewStops = [];

  const controls = new Map();
  function dial(key, title, description) {
    const output = el('output', { for: `appearance-${key}` });
    const input = el('input', { type: 'range', id: `appearance-${key}`, min: '0', max: '100', step: '1', 'aria-label': title });
    const knob = el('div', { class: 'appearance-knob' }, [el('span', { 'aria-hidden': 'true' }), input]);
    input.addEventListener('input', () => { updateAppearance({ [key]: Number(input.value) / 100 }); sync(); });
    let drag = null;
    input.addEventListener('pointerdown', event => {
      if (key === 'tint') return;
      if (event.button !== 0) return;
      event.preventDefault(); input.focus(); input.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, y: event.clientY, value: Number(input.value) };
    });
    input.addEventListener('pointermove', event => {
      if (!drag) return;
      input.value = String(Math.max(0, Math.min(100, drag.value + (event.clientX - drag.x) * .6 + (drag.y - event.clientY) * .6)));
      input.dispatchEvent(new Event('input'));
    });
    input.addEventListener('pointerup', () => { drag = null; });
    input.addEventListener('lostpointercapture', () => { drag = null; });
    input.addEventListener('pointercancel', () => { drag = null; });
    const card = el('div', { class: 'appearance-dial' }, [knob,
      el('div', {}, [el('label', { for: input.id, text: title }), el('p', { text: description })]), output]);
    controls.set(key, { input, output, knob });
    return card;
  }
  const upload = el('input', { type: 'file', id: 'appearance-image', accept: 'image/png,image/jpeg,image/webp' });
  const imageLabel = el('label', { for: upload.id, class: 'appearance-upload', text: 'Choose an image' });
  const remove = el('button', { type: 'button', class: 'btn quiet', text: 'Remove image', onclick: async () => {
    try { await removeAppearanceImage(); sync(); } catch { status.textContent = 'Image could not be removed. Try again.'; }
  } });
  upload.addEventListener('change', async () => {
    const file = upload.files[0]; if (!file) return;
    upload.disabled = true; status.textContent = 'Preparing your image…';
    try { await setAppearanceImage(file); sync(); }
    catch (error) { status.textContent = error.message; }
    finally { upload.disabled = false; upload.value = ''; }
  });
  const imageOptions = el('div', { class: 'appearance-image-options' }, [
    el('div', { class: 'appearance-upload-row' }, [imageLabel, upload, remove]),
    el('p', { class: 'meta', text: 'PNG, JPEG or WebP · Up to 12 MB · Stored only on this device' }),
    dial('tint', 'Tint', 'Blend your base color over the image.'),
  ]);
  const motion = el('input', { type: 'checkbox', id: 'appearance-motion' });
  motion.addEventListener('change', () => { updateAppearance({ motion: motion.checked }); sync(); });
  const shaderOptions = el('div', { class: 'appearance-shader-options' }, [
    el('div', { class: 'appearance-dials' }, [
      dial('distortion', 'Distortion', 'Bend the color field.'), dial('swirl', 'Swirl', 'Twist the flow.'),
      dial('grainMixer', 'Grain mixer', 'Break up the color blend.'), dial('grainOverlay', 'Grain overlay', 'Add a fine texture.'),
    ]), el('label', { class: 'appearance-motion', for: motion.id }, [motion, el('span', { text: 'Animate background' })]),
    el('p', { class: 'meta', text: 'Motion pauses in the background and follows your reduced-motion preference.' }),
  ]);
  // Liquid glass: the wallpaper and two strengths.
  const paperButtons = new Map();
  const papers = el('div', { class: 'appearance-glass-papers', role: 'group', 'aria-label': 'Wallpaper' });
  for (const [id, paper] of Object.entries(GLASS_WALLPAPERS)) {
    const swatch = el('span', { class: 'appearance-glass-swatch', 'aria-hidden': 'true' });
    swatch.style.background = `radial-gradient(circle at 25% 35%, ${paper.blooms[0]}, transparent 60%), radial-gradient(circle at 80% 65%, ${paper.blooms[1]}, transparent 55%), ${paper.base}`;
    const button = el('button', { type: 'button', class: 'appearance-glass-paper', 'data-wallpaper': id, onclick: () => { updateAppearance({ glassWallpaper: id }); sync(); } },
      [swatch, el('strong', { text: paper.title })]);
    paperButtons.set(id, button); papers.append(button);
  }
  const glassSlider = (key, title) => {
    const input = el('input', { type: 'range', min: '0', max: '100', step: '1', id: `appearance-${key}` });
    const output = el('output', { for: input.id });
    input.addEventListener('input', () => { updateAppearance({ [key]: Number(input.value) / 100 }); sync(); });
    return { input, output, row: el('label', { class: 'appearance-glass-control', for: input.id }, [el('span', { text: title }), input, output]) };
  };
  const glassStrength = glassSlider('glassStrength', 'Glass'), glassDither = glassSlider('glassDither', 'Dither');
  // The desktop app only: the real desktop behind the window (appearance.js canSeeThroughWindow).
  const glassDesktop = toggle({ label: 'See through to the desktop', onChange: on => { updateAppearance({ glassDesktop: on }); sync(); } });
  const glassWindow = glassSlider('glassWindow', 'Desktop');
  const desktopOptions = el('div', { class: 'appearance-glass-desktop', hidden: !canSeeThroughWindow() }, [
    group({}, [row({ title: 'See through to the desktop', description: 'Your wallpaper and windows show softly through the app. Windows 11.', control: glassDesktop })]),
    glassWindow.row,
  ]);
  const glassOptions = el('div', { class: 'appearance-glass-options' }, [
    el('h3', { class: 'rd-appearance-label', text: 'Liquid glass' }), papers, glassStrength.row, glassDither.row, desktopOptions,
    el('p', { class: 'meta', text: 'Glass is how much of the wallpaper shows through the window, sidebar, panes and prompt. Dither adds the grain. Desktop is how much of your real desktop shows through the wallpaper.' }),
  ]);
  // Solid chrome (2026-11-17): every glass surface (sidebar, menus, popouts, pills, the composer) uses its solid
  // colour and no backdrop blur, for slower graphics. One root attribute, one CSS block (appearance.css).
  const solidChrome = toggle({ label: 'Solid chrome', onChange: on => { updateAppearance({ solidChrome: on }); sync(); } });
  solidChrome.id = 'appearance-solid-chrome';
  const chromeSection = el('div', { class: 'appearance-chrome-setting' }, [
    el('h3', { class: 'rd-appearance-label', text: 'Chrome' }),
    group({}, [row({ title: 'Solid chrome', description: 'No glass, for slower graphics. The sidebar, menus and popouts use plain solid colours.', control: solidChrome })]),
  ]);
  const reset = el('button', { type: 'button', class: 'btn quiet', text: 'Reset appearance', onclick: async () => {
    try { await resetAppearance(); sync(); } catch { status.textContent = 'Appearance could not be reset. Try again.'; }
  } });
  const overlay = window.jarvis?.usageOverlay;
  const overlayToggle = toggle({ label: 'Show above other windows' });
  overlayToggle.id = 'usage-overlay-toggle';
  const overlayNote = el('span', { text: 'Kip, activity and Claude Code and Codex account limits at the screen edge. Hidden by default.' });
  // The notch's edge and fold (design from CodeNotch; see static/css/usage-overlay.css)
  const overlayEdge = el('select', { id: 'usage-overlay-edge' }, [
    el('option', { value: 'top-centre', text: 'Top centre' }), el('option', { value: 'left', text: 'Left' }), el('option', { value: 'right', text: 'Right' })]);
  const overlayDisplay = el('select', { id: 'usage-overlay-display' });
  // Where along the edge: 0 is the top (or left) end, 100 the bottom (or right).
  const overlayOffset = el('input', { type: 'range', id: 'usage-overlay-offset', min: '0', max: '100', step: '1', style: 'width:200px;' });
  const offsetLabel = el('span', { text: 'Position along the edge' });
  const overlayFold = toggle({ label: 'Fold to a sliver' });
  overlayFold.id = 'usage-overlay-fold';
  const overlaySection = el('div', { class: 'appearance-overlay-setting' }, [
    group({ title: 'The notch' }, [
      row({ title: 'Show above other windows', description: overlayNote, control: overlayToggle }),
      row({ title: 'Monitor', control: overlayDisplay }),
      row({ title: 'Screen edge', control: overlayEdge }),
      row({ title: offsetLabel, control: overlayOffset }),
      row({ title: 'Fold to a sliver', description: 'Until the pointer reaches it.', control: overlayFold }),
    ]),
  ]);
  if (overlay) {
    const syncOverlay = state => {
      overlayToggle.disabled = !state.supported;
      overlayToggle.checked = !!state.visible;
      overlayEdge.disabled = overlayFold.disabled = overlayDisplay.disabled = overlayOffset.disabled = !state.supported;
      overlayEdge.value = ['left', 'right'].includes(state.edge) ? state.edge : 'top-centre';
      overlayFold.checked = state.foldOnHover !== false;
      // The monitors present right now; a saved one that was unplugged reads as the main display
      const displays = Array.isArray(state.displays) ? state.displays : [];
      overlayDisplay.replaceChildren(el('option', { value: '', text: 'Main display' }),
        ...displays.map(d => el('option', { value: String(d.id), text: d.label })));
      overlayDisplay.value = displays.some(d => d.id === state.displayId) ? String(state.displayId) : '';
      if (document.activeElement !== overlayOffset) overlayOffset.value = String(Math.round((Number(state.offset) || 0) * 100));
      offsetLabel.textContent = ['left', 'right'].includes(state.edge) ? 'Position along the edge (top to bottom)' : 'Position along the edge (left to right)';
      if (!state.supported) overlayNote.textContent = 'The desktop overlay is currently available on Windows.';
    };
    overlay.state().then(syncOverlay).catch(() => { overlayNote.textContent = 'Overlay setting unavailable.'; });
    const unsubscribe = overlay.onState(syncOverlay);
    // Settings tells the page when another one is chosen (replacing the page's parent never reached an observer on `content`).
    if (page?.onLeave) page.onLeave(unsubscribe);
    else {
      const observer = new MutationObserver(() => { if (!root.isConnected) { unsubscribe(); observer.disconnect(); } });
      observer.observe(content, { childList: true });
    }
    overlayToggle.addEventListener('click', async () => {
      overlayToggle.disabled = true;
      try { syncOverlay(await overlay.setVisible(overlayToggle.checked)); }
      catch { overlayNote.textContent = 'Could not change the overlay. Try again.'; overlayToggle.disabled = false; }
    });
    const saveConfig = async (changes) => {
      try { syncOverlay(await overlay.setConfig(changes)); }
      catch { overlayNote.textContent = 'Could not change the overlay. Try again.'; }
    };
    overlayEdge.addEventListener('change', () => saveConfig({ edge: overlayEdge.value }));
    overlayDisplay.addEventListener('change', () => saveConfig({ displayId: overlayDisplay.value ? Number(overlayDisplay.value) : null }));
    // Moves live while dragging, saved as it goes: the notch follows the slider.
    overlayOffset.addEventListener('input', () => saveConfig({ offset: Number(overlayOffset.value) / 100 }));
    overlayFold.addEventListener('click', () => saveConfig({ foldOnHover: overlayFold.checked }));
  } else {
    overlayToggle.disabled = overlayEdge.disabled = overlayFold.disabled = overlayDisplay.disabled = overlayOffset.disabled = true;
    overlayNote.textContent = 'Open the Windows desktop app to use the overlay.';
  }
  // Inside Settings the page header carries the title and Reset; anywhere
  // else this keeps its own heading.
  if (page) page.actions([reset]);
  else root.append(el('div', { class: 'appearance-heading' }, [el('div', {}, [el('h2', { text: 'Appearance' }),
    el('p', { class: 'meta', text: 'A workspace that feels like yours.' })]), reset]));
  // Group related controls in rows that resize together.
  const modeSection = el('section', { class: 'appearance-background-setting' }, [
    el('h3', { class: 'rd-appearance-label', text: 'Background style' }), modes,
  ]);
  halftoneSection.prepend(el('h3', { class: 'rd-appearance-label', text: 'Halftone backgrounds' }));
  imageOptions.prepend(el('h3', { class: 'rd-appearance-label', text: 'Your image' }));
  shaderOptions.prepend(el('h3', { class: 'rd-appearance-label', text: 'Flow' }));
  for (const [heading, text] of [[palette.querySelector('.title'), 'Color'], [imageOptions.querySelector('h3'), 'Image'], [shaderOptions.querySelector('h3'), 'Flow']]) {
    heading.append(el('span', { class: 'rd-appearance-tag', text }));
  }
  const effectControls = el('div', { class: 'appearance-effect-controls' });
  effectSection.insertBefore(effectControls, densityRow);
  effectControls.append(densityRow, tint.closest('label'), effectSection.querySelector('.set-section'));
  const characterSection = el('div', { class: 'appearance-character-setting' }, [
    el('h3', { class: 'rd-appearance-label', text: 'Kip' }), mascotSection,
  ]);
  const styleRow = el('div', { class: 'appearance-style-row' }, [palette, chatStyleSection]);
  root.append(previewFrame, modeSection, styleRow, glassOptions, artOptions, halftoneSection, effectSection, imageOptions, shaderOptions, characterSection, chromeSection, overlaySection, status);
  for (const list of [modes, effectGrid, chatStyles, halftoneSection.querySelector('.appearance-halftone-grid')]) staggerEntrance(list);
  content.replaceChildren(root);
  function sync() {
    const value = getAppearance();
    for (const [mode, button] of modeButtons) button.setAttribute('aria-pressed', String(mode === value.mode));
    for (const [style, button] of styleButtons) button.setAttribute('aria-pressed', String(style === value.chatStyle));
    for (const [style, button] of messageButtons) button.setAttribute('aria-pressed', String(style === value.chatMessages));
    solidChrome.checked = value.solidChrome;
    glassOptions.hidden = value.mode !== 'glass';
    for (const [id, button] of paperButtons) button.setAttribute('aria-pressed', String(id === value.glassWallpaper));
    glassDesktop.checked = value.glassDesktop; glassWindow.row.hidden = !value.glassDesktop;
    for (const [key, control] of [['glassStrength', glassStrength], ['glassDither', glassDither], ['glassWindow', glassWindow]]) {
      const number = Math.round(value[key] * 100); control.input.value = number; control.output.textContent = `${number}%`;
    }
    for (const [id, { button }] of lookButtons) button.setAttribute('aria-pressed', String(id === value.artLook));
    const animated = value.mode === 'animated', own = value.animatedPiece === OWN_ART;
    artOptions.hidden = !animated;
    ownOption.disabled = !value.hasArt;
    lookRow.hidden = !animated || own;
    artRemove.hidden = !value.hasArt;
    artLabel.textContent = value.hasArt ? 'Replace your animation' : 'Choose your own animation';
    artMotion.checked = value.effectOptions.animated.motion;
    artPanels.value = Math.round(value.artPanels * 100); artPanelsValue.textContent = `${Math.round(value.artPanels * 100)}%`;
    const lookKey = `${value.animatedPiece}:${value.artBase}`;
    if (!lookRow.hidden && lookKey !== lookPreviewKey) {
      lookPreviewStops.forEach(stop => stop()); lookPreviewKey = lookKey;
      // Still frames: five more players would only compete with the backdrop.
      lookPreviewStops = [...lookButtons].map(([id, { thumb }]) => mountArt(thumb, { piece: value.animatedPiece, look: id, still: true, crop: true }));
    }
    palette.hidden = ['night', 'default', 'glass', 'animated'].includes(value.mode); imageOptions.hidden = value.mode !== 'image'; shaderOptions.hidden = value.mode !== 'shader';
    halftoneSection.hidden = !['night', 'default', 'color'].includes(value.mode); halftone.checked = value.halftone;
    kip.sync();
    effectSection.hidden = !['night', 'default', 'color'].includes(value.mode);
    for (const [effect, { input }] of effectChoices) input.checked = value.backgroundEffect === effect;
    const effectPrefs = value.effectOptions[value.backgroundEffect];
    density.value = effectPrefs.density; densityValue.textContent = `${effectPrefs.density} px`;
    tint.options[0].hidden = value.backgroundEffect !== 'dithered';
    tint.value = effectPrefs.tint; effectMotion.checked = effectPrefs.motion;
    if (!piece.options.length) fillPieces();
    piece.value = value.animatedPiece;
    const nextPreviewSource = halftoneSource('home');
    previewScene.hidden = !animated && (!['night', 'default', 'color'].includes(value.mode) || !value.halftone);
    const homeFocus = value.halftoneSlots.home, ownArt = animated && own ? ownArtSource() : null;
    const sceneKey = animated ? `art:${value.animatedPiece}:${value.artLook}:${ownArt?.url}` : `${nextPreviewSource}:${homeFocus.focusX}:${homeFocus.focusY}`;
    if (sceneKey !== previewSceneKey) {
      stopPreviewScene?.(); previewSceneKey = sceneKey;
      previewScene.querySelector('.appearance-preview-own')?.remove();
      if (ownArt) {
        // Your own animation, as it plays behind the app.
        const media = ownArt.video ? Object.assign(el('video', { class: 'appearance-preview-own' }), { src: ownArt.url, muted: true, loop: true, autoplay: true, playsInline: true })
          : el('img', { class: 'appearance-preview-own', src: ownArt.url, alt: '' });
        previewScene.append(media); stopPreviewScene = () => media.remove();
      } else if (animated) stopPreviewScene = mountArt(previewScene, { piece: own ? DEFAULT_ART_PIECE : value.animatedPiece, look: value.artLook });
      else stopPreviewScene = mountBackgroundEffect(previewScene, nextPreviewSource, { preview: true, focusX: homeFocus.focusX, focusY: homeFocus.focusY });
    }
    if (nextPreviewSource !== effectPreviewSource) {
      effectPreviewStops.forEach(stop => stop()); effectPreviewSource = nextPreviewSource;
      effectPreviewStops = [...effectChoices].map(([effect, { thumb }]) =>
        mountBackgroundEffect(thumb, nextPreviewSource, { effect, preview: true, focusX: .7, focusY: .4 }));
    }
    const sceneCustom = halftoneIsCustom('figure'), sceneDithered = value.backgroundEffect === 'dithered';
    for (const [id, button] of sceneButtons) button.setAttribute('aria-checked', String(value.homeScene === id));
    scenePicker.classList.toggle('is-idle', sceneCustom || !sceneDithered);
    sceneNote.textContent = sceneCustom ? 'Your own New chat picture is in use. Reset it to use a scene.'
      : !sceneDithered ? 'Scenes show with the Dithered background effect.'
      : value.homeScene === ROTATE_ID ? `Changes scene every ${ROTATE_MS / 60000} minutes while Home is open, never while you are typing.` : 'Applies to the empty New chat screen.';
    for (const [slot, { thumb, reset }] of Object.entries(halftoneCards)) {
      const info = value.halftoneSlots[slot];
      thumb.src = halftoneSource(slot);
      thumb.style.objectPosition = `${(info.focusX * 100).toFixed(2)}% ${(info.focusY * 100).toFixed(2)}%`;
      reset.hidden = !info.hasImage;
    }
    color.value = value.color; hex.textContent = value.color.toUpperCase();
    for (const button of swatches.children) button.setAttribute('aria-pressed', String(button.dataset.color === value.color));
    for (const [key, control] of controls) {
      const number = Math.round(value[key] * 100);
      control.input.value = number; control.output.textContent = number + '%';
      control.knob.style.setProperty('--dial-angle', `${-135 + number * 2.7}deg`);
      control.knob.style.setProperty('--dial-fill', `${number * 2.7}deg`);
    }
    motion.checked = value.motion;
    remove.hidden = !value.hasImage;
    imageLabel.textContent = value.hasImage ? 'Replace image' : 'Choose an image';
    status.textContent = value.storageIssue || (value.staticFallback ? 'Motion is unavailable on this device. A static gradient is active.' :
      value.mode === 'image' && !value.hasImage ? 'Choose an image to finish your background.' : 'Saved for this user on this device.');
    setAppearancePreview(preview);
  }
  sync();
}
