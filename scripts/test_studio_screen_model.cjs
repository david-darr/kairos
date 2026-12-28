// The editor's rules for a screen shot: its states, its steps, its zooms and the timeline's Screen lane
// (static/js/studioScreenModel.js). Run: node scripts/test_studio_screen_model.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const S = await import(pathToFileURL(path.join(__dirname, '../static/js/studioScreenModel.js')).href);
  const screen = { source: { kind: 'demo' }, steps: [{ do: 'open' }, { do: 'click', target: { role: 'button', name: 'Search' } }, { do: 'type', text: 'fern' }, { do: 'wait', seconds: 1.5 }] };
  const beat = (more = {}) => ({ id: 'b', kind: 'screen', text: 'Find any plant', screen: { ...screen, ...more } });

  // The states: what is being recorded comes before what the shot shows, and a stop by the person leaves the shot as it was.
  assert.equal(S.stateOf(beat(), null), 'empty'); assert.equal(S.stateOf(beat({ recording: 'rec-0123456789ab' }), null), 'done');
  for (const [take, state] of [['asking', 'asking'], ['waiting', 'going'], ['filming', 'going'], ['new', 'review'], ['failed', 'failed'], ['refused', 'off'], ['stopped', 'empty']]) assert.equal(S.stateOf(beat(), { state: take }), state, take);
  assert.equal(S.stateOf(beat({ recording: 'rec-0123456789ab' }), { state: 'stopped' }), 'done');
  assert.equal(S.stateOf(beat({ recording: 'rec-0123456789ab' }), { state: 'refused' }), 'done', 'a no keeps the recording that is there');
  assert.equal(S.takeOf([{ beat_id: 'a' }, { beat_id: 'b', id: 2 }], 'b').id, 2); assert.equal(S.takeOf([], 'b'), null);

  // The steps in plain words, a typed text whole, and how far each is.
  assert.deepEqual(S.stepsOf(beat(), null, []).map(s => [s.do, s.words, s.at]), [['open', 'Open it', ''], ['click', 'Click Search', ''], ['type', 'Type “fern”', ''], ['wait', 'Wait 1.5 seconds', '']]);
  assert.deepEqual(S.stepsOf({ ...beat(), screen: {} }, null, [{ do: 'open' }, { do: 'scroll', by: -1 }]).map(s => s.words), ['Open it', 'Scroll up'], 'without steps of its own: what Record would do');
  const steps = [{ do: 'open', words: 'Open it' }, { do: 'click', words: 'Click Search' }, { do: 'type', words: 'Type “fern”' }];
  assert.deepEqual(S.stepsOf(beat(), { state: 'filming', step: 1, steps }, []).map(s => s.at), ['done', 'now', '']);
  assert.deepEqual(S.stepsOf(beat(), { state: 'waiting', step: null, steps }, []).map(s => s.at), ['', '', '']);
  assert.deepEqual(S.stepsOf(beat(), { state: 'new', step: 2, steps }, []).map(s => s.at), ['done', 'done', 'done']);
  assert.deepEqual(S.stepsOf(beat(), { state: 'failed', step: 1, steps, error: 'Search was not on the page.' }, []).map(s => [s.at, s.note]), [['done', ''], ['failed', 'Not found'], ['', '']]);
  assert.equal(S.stepsOf(beat(), { state: 'failed', step: 1, steps, error: 'It took too long.' }, [])[1].note, '');
  assert.deepEqual(S.stepsOf(beat(), { state: 'refused', step: null, steps }, []).map(s => s.at), ['', '', '']);
  assert.equal(S.failedWords({ step: 1 }), 'Stopped at step 2'); assert.equal(S.failedWords({ step: null }), 'Not recorded');

  // Kairos asks: whose app, how long, that it is offline, and every text it types.
  const asked = S.askWords({ title: 'Find any plant', seconds: 8.6, source: { kind: 'make', name: 'Sprigbook' }, steps });
  assert.deepEqual(asked, { title: 'Record Sprigbook?', line: '“Find any plant”, 9 seconds. Offline. Types “fern”.' });
  assert.equal(S.askWords({ title: '', seconds: 1, source: { kind: 'demo' }, steps: [steps[0]] }).line, '1 second. Offline.'); assert.equal(S.askWords({ source: { kind: 'demo' }, steps: [] }).title, 'Record Kairos?');
  assert.equal(S.leftWords(20), 'About 20 seconds left'); assert.equal(S.leftWords(1), 'About 1 second left'); assert.equal(S.leftWords(100), 'About 2 minutes left'); assert.equal(S.leftWords(undefined), 'Starting');

  // Times a person can type, always inside the recording.
  assert.equal(S.readTime('0:01.5'), 1.5); assert.equal(S.readTime('1:02'), 62); assert.equal(S.readTime('2.4 s'), 2.4); assert.equal(S.readTime('2,4'), 2.4); assert.equal(S.readTime('later'), null); assert.equal(S.readTime(''), null);
  assert.equal(S.fineTime(1), '0:01.0'); assert.equal(S.fineTime(61.24), '1:01.2'); assert.equal(S.speedWords(1), '1×'); assert.equal(S.speedWords(1.5), '1.5×');

  // Zooms: the automatic ones as rows; the first own change takes them over, by a part's name when it has one.
  const rec = { view: { width: 1280, height: 720 }, size: [2560, 1440], fps: 30, seconds: 9, index: Array.from({ length: 270 }, (_, i) => i), pointer: Array(270).fill([640, 360]),
    events: [{ t: 1.5, kind: 'down', x: 640, y: 80, target: { name: 'Search', box: [400, 60, 480, 40] } }, { t: 6, kind: 'down', x: 900, y: 600, target: { name: 'Water now', box: [800, 560, 200, 60] } }], marks: [{ t: 3, name: 'First plant', box: [100, 200, 300, 200] }, { t: 4, name: 'No place' }] };
  const p = { beats: [{ id: 'a', kind: 'title', text: 'Hi', bars: 2 }, { ...beat({ recording: 'rec-0123456789ab', in: 1, out: 9, speed: 2 }), seconds: 4 }], bpm: 120 };
  const stage = S.stageOf(p, p.beats[1], '16:9'); assert.deepEqual(stage, { w: 1920, h: 942, window: true });
  assert.equal(S.stageOf(p, { ...p.beats[1], screen: { ...p.beats[1].screen, chapter_line: false, frame: 'full' } }, '9:16').h, 1920);
  const auto = S.zoomsOf(p.beats[1], rec, stage); assert.deepEqual(auto.map(z => [z.name, z.at, z.until]), [['Search', 1, 2.7], ['Water now', 5.5, 9]], 'what is used under the last line stays to the end'); assert.ok(auto[0].scale > 1.04 && auto[0].scale <= 2);
  const own = S.ownZooms(p.beats[1], rec, stage); assert.deepEqual(own.map(z => z.to), ['Search', 'Water now']); assert.ok(own.every(z => z.scale >= 1 && z.scale <= 2 && z.until > z.at));
  assert.deepEqual(S.placesOf(rec).map(x => x.name), ['First plant', 'Search', 'Water now'], 'as the server names them, without a mark that has no place');
  const changed = S.changeZoom(own, 0, { at: 5, until: 6.4 }, rec); assert.deepEqual([changed[0].at, changed[0].until], [4.1, 5.5], 'it ends where the next begins');
  assert.deepEqual(S.changeZoom(own, 1, { at: 0 }, rec)[1].at, own[0].until, 'and begins where the one before ends'); assert.equal(own[1].at, 5.5, 'the list given is not changed');
  const late = S.changeZoom(own, 1, { at: 50, until: 60 }, rec)[1]; assert.ok(late.until <= rec.seconds && late.until - late.at >= .3);
  const added = S.addZoom(own, 3.2, 'First plant', rec); assert.deepEqual([added.index, added.zooms.map(z => z.to)], [1, ['Search', 'First plant', 'Water now']]); assert.ok(added.zooms[1].until <= 5.5);
  assert.equal(S.addZoom([{ to: 'Search', at: 0, until: 9 }], 3, 'Search', rec), null, 'no room for another');

  // Each shape of the film has its own zoom: a change is for the one on show, and one value stays one value where all agree.
  const both = ['16:9', '9:16'], tallStage = S.stageOf(p, p.beats[1], '9:16'), set = (zoom, value, aspect, aspects = both) => { const screen = { zoom }; S.setZoom(screen, value, aspect, aspects); return screen.zoom; };
  assert.deepEqual(set('auto', 'none', '9:16'), { '16:9': 'auto', '9:16': 'none' }); assert.equal(set({ '16:9': 'auto', '9:16': 'none' }, 'none', '16:9'), 'none'); assert.equal(set('auto', 'none', '16:9', ['16:9']), 'none');
  assert.deepEqual(set({ '1:1': 'none' }, own, '16:9'), { '16:9': own, '9:16': 'auto', '1:1': 'none' }, 'a shape the film does not have now keeps what was set');
  const split = { ...p.beats[1], screen: { ...p.beats[1].screen, zoom: { '16:9': own, '9:16': 'none' } } };
  assert.deepEqual(S.ownZooms(split, rec, stage), own); assert.equal(S.zoomsOf(split, rec, tallStage).length, 0); assert.equal(S.zoomMode(split, tallStage), 'none');
  assert.deepEqual(S.previewOf({ ...p, beats: [split] }, [{ beat_id: 'b', state: 'new', recording: 'rec-aaaaaaaaaaaa' }], null).beats[0].screen.zoom, { '16:9': 'auto', '9:16': 'none' }, 'a list is for the recording it was made for');
  assert.equal(S.stageOf({ beats: [] }, { screen: {}, text: '' }, '16:9').h, 1080); assert.equal(S.stageOf({ beats: [] }, { screen: {}, text: '' }, '16:9', rec).h, 942, 'named moments have their line');

  // The part that fills the picture, in shares of the frame, and back again from a drawn one.
  const part = S.partOf(rec, { box: [400, 60, 480, 40], scale: 2 }, stage, { w: 1920, h: 1080 });
  assert.ok(Math.abs(part.w - .5) < .01, 'at 2x half the frame is wide'); assert.ok(part.x >= 0 && part.y >= 0 && part.x + part.w <= 1.001);
  const back = S.zoomFromPart(rec, part, stage, { w: 1920, h: 1080 }); assert.ok(Math.abs(back.scale - 2) < .02); assert.equal(back.to.length, 4); assert.ok(back.to.every(Number.isInteger));
  const tiny = S.zoomFromPart(rec, { x: .4, y: .4, w: .01, h: .01 }, stage, { w: 1920, h: 1080 }); assert.ok(tiny.scale <= 2 && tiny.to[2] >= 1);

  // The Screen lane: each zoom and click where it is in the film, only what the shot shows.
  const list = [{ index: 0, id: 'a', start: 0, end: 4, seconds: 4 }, { index: 1, id: 'b', start: 4, end: 8, seconds: 4 }];
  const lane = S.laneOf(p, list, () => rec, '16:9');
  assert.deepEqual(lane.zooms.map(z => [z.index, z.zoom, z.name, z.start, z.end]), [[1, 0, 'Search', 4, 4.85], [1, 1, 'Water now', 6.25, 8]]); assert.deepEqual(lane.clicks, [4.25, 6.5]);
  assert.equal(S.laneOf({ beats: [p.beats[0]] }, [list[0]], () => null, '16:9'), null, 'a film without a screen shot has no such lane');
  assert.deepEqual(S.laneOf(p, list, () => null, '16:9'), { zooms: [], clicks: [] });
  assert.equal(S.recordingTime(p.beats[1], 1), 3); assert.equal(S.filmTime(p.beats[1], 3), 1);

  // The preview: a new recording is looked at before it is used, and the zoom page shows the whole app. The film itself is not changed.
  const seen = S.previewOf(p, [{ beat_id: 'b', state: 'new', recording: 'rec-aaaaaaaaaaaa' }], null);
  assert.deepEqual([seen.beats[1].screen.recording, seen.beats[1].screen.in, seen.beats[1].screen.speed], ['rec-aaaaaaaaaaaa', undefined, 2]); assert.equal(p.beats[1].screen.recording, 'rec-0123456789ab');
  assert.equal(S.previewOf(p, [], 'b').beats[1].screen.zoom, 'none'); assert.equal(S.previewOf(p, [], null), p, 'nothing to change, nothing copied');
  console.log('studio screen model: ok');
})().catch(error => { console.error(error); process.exit(1); });
