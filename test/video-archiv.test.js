'use strict';

// „Videos sichern" (v1.87.0): reine Helfer (lib/vimeo-hls.js, lib/video-pacing.js,
// lib/video-sources.js, lib/video-status.js) und der ganze Lauf des Hintergrunds (video-archiv.js) gegen ein nachgebautes
// Vimeo und einen nachgebauten RookHub nach VIDEO-ARCHIV-API-VERTRAG — mit Fortsetzen nach einem Fehler.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const Hls = require('../extension/lib/vimeo-hls.js');
const Pacing = require('../extension/lib/video-pacing.js');
const Src = require('../extension/lib/video-sources.js');
const Status = require('../extension/lib/video-status.js');
const Queue = require('../extension/lib/video-queue.js');
const { createVideoArchiv } = require('../extension/video-archiv.js');

// Aufbau wie eine echte Vimeo-Antwort (20.12.2026, Query-Strings gekürzt).
const MASTER = [
  '#EXTM3U', '#EXT-X-INDEPENDENT-SEGMENTS',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English (auto-generated)",LANGUAGE="en-x-autogen",URI="../../../../../../sub/1/media.m3u8?q=1",DEFAULT=NO',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-high",NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",CHANNELS="2",URI="../../../../../862bf003/avf/aud/media.m3u8?q=1"',
  '#EXT-X-STREAM-INF:SUBTITLES="subs",BANDWIDTH=1684878,RESOLUTION=1920x1080,FRAME-RATE=30.000,CODECS="avc1.64002A,mp4a.40.2",AUDIO="audio-high"',
  '../../../../../862bf003/avf/v1080/media.m3u8?q=1',
  '#EXT-X-STREAM-INF:SUBTITLES="subs",BANDWIDTH=346981,RESOLUTION=426x240,CODECS="avc1.640015,mp4a.40.2",AUDIO="audio-high"',
  '../../../../../862bf003/avf/v240/media.m3u8?q=1',
  '#EXT-X-STREAM-INF:SUBTITLES="subs",BANDWIDTH=4000000,RESOLUTION=2560x1440,CODECS="avc1.640032,mp4a.40.2",AUDIO="audio-high"',
  '../../../../../862bf003/avf/v1440/media.m3u8?q=1',
  '#EXT-X-STREAM-INF:SUBTITLES="subs",BANDWIDTH=845041,RESOLUTION=1280x720,CODECS="avc1.640020,mp4a.40.2",AUDIO="audio-high"',
  '../../../../../862bf003/avf/v720/media.m3u8?q=1',
].join('\n');
const MASTER_URL = 'https://vod-adaptive-ak.vimeocdn.com/exp=1/a/b/c/d/e/f/playlist/av/primary/playlist.m3u8?q=1';

test('Master: Varianten, Wahl ≤ 1080p, passende Audio-Spur', () => {
  const m = Hls.parseMaster(MASTER, MASTER_URL);
  assert.strictEqual(m.variants.length, 4);
  const v = Hls.pickVariant(m.variants);
  assert.strictEqual(v.height, 1080);
  assert.match(v.url, /^https:\/\/vod-adaptive-ak\.vimeocdn\.com\/exp=1\/.*\/862bf003\/avf\/v1080\/media\.m3u8\?q=1$/);
  const a = Hls.pickAudio(m, v);
  assert.match(a.url, /avf\/aud\/media\.m3u8/);
  assert.strictEqual(Hls.pickVariant(m.variants, 720).height, 720);
  assert.strictEqual(Hls.pickVariant([{ url: 'x', height: 2160 }, { url: 'y', height: 1440 }]).height, 1440, 'nur größere: die kleinste');
  assert.strictEqual(Hls.pickAudio(m, { audio: null }), null);
});

test('Media-Playlist: Init (#EXT-X-MAP), Segmente, Dauer, BYTERANGE', () => {
  const pl = ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-MAP:URI="../range/prot/aW5pdA/avf/x.mp4?q=1"', '#EXTINF:6.066667,', '../range/prot/czE/avf/x.mp4?q=1',
    '#EXTINF:5.5,', '../range/prot/czI/avf/x.mp4?q=1', '#EXT-X-ENDLIST'].join('\n');
  const m = Hls.parseMedia(pl, 'https://cdn.example/a/b/media.m3u8');
  assert.strictEqual(m.init.url, 'https://cdn.example/a/range/prot/aW5pdA/avf/x.mp4?q=1');
  assert.strictEqual(m.segments.length, 2);
  assert.ok(Math.abs(m.duration - 11.566667) < 1e-6);
  const parts = Hls.trackParts(m);
  assert.strictEqual(parts.length, 3);
  assert.ok(parts[0].init);
  assert.strictEqual(Hls.rangeHeader(parts[1]), null);
  const br = Hls.parseMedia(['#EXT-X-MAP:URI="f.mp4",BYTERANGE="800@0"', '#EXTINF:4,', '#EXT-X-BYTERANGE:1000@800', 'f.mp4', '#EXTINF:4,', '#EXT-X-BYTERANGE:500', 'f.mp4'].join('\n'), 'https://h/x/');
  assert.deepStrictEqual([br.init.offset, br.init.length], [0, 800]);
  assert.deepStrictEqual(br.segments.map((s) => Hls.rangeHeader(s)), ['bytes=800-1799', 'bytes=1800-2299']);
  assert.strictEqual(Hls.parseMedia('#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:1,\na.ts', 'https://h/').encrypted, true);
});

test('Stücke ≤ 8 MiB, Rest am Ende, Überspringen beim Fortsetzen', () => {
  const c = Hls.createChunker(10);
  c.skip(3);
  c.push(new Uint8Array([1, 2, 3, 4, 5, 6]));
  c.push(new Uint8Array([7, 8, 9, 10, 11, 12, 13, 14, 15]));
  const voll = c.drain(false);
  assert.deepStrictEqual(voll.map((x) => Array.from(x)), [[4, 5, 6, 7, 8, 9, 10, 11, 12, 13]]);
  assert.deepStrictEqual(c.drain(true).map((x) => Array.from(x)), [[14, 15]]);
  assert.strictEqual(Hls.MAX_CHUNK, 8 * 1024 * 1024);
});

test('Fortsetzungspunkt aus Teilgrößen und empfangenen Bytes', () => {
  assert.deepStrictEqual(Hls.resumePoint([10, 20, 30], 0), { index: 0, skip: 0 });
  assert.deepStrictEqual(Hls.resumePoint([10, 20, 30], 10), { index: 1, skip: 0 });
  assert.deepStrictEqual(Hls.resumePoint([10, 20, 30], 25), { index: 1, skip: 15 });
  assert.deepStrictEqual(Hls.resumePoint([10, 20, 30], 60), { index: 3, skip: 0 });
  assert.strictEqual(Hls.resumePoint([10, 20], 31), null, 'nicht abgedeckt');
  assert.strictEqual(Hls.resumePoint([], 5), null);
  assert.strictEqual(Hls.streamKey('https://vod-adaptive-ak.vimeocdn.com/exp=1~hmac=a/prod-ak/01/862bf003/avf/v1080/media.m3u8?q=1', 3),
    Hls.streamKey('https://vod-adaptive-fastly.vimeocdn.com/exp=2~hmac=b/prod-fastly/01/862bf003/avf/v1080/media.m3u8?q=2', 3), 'gleiche Rendition über anderes CDN');
  assert.notStrictEqual(Hls.streamKey('https://h/1/862bf003/avf/v1080/media.m3u8', 3), Hls.streamKey('https://h/1/862bf003/avf/v720/media.m3u8', 3));
});

test('Config, Untertitel-Reihenfolge, Zeiten, Upload-Rumpf', () => {
  const conf = Hls.readConfig({ request: { files: { hls: { default_cdn: 'a', cdns: { a: { avc_url: 'https://m/a.m3u8', url: 'https://m/u.m3u8' } } } },
    text_tracks: [{ lang: 'en-x-autogen', url: '/t/1', kind: 'captions' }, { lang: 'de', url: 'https://c/2', kind: 'subtitles' }, { lang: 'en', url: 'https://c/3', kind: 'captions' }] },
  video: { title: 'Intro', duration: 611, height: 1080 } });
  assert.strictEqual(conf.masterUrl, 'https://m/a.m3u8');
  assert.strictEqual(conf.durationSec, 611);
  assert.deepStrictEqual(Hls.pickTextTracks(conf.textTracks).map((x) => x.lang), ['en', 'de', 'en-x-autogen']);
  assert.strictEqual(Hls.pickTextTracks(conf.textTracks)[2].url, 'https://player.vimeo.com/t/1');
  assert.throws(() => Hls.readConfig({ request: { files: { dash: {} } } }), /no hls/);
  assert.strictEqual(Hls.parseTimeSec('1:02:03'), 3723);
  assert.strictEqual(Hls.parseTimeSec('2:05'), 125);
  assert.strictEqual(Hls.parseTimeSec(17.5), 17.5);
  assert.strictEqual(Hls.parseTimeSec('x'), null);
  const b = Hls.uploadBody({ source: 'chessable', vimeoId: '1133999500', title: 'T'.repeat(400), courseId: 295333, chapterNo: 2, markers: [{ id: 5, title: 'V1', startSec: 3, endSec: 9 }], referer: 'x', _resume: {} },
    { durationSec: 767, height: 1080, tracks: ['video', 'audio'] });
  assert.strictEqual(b.title.length, 300);
  assert.strictEqual(b.courseId, '295333');
  assert.deepStrictEqual(b.markers, [{ id: '5', title: 'V1', startSec: 3, endSec: 9 }]);
  assert.ok(!('referer' in b) && !('_resume' in b) && !('lessonId' in b));
});

test('Spielzeit-Bremse: Reihenfolge über beide Spuren, Uhr mit Vorlauf, Restzeit', () => {
  const v = [{ init: true }, { duration: 6 }, { duration: 6 }, { duration: 6 }];
  const a = [{ init: true }, { duration: 5 }, { duration: 5 }, { duration: 5 }, { duration: 3 }];
  const order = Pacing.schedule({ video: v, audio: a });
  assert.deepStrictEqual(order.slice(0, 4).map((x) => x.track + x.index), ['video0', 'audio0', 'video1', 'audio1']);
  assert.deepStrictEqual(order.map((x) => x.startSec), [0, 0, 0, 0, 5, 6, 10, 12, 15]);
  assert.deepStrictEqual(Pacing.schedule({ video: v, audio: a }, { video: 3, audio: 4 }).map((x) => x.track + x.index), ['video3', 'audio4']);
  assert.strictEqual(Pacing.startOf(v, 3), 12);
  let uhr = 1000000;
  const p = Pacing.createPacer({ leadSec: 15, now: () => uhr });
  p.start(0);
  assert.strictEqual(p.waitMs(15), 0);
  assert.strictEqual(p.waitMs(20), 5000);
  uhr += 5000;
  assert.strictEqual(p.waitMs(20), 0);
  p.start(600);   // Fortsetzung bei 10:00 — die Uhr misst ab da neu
  assert.strictEqual(p.waitMs(615), 0);
  assert.strictEqual(p.waitMs(625), 10000);
  assert.strictEqual(Pacing.remainingSec(600, 0), 600);
  assert.strictEqual(Pacing.remainingSec(600, 300), 315);
  assert.strictEqual(Pacing.remainingSec(600, 600), 15);
});

test('Quellen: chessly.com (Eröffnung + Legacy), old.chessly.com, chessable.com', () => {
  const C = 'eface829-0000-4000-8000-000000000001', CH = '0cb79bd9-0000-4000-8000-000000000002', L = '1ad2ebf0-0000-4000-8000-000000000003';
  assert.deepStrictEqual(Src.chesslyRef('/non-opening-courses/' + C + '/chapters/' + CH + '/lessons/' + L), { kind: 'legacy', courseId: C, chapterId: CH, lessonId: L });
  assert.deepStrictEqual(Src.chesslyRef('/courses/' + C + '/chapters/' + CH + '/studies/' + L + '/lines'), { kind: 'openings', courseId: C, chapterId: CH, lessonId: L });
  assert.deepStrictEqual(Src.chesslyRef('/courses/' + C), { kind: 'openings', courseId: C, chapterId: null, lessonId: null });
  assert.strictEqual(Src.chesslyRef('/home'), null);
  const tree = { chapters: [
    { id: 'B', name: 'Ch 2', index: 2, studies: [{ id: 'S3', name: 'Study 1', index: 1, tiles: [{ kind: 'video' }] }] },
    { id: 'A', name: 'Ch 1', index: 1, studies: [{ id: 'S2', name: 'Study 2', index: 2, tiles: [{ kind: 'learn' }, { kind: 'video' }] }, { id: 'S1', name: 'Study 1', index: 1, tiles: [{ kind: 'learn' }] }] },
  ] };
  assert.deepStrictEqual(Src.openingVideoStudies(tree).map((s) => [s.chapterNo, s.lessonNo, s.lessonId, s.lessonTitle]), [[1, 2, 's2', 'Study 2'], [2, 1, 's3', 'Study 1']]);
  assert.deepStrictEqual(Src.chesslyVideo({ vimeoId: 1037656602, durationSec: 536 }), { vimeoId: '1037656602', durationSec: 536 });
  assert.deepStrictEqual(Src.chesslyVideo({ id: 'x', type: 'VIDEO', videoVimeoId: '879509094', videoDurationSec: 611 }), { vimeoId: '879509094', durationSec: 611 });
  assert.strictEqual(Src.chesslyVideo({ type: 'STUDY', videoVimeoId: null }), null);
  const lessons = new Map([['k1', [{ id: 'L1', name: 'Intro', type: 'VIDEO' }, { id: 'L2', name: 'Study 1', type: 'STUDY' }, { id: 'L3', name: 'Outro', type: 'VIDEO' }]]]);
  assert.deepStrictEqual(Src.legacyVideoLessons([{ id: 'K1', name: 'Chapter 1' }, { id: 'K2', name: 'Chapter 2' }], lessons).map((l) => [l.chapterNo, l.lessonNo, l.lessonId]), [[1, 1, 'l1'], [1, 3, 'l3']]);
  // echte Lektionsliste aus dem Mitschnitt (falls vorhanden)
  const fx = path.join(__dirname, 'fixtures', 'chessly2', 'legacy-ch1-lessons.json');
  if (fs.existsSync(fx)) {
    const raw = JSON.parse(fs.readFileSync(fx, 'utf8'));
    const n = (Array.isArray(raw) ? raw : []).filter((l) => l && l.type === 'VIDEO').length;
    assert.strictEqual(Src.legacyVideoLessons([{ id: 'X', name: 'C' }], { x: raw }).length, n);
  }
  const old = Src.oldChesslyVideos({ props: { pageProps: { course: { ID: 'C1', Name: 'E6/B6', Modules: [
    { ID: 'M2', Name: 'Mod 2', OrderIdx: 2, Lessons: [{ ID: 'V2', Name: 'Video B', LessonType: 'VIDEO', VimeoVideoID: '123456', OrderIdx: 1 }] },
    { ID: 'M1', Name: 'Mod 1', OrderIdx: 1, Lessons: [{ ID: 'S', Name: 'Study', LessonType: 'STUDY', OrderIdx: 1 }, { ID: 'V1', Name: 'Video A', LessonType: 'VIDEO', VimeoVideoID: 654321, OrderIdx: 2 }] },
  ] } } } });
  assert.deepStrictEqual(old.items.map((i) => [i.vimeoId, i.chapterNo, i.lessonNo, i.title]), [['654321', 1, 2, 'Video A'], ['123456', 2, 1, 'Video B']]);
  assert.deepStrictEqual(Src.chessableRef('/course/295333/1/'), { bid: '295333', lid: '1' });
  assert.deepStrictEqual(Src.chessableRef('/course/295333'), { bid: '295333', lid: null });
  assert.deepStrictEqual(Src.chessableCourse({ course: { name: 'Beginner Starter Kit', data: [{ id: 1, title: 'Introduction' }, { id: 6 }] } }).chapters,
    [{ lid: '1', title: 'Introduction', no: 1 }, { lid: '6', title: '', no: 2 }]);
  const list = { list: { name: 'Beginner Starter Kit', title: 'Introduction', video: '1133999500', videoInformation: { providerId: '1133999500', providerName: 'vimeo', id: 60020 },
    data: [{ id: 11, name: 'Var 2', videoStart: '1:05', videoEnd: 120 }, { id: 10, name: 'Var 1', videoStart: 0, videoEnd: 65 }, { id: 12, name: 'ohne Zeit' }] } };
  assert.deepStrictEqual(Src.chessableListVideo(list), { vimeoId: '1133999500', chapterTitle: 'Introduction', courseTitle: 'Beginner Starter Kit',
    markers: [{ id: '10', title: 'Var 1', startSec: 0, endSec: 65 }, { id: '11', title: 'Var 2', startSec: 65, endSec: 120 }] });
  assert.strictEqual(Src.chessableListVideo({ list: { videoInformation: { providerName: 'youtube', providerId: 'abc' } } }), null);
  assert.strictEqual(Src.vimeoIdFromSrc('https://player.vimeo.com/video/1133999500?h=abc'), '1133999500');
});

test('Chessable-Abschnitte (v1.88.3): ohne echte Zeitmarken ohne Zeit, sonst Ende = nächster Start', () => {
  const ohne = Src.chessableListVideo({ list: { videoInformation: { providerName: 'vimeo', providerId: '1133955738' }, title: 'Intro',
    data: [{ id: 37487857, name: 'A', videoStart: 0 }, { id: 37487862, name: 'B', videoStart: 0 }, { id: 37487864, name: 'C', videoStart: '0' }] } });
  assert.deepStrictEqual(ohne.markers.map((m) => [m.id, m.startSec, m.endSec]), [['37487857', null, undefined], ['37487862', null, undefined], ['37487864', null, undefined]]);
  const body = Hls.uploadBody({ source: 'chessable', vimeoId: '1133955738', markers: ohne.markers });
  assert.ok(body.markers.every((m) => !('startSec' in JSON.parse(JSON.stringify(m)))), 'startSec fehlt im Upload');
  const mit = Src.chessableListVideo({ list: { videoInformation: { providerName: 'vimeo', providerId: '1133955738' },
    data: [{ id: 2, name: 'B', videoStart: '1:05' }, { id: 1, name: 'A', videoStart: 0 }] } });
  assert.deepStrictEqual(mit.markers.map((m) => [m.id, m.startSec, m.endSec]), [['1', 0, 65], ['2', 65, undefined]]);
});

test('Anzeige: Prozent, MB, Restzeit, Warteschlange, Fehler', () => {
  const t = (k, p) => k + (p ? ' ' + JSON.stringify(p) : '');
  const txt = Status.text({ running: true, current: { item: { title: 'Intro', vimeoId: '1' }, phase: 'download', totalSec: 600, loadedSec: 150, bytesSent: 10 * 1048576, etaSec: 465, height: 1080 },
    queue: [{ durationSec: 300 }, {}], done: [{}], errors: [{ title: 'X', error: 'boom' }] }, t);
  assert.match(txt, /▶ Intro/);
  assert.match(txt, /video\.progress \{"percent":25,"mb":10,"eta":"7:45","height":1080\}/);
  assert.match(txt, /video\.queue \{"count":2,"time":"12:45"\}/);
  assert.match(txt, /video\.errors \{"count":1,"title":"X","error":"boom"\}/);
  assert.match(Status.text({ queue: [], done: [], errors: [], stopReason: 'auth' }, t), /video\.err\.auth/);
  // v1.88.3: der Live-Stand „Warteschlange jetzt: 0" steht auch ohne laufendes Video da (getrennt von „Letzter Klick: …").
  assert.match(Status.text({ queue: [], done: [{}], errors: [] }, t), /video\.queueEmpty/);
  assert.strictEqual(Status.dauer(3725), '1:02:05');
});

// ---- ganzer Lauf gegen nachgebautes Vimeo + RookHub ----

function bytes(n, seed) { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 7) & 255; return b; }

function welt(opts) {
  const o = opts || {};
  const MiB = 1024 * 1024;
  // Bild: Init + 5 Segmente à 3 MiB (= 15 MiB+ → zwei 8-MiB-Stücke + Rest), Ton: Init + 5 kleine Segmente; je Segment 6 s.
  const vSeg = [bytes(900, 1)].concat([2, 3, 4, 5, 6].map((s) => bytes(3 * MiB, s)));
  const aSeg = [bytes(600, 9)].concat([10, 11, 12, 13, 14].map((s) => bytes(100000, s)));
  const media = (name, segs) => ['#EXTM3U', '#EXT-X-MAP:URI="seg/' + name + '-0.mp4?s=1"']
    .concat(...segs.slice(1).map((_, i) => ['#EXTINF:6.0,', 'seg/' + name + '-' + (i + 1) + '.mp4?s=1'])).concat(['#EXT-X-ENDLIST']).join('\n');
  const master = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",DEFAULT=YES,URI="aud/media.m3u8?s=1"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1920x1080,AUDIO="a"', 'vid/media.m3u8?s=1',
    '#EXT-X-STREAM-INF:BANDWIDTH=500,RESOLUTION=640x360,AUDIO="a"', 'low/media.m3u8?s=1'].join('\n');
  const config = { request: { files: { hls: { default_cdn: 'ak', cdns: { ak: { avc_url: 'https://vod.vimeocdn.com/x/master.m3u8?s=1' } } } },
    text_tracks: [{ lang: 'en-x-autogen', kind: 'captions', url: 'https://captions.vimeo.com/c/1' }] }, video: { title: 'Intro', duration: 30, height: 1080 } };

  const zaehler = { seg: 0, vimeo: [] };
  const server = { uploads: new Map(), next: 1, known: new Set(), puts: [], failPutsAfter: o.failPutsAfter, subtitles: {} };
  const resp = (status, body, headers) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => (headers || {})[k] || null },
    text: async () => (typeof body === 'string' ? body : body == null ? '' : JSON.stringify(body)),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  });
  const upStatus = (u) => ({ uploadId: u.id, state: u.state, received: { video: u.data.video.length, audio: u.data.audio.length }, subtitles: Object.keys(u.subs), videoId: u.videoId || null, alreadyExists: false });
  const concat = (a, b) => { const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; };

  async function fetch(url, init) {
    const u = new URL(url);
    if (o.haengt && o.haengt(u, init)) { zaehler.haengt = (zaehler.haengt || 0) + 1; return new Promise(() => {}); }   // antwortet nie
    if (u.host.endsWith('vimeo.com') || u.host.endsWith('vimeocdn.com')) {
      zaehler.vimeo.push(u.pathname);
      if (o.vimeoFail) { const r = o.vimeoFail(u, resp, zaehler); if (r) return r; }
      if (/^\/video\/(1033725246|2000000\d{3})\/config$/.test(u.pathname)) return resp(200, config);
      if (u.host === 'captions.vimeo.com') return resp(200, 'WEBVTT\n\n00:00.000 --> 00:01.000\nHallo\n');
      if (u.pathname.endsWith('/master.m3u8')) return resp(200, master);
      if (u.pathname.endsWith('/vid/media.m3u8')) return resp(200, media('v', vSeg));
      if (u.pathname.endsWith('/aud/media.m3u8')) return resp(200, media('a', aSeg));
      const m = /seg\/([va])-(\d+)\.mp4$/.exec(u.pathname);
      if (m) { zaehler.seg++; return resp(200, (m[1] === 'v' ? vSeg : aSeg)[Number(m[2])]); }
      return resp(404, '');
    }
    assert.strictEqual(u.origin, 'https://rookhub.test');
    if (init.headers.Authorization === 'Bearer rkh_alt') return resp(401, '');
    assert.strictEqual(init.headers.Authorization, 'Bearer rkh_test');
    const p = u.pathname;
    if (server.revokeAfterPuts != null && server.puts.length >= server.revokeAfterPuts) return resp(401, '');
    if (p === '/api/extension/videos/lookup' && o.lookup) {
      server.lookups = (server.lookups || 0) + 1;
      assert.strictEqual(u.searchParams.get('source'), 'chessly');
      return resp(200, Object.assign({ needsProof: true }, o.lookup));
    }
    if (p === '/api/extension/videos/claim' && o.lookup) {
      server.claim = JSON.parse(init.body);
      return o.claimStatus && o.claimStatus !== 200 ? resp(o.claimStatus, { message: 'nein' }) : resp(200, { state: 'done', videoId: 88 });
    }
    if (p === '/api/extension/videos/unexpected-response') {
      (server.reports = server.reports || []).push(JSON.parse(init.body));
      return o.reportStatus ? resp(o.reportStatus, '') : resp(200, { ok: true });
    }
    if (p === '/api/extension/videos/known' && server.knownFail) return resp(server.knownFail, '');
    if (p === '/api/extension/videos/known') { const b = JSON.parse(init.body); return resp(200, { known: b.vimeoIds.filter((x) => server.known.has(x)) }); }
    if (p === '/api/extension/videos/uploads' && init.method === 'POST') {
      const b = JSON.parse(init.body);
      server.lastMeta = b;
      for (const up of server.uploads.values()) if (up.vimeoId === b.vimeoId && up.state === 'uploading') return resp(200, upStatus(up));
      for (const up of server.uploads.values()) if (up.vimeoId === b.vimeoId && up.state === 'done') return resp(200, { state: 'done', videoId: up.videoId, alreadyExists: true });
      const up = { id: 'u' + (server.next++), vimeoId: b.vimeoId, state: 'uploading', data: { video: new Uint8Array(0), audio: new Uint8Array(0) }, subs: {} };
      server.uploads.set(up.id, up);
      return resp(200, upStatus(up));
    }
    let m = /^\/api\/extension\/videos\/uploads\/([^/]+)(\/.*)?$/.exec(p);
    const up = m && server.uploads.get(decodeURIComponent(m[1]));
    if (!up) return resp(404, { message: 'no upload' });
    const rest = m[2] || '';
    if (!rest && init.method === 'GET') return resp(200, upStatus(up));
    if (!rest && init.method === 'DELETE') { server.uploads.delete(up.id); return resp(204, ''); }
    if (rest === '/subtitles') { up.subs[u.searchParams.get('lang')] = init.body; return resp(204, ''); }
    if (rest === '/complete') { up.state = 'done'; up.videoId = 77; server.known.add(up.vimeoId); return resp(202, { state: 'processing' }); }
    m = /^\/tracks\/(video|audio)$/.exec(rest);
    if (m) {
      if (server.failPutsAfter != null && server.puts.length >= server.failPutsAfter) return resp(500, { message: 'kaputt' });
      const off = Number(u.searchParams.get('offset'));
      const cur = up.data[m[1]];
      assert.ok(init.body.length <= 8 * 1024 * 1024, 'Stück zu groß');
      if (off > cur.length) return resp(409, { code: 'offset_mismatch', received: cur.length });
      if (off < cur.length) return resp(200, { received: cur.length });
      up.data[m[1]] = concat(cur, init.body);
      server.puts.push({ track: m[1], offset: off, len: init.body.length });
      return resp(200, { received: up.data[m[1]].length });
    }
    return resp(404, '');
  }

  let uhr = 1700000000000, geschlafen = 0;
  const store = {};
  const archiv = createVideoArchiv({
    Hls, Pacing, Queue, fetch,
    storeGet: async (k) => (store[k] == null ? undefined : JSON.parse(JSON.stringify(store[k]))),
    storeSet: async (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); if (o.onSave && obj.rcVideoArchiv) o.onSave(obj.rcVideoArchiv); },
    rookhubConfig: async () => ({ url: 'https://rookhub.test', token: server.clientToken || 'rkh_test' }),
    dnrSet: async (ref) => { server.referer = ref; }, dnrClear: async () => { server.referer = null; },
    sleep: async (ms) => { uhr += ms; geschlafen += ms; await new Promise((r) => setImmediate(r)); },
    now: () => uhr,
    fetchTimeoutMs: o.fetchTimeoutMs,
  });
  const erwartet = { video: vSeg.reduce((a, b) => concat(a, b), new Uint8Array(0)), audio: aSeg.reduce((a, b) => concat(a, b), new Uint8Array(0)) };
  return { archiv, server, store, zaehler, erwartet, geschlafen: () => geschlafen, tick: (ms) => { uhr += ms; }, jetzt: () => uhr };
}

async function bisFertig(w) { for (let i = 0; i < 2000 && w.archiv.busy; i++) await new Promise((r) => setImmediate(r)); }

const ITEM = { source: 'chessly', vimeoId: '1033725246', courseId: 'c1', courseTitle: 'Kurs', chapterTitle: 'Kapitel 1', chapterNo: 1, lessonId: 'l1', lessonTitle: 'Intro', lessonNo: 1, title: 'Intro', durationSec: 30 };

test('Lauf: Video + Ton gebremst laden, in ≤ 8-MiB-Stücken hochladen, Untertitel, fertig', async () => {
  const w = welt();
  const r = await w.archiv.handle({ action: 'enqueue', items: [ITEM, ITEM], referer: 'https://chessly.com/' });
  assert.deepStrictEqual(r, { added: 1, known: 0, already: 1, total: 2 });
  await bisFertig(w);
  const up = [...w.server.uploads.values()][0];
  assert.strictEqual(up.state, 'done');
  assert.deepStrictEqual(Buffer.from(up.data.video), Buffer.from(w.erwartet.video));
  assert.deepStrictEqual(Buffer.from(up.data.audio), Buffer.from(w.erwartet.audio));
  assert.deepStrictEqual(w.server.puts.filter((p) => p.track === 'video').map((p) => p.len), [8 * 1048576, w.erwartet.video.length - 8 * 1048576]);
  assert.deepStrictEqual(Object.keys(up.subs), ['en-x-autogen']);
  assert.deepStrictEqual(w.server.lastMeta.tracks, ['video', 'audio']);
  assert.strictEqual(w.server.lastMeta.height, 1080);
  assert.strictEqual(w.server.lastMeta.lessonTitle, 'Intro');
  assert.strictEqual(w.server.referer, null, 'Referer-Regel nach dem Lauf entfernt');
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.done.length, 1);
  assert.strictEqual(st.done[0].videoId, 77);
  // 30 s Video, 15 s Vorlauf: mindestens ~15 s gewartet (nie schneller als Spielzeit), aber nicht ewig.
  assert.ok(w.geschlafen() >= 14000, 'Spielzeit-Bremse wartete nur ' + w.geschlafen() + ' ms');
  // Zweites Einreihen: RookHub kennt es schon → nichts zu tun.
  const r2 = await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  assert.strictEqual(r2.added, 0);
  assert.strictEqual(r2.known, 1);
});

test('Lauf: Upload-Fehler → „erneut" setzt beim Server-Stand fort statt neu zu laden', async () => {
  const w = welt({ failPutsAfter: 1 });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w);
  let st = w.store.rcVideoArchiv;
  assert.strictEqual(st.errors.length, 1);
  assert.match(st.errors[0].error, /kaputt/);
  const angekommen = [...w.server.uploads.values()][0].data;
  assert.ok(angekommen.video.length + angekommen.audio.length > 0);
  const segVorher = w.zaehler.seg;
  w.server.failPutsAfter = null;
  await w.archiv.handle({ action: 'retry' });
  await bisFertig(w);
  st = w.store.rcVideoArchiv;
  assert.strictEqual(st.errors.length, 0);
  assert.strictEqual(w.server.uploads.size, 1, 'derselbe Upload, nicht verworfen');
  const up = [...w.server.uploads.values()][0];
  assert.strictEqual(up.state, 'done');
  assert.deepStrictEqual(Buffer.from(up.data.video), Buffer.from(w.erwartet.video));
  assert.deepStrictEqual(Buffer.from(up.data.audio), Buffer.from(w.erwartet.audio));
  assert.ok(w.zaehler.seg - segVorher < 12, 'beim Fortsetzen nicht alle 12 Teile neu geladen (' + (w.zaehler.seg - segVorher) + ')');
});

test('Lauf: Abbrechen verwirft den Upload in RookHub', async () => {
  const w = welt();
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  for (let i = 0; i < 500 && !(w.store.rcVideoArchiv && w.store.rcVideoArchiv.current && w.store.rcVideoArchiv.current.phase === 'download'); i++) await new Promise((r) => setImmediate(r));
  assert.strictEqual(w.store.rcVideoArchiv.current.phase, 'download');
  await w.archiv.handle({ action: 'cancelAll' });
  await bisFertig(w);
  assert.strictEqual(w.server.uploads.size, 0);
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.current, null);
  assert.strictEqual(st.queue.length, 0);
  assert.strictEqual(st.errors.length, 0);
});

test('Warteschlange: keine Duplikate, Auto-Regeln', () => {
  const st = { queue: [{ source: 'chessly', vimeoId: '1' }], current: { item: { source: 'chessly', vimeoId: '2' } },
    done: [{ source: 'chessly', vimeoId: '3' }], errors: [{ source: 'chessable', vimeoId: '4' }] };
  const items = ['1', '2', '3', '4', '5', '5', 'x'].map((v) => ({ source: v === '4' ? 'chessable' : 'chessly', vimeoId: v }));
  const hand = Queue.planEnqueue(st, items);
  assert.deepStrictEqual(hand.fresh.map((i) => i.vimeoId), ['3', '4', '5']);
  assert.deepStrictEqual([hand.already, hand.invalid], [3, 1]);
  const auto = Queue.planEnqueue(st, items, { auto: true });
  assert.deepStrictEqual(auto.fresh.map((i) => i.vimeoId), ['5'], 'automatisch: kürzlich gesicherte/fehlgeschlagene nicht nochmal');
  assert.deepStrictEqual(Queue.planEnqueue({}, [{ source: 'chessly', vimeoId: '5' }, { source: 'chessable', vimeoId: '5' }]).fresh.length, 2, 'Quelle gehört zum Schlüssel');
  // Automatik beim Anschauen entfallen (v1.88.4): die Lib exportiert nur noch die Warteschlangen-Regeln.
  assert.deepStrictEqual(Object.keys(Queue).sort(), ['keyOf', 'planEnqueue']);
});

test('Lauf: automatisch eingereihtes Video wird nicht doppelt eingereiht', async () => {
  const w = welt();
  const r1 = await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/', auto: true });
  const r2 = await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/', auto: true });
  assert.strictEqual(r1.added, 1);
  assert.strictEqual(r2.added, 0);
  await bisFertig(w);
  assert.strictEqual(w.store.rcVideoArchiv.done.length, 1);
  const r3 = await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/', auto: true });
  assert.strictEqual(r3.added, 0);
});

test('Manifest: eigener Eintrag, Recht und Hintergrund-Skripte, kein lokaler Sonder-Build mehr', () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8'));
  assert.strictEqual(m.version_name, undefined, 'kein version_name (-local) im Store-Build');
  assert.ok(m.permissions.includes('declarativeNetRequestWithHostAccess'));
  const e = m.content_scripts.find((c) => c.js.includes('video-archiv-page.js'));
  assert.deepStrictEqual(e.js, ['lib/video-sources.js', 'lib/video-status.js', 'lib/video-queue.js', 'lib/vimeo-hls.js', 'video-archiv-page.js']);
  assert.deepStrictEqual(m.background.scripts.slice(-1), ['background.js']);
  for (const f of ['lib/vimeo-hls.js', 'lib/video-pacing.js', 'lib/video-queue.js', 'video-archiv.js']) assert.ok(m.background.scripts.includes(f), f);
  const bg = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8');
  assert.match(bg, /importScripts\('lib\/vimeo-hls\.js', 'lib\/video-pacing\.js', 'lib\/video-queue\.js', 'video-archiv\.js'\)/);
});

test('Lauf (v1.88.3): liegengebliebene Warteschlange (running, kein current, Worker neu) läuft beim nächsten state weiter', async () => {
  const w = welt();
  const { STATE_KEY } = require('../extension/video-archiv.js');
  w.store[STATE_KEY] = { running: true, current: null, queue: [Object.assign({ referer: 'https://chessly.com/' }, ITEM)], done: [], errors: [] };
  assert.strictEqual(w.archiv.busy, false);
  await w.archiv.handle({ action: 'state' });
  await bisFertig(w);
  const st = w.store[STATE_KEY];
  assert.strictEqual(st.queue.length, 0);
  assert.strictEqual(st.done.length, 1);
  assert.strictEqual(st.running, false);
});

test('Lauf (v1.88.3): enqueue während der Lauf endet geht nicht verloren', async () => {
  const w = welt();
  const { STATE_KEY } = require('../extension/video-archiv.js');
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  const zweit = Object.assign({}, ITEM, { vimeoId: '1033725247', title: 'Zwei' });
  // sobald das erste fertig ist, ein zweites einreihen (während run noch busy ist)
  for (let i = 0; i < 4000 && !(w.store[STATE_KEY].done || []).length; i++) await new Promise((r) => setImmediate(r));
  await w.archiv.handle({ action: 'enqueue', items: [zweit], referer: 'https://chessly.com/' });
  await bisFertig(w);
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  await bisFertig(w);
  const st = w.store[STATE_KEY];
  assert.strictEqual(st.queue.length, 0);
  // das zweite Video wurde angefasst (das Vimeo-Modell kennt nur die erste Id → 404 als Fehler), nicht liegengelassen
  assert.strictEqual(st.done.length, 1);
  assert.deepStrictEqual(st.errors.map((e) => e.vimeoId), ['1033725247']);
  assert.strictEqual(st.running, false);
});

// ---- Fähigkeits-Abfrage: Video-Funktion nur, wenn die verbundene RookHub-Instanz die Endpunkte hat (v1.87.0) ----

function probeWelt(antwort, cfg) {
  const store = {}, aufrufe = [];
  let uhr = 1700000000000;
  const archiv = createVideoArchiv({
    Hls, Pacing, Queue,
    fetch: async (url, init) => {
      aufrufe.push({ url, method: init.method, body: init.body });
      if (antwort === 'netz') throw new Error('offline');
      return { ok: antwort.status >= 200 && antwort.status < 300, status: antwort.status, headers: { get: () => null },
        text: async () => (antwort.body == null ? '' : JSON.stringify(antwort.body)) };
    },
    storeGet: async (k) => store[k], storeSet: async (o) => { Object.assign(store, o); },
    rookhubConfig: async () => (cfg === undefined ? { url: 'https://rookhub.test/', token: 'rkh_abcdefgh12345678' } : cfg),
    dnrSet: async () => {}, dnrClear: async () => {}, sleep: async () => {}, now: () => uhr,
  });
  return { archiv, store, aufrufe, vor: (ms) => { uhr += ms; } };
}

test('Verfügbar: 200 auf videos/known (leere Liste) → an, gemerkt, nach Ablauf bzw. force neu gefragt', async () => {
  const w = probeWelt({ status: 200, body: { known: [] } });
  assert.deepStrictEqual(await w.archiv.handle({ action: 'available' }), { available: true, reason: 'ok' });
  assert.deepStrictEqual(w.aufrufe.map((a) => [a.url, a.method, JSON.parse(a.body)]),
    [['https://rookhub.test/api/extension/videos/known', 'POST', { source: 'chessly', vimeoIds: [] }]]);
  await w.archiv.handle({ action: 'available' });
  assert.strictEqual(w.aufrufe.length, 1, 'zweite Frage aus dem Speicher');
  w.vor(7 * 60 * 60 * 1000);
  await w.archiv.handle({ action: 'available' });
  assert.strictEqual(w.aufrufe.length, 2, 'nach 6 h neu gefragt');
  await w.archiv.handle({ action: 'available', force: true });
  assert.strictEqual(w.aufrufe.length, 3);
});

test('Gastprofil (v1.87.1): Fähigkeit und Upload laufen mit dem Gast-Token', async () => {
  const g = probeWelt({ status: 200, body: { known: [] } }, { url: 'https://rookhub.test', token: 'rkh_gast12345678', guest: true });
  assert.deepStrictEqual(await g.archiv.handle({ action: 'available' }), { available: true, reason: 'ok' });
  assert.strictEqual(g.aufrufe.length, 1);
});

test('Nicht verfügbar: ohne Verbindung, älteres RookHub (404), ohne Speicherort (503), Token ungültig, Netz', async () => {
  const ohne = probeWelt({ status: 200 }, null);
  assert.deepStrictEqual(await ohne.archiv.handle({ action: 'available' }), { available: false, reason: 'not_connected' });
  assert.strictEqual(ohne.aufrufe.length, 0);
  const leer = probeWelt({ status: 200 }, { url: 'https://rookhub.test' });
  assert.strictEqual((await leer.archiv.handle({ action: 'available' })).reason, 'not_connected', 'Adresse ohne Token/Gast');
  assert.strictEqual((await probeWelt({ status: 404 }).archiv.handle({ action: 'available' })).reason, 'too_old');
  assert.strictEqual((await probeWelt({ status: 503, body: { code: 'videos_not_configured' } }).archiv.handle({ action: 'available' })).reason, 'not_configured');
  assert.strictEqual((await probeWelt({ status: 401 }).archiv.handle({ action: 'available' })).reason, 'auth');
  const netz = probeWelt('netz');
  assert.deepStrictEqual(await netz.archiv.handle({ action: 'available' }), { available: false, reason: 'error' });
  netz.vor(3 * 60 * 1000);
  await netz.archiv.handle({ action: 'available' });
  assert.strictEqual(netz.aufrufe.length, 2, 'Netzfehler wird bald erneut gefragt');
});

test('Kursseite (v1.88.4): course fragt RookHub, älteres RookHub (404) → items null', async () => {
  const w = welt();
  assert.deepStrictEqual(await w.archiv.handle({ action: 'course', source: 'chessable', courseId: '207313' }), { items: null });
});

test('Schon in RookHub (v1.88.3): erneutes Sichern von Hand schickt nur die Metadaten (claim ohne Nachweis), automatisch nicht', async () => {
  const w = welt({ lookup: { available: false, mine: true } });
  w.server.known.add('1033725246');
  const r = await w.archiv.handle({ action: 'enqueue', items: [Object.assign({}, ITEM, { markers: [{ id: '1', title: 'A', startSec: null }] })], referer: 'https://chessly.com/' });
  assert.strictEqual(r.added, 0);
  assert.strictEqual(r.known, 1);
  const c = w.server.claim;
  assert.ok(c, 'claim geschickt');
  assert.strictEqual(c.vimeoId, '1033725246');
  assert.strictEqual(c.proof, undefined);
  assert.deepStrictEqual(c.markers, [{ id: '1', title: 'A' }]);
  w.server.claim = null;
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/', auto: true });
  assert.strictEqual(w.server.claim, null, 'Automatik frischt nichts auf');
});

// ---- Video liegt schon auf RookHub (anderer Nutzer): sofort übernehmen statt laden (v1.87.0, lookup + claim) ----

const crypto = require('node:crypto');

test('Teilen: available → nur erstes Video-Segment laden, SHA-256 als Nachweis, claim, kein Upload', async () => {
  const w = welt({ lookup: { available: true, mine: false, durationSec: 30 } });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w);
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.errors.length, 0);
  assert.strictEqual(st.done.length, 1);
  assert.strictEqual(st.done[0].claimed, true);
  assert.strictEqual(st.done[0].videoId, 88);
  assert.strictEqual(w.zaehler.seg, 1, 'nur das erste Segment der Video-Spur');
  assert.strictEqual(w.server.uploads.size, 0, 'kein Upload angelegt');
  assert.strictEqual(w.server.puts.length, 0);
  const c = w.server.claim;
  assert.strictEqual(c.source, 'chessly');
  assert.strictEqual(c.vimeoId, '1033725246');
  assert.strictEqual(c.lessonId, 'l1');
  assert.strictEqual(c.courseTitle, 'Kurs');
  assert.strictEqual(c.title, 'Intro');
  const erstes = w.erwartet.video.subarray(0, 900);
  assert.strictEqual(c.proof.firstSegmentSha256, crypto.createHash('sha256').update(erstes).digest('hex'));
  assert.strictEqual(c.proof.firstSegmentBytes, 900);
  assert.strictEqual(c.proof.durationSec, 30);
  assert.match(Status.text(st, (k, p) => k + JSON.stringify(p || {})), /video\.claimed\{"count":1,"title":"Intro"\}/);
});

test('Teilen: claim 403 (falscher Nachweis) → normal laden und hochladen', async () => {
  const w = welt({ lookup: { available: true, mine: false }, claimStatus: 403 });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w);
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.errors.length, 0);
  assert.strictEqual(st.done[0].claimed, false);
  assert.deepStrictEqual(Array.from(w.server.uploads.values())[0].data.video, w.erwartet.video, 'ganzes Video hochgeladen');
});

test('Teilen: mine → nichts laden; nicht vorhanden bzw. älteres RookHub (404) → normaler Weg', async () => {
  const mine = welt({ lookup: { available: true, mine: true } });
  await mine.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(mine);
  assert.strictEqual(mine.zaehler.seg, 0);
  assert.strictEqual(mine.server.claim.proof, undefined, 'nur Metadaten auffrischen (v1.88.3), kein Nachweis');
  assert.strictEqual(mine.store.rcVideoArchiv.done[0].skipped, true);
  const nein = welt({ lookup: { available: false, mine: false } });
  await nein.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(nein);
  assert.strictEqual(nein.server.claim, undefined);
  assert.strictEqual(nein.server.uploads.size, 1);
  const alt = welt();   // kein lookup-Endpunkt → 404
  await alt.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(alt);
  assert.strictEqual(alt.store.rcVideoArchiv.errors.length, 0);
  assert.strictEqual(alt.store.rcVideoArchiv.done.length, 1);
});

test('Hintergrund-Verdrahtung: echter Token vor Gast, Gast nur für dieselbe Instanz', async () => {
  const { install } = require('../extension/video-archiv.js');
  async function frage(store) {
    const aufrufe = [];
    let horcher = null;
    const altFetch = globalThis.fetch, altChrome = globalThis.chrome;
    globalThis.fetch = async (url, init) => { aufrufe.push({ url, auth: init.headers.Authorization }); return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{"known":[]}' }; };
    globalThis.chrome = {
      runtime: { id: 'x', onMessage: { addListener: (fn) => { horcher = fn; } }, onStartup: { addListener() {} }, getPlatformInfo() {} },
      storage: { local: { get: (k, cb) => cb({ [k]: store[k] }), set: (o, cb) => { Object.assign(store, o); if (cb) cb(); } } },
    };
    try {
      install();
      const r = await new Promise((res) => horcher({ type: 'rc-video', action: 'available' }, { id: 'x' }, res));
      return { r, aufrufe };
    } finally { globalThis.fetch = altFetch; globalThis.chrome = altChrome; }
  }
  const gast = { url: 'https://rookhub.oberschmid.homes', token: 'rkh_gast' };
  let x = await frage({ rookhubGuest: gast });
  assert.strictEqual(x.r.available, true);
  assert.deepStrictEqual(x.aufrufe.map((a) => [a.url, a.auth]), [['https://rookhub.oberschmid.homes/api/extension/videos/known', 'Bearer rkh_gast']]);
  x = await frage({ rookhubConfig: { url: 'https://andere.test', token: 'rkh_echt' }, rookhubGuest: gast });
  assert.strictEqual(x.aufrufe[0].auth, 'Bearer rkh_echt');
  x = await frage({ rookhubConfig: { url: 'https://andere.test' }, rookhubGuest: gast });
  assert.deepStrictEqual(x.r, { available: false, reason: 'not_connected' }, 'Gast einer anderen Instanz zählt nicht');
});

test('Pause (v1.88.5): anhalten ohne Verwerfen, Fortsetzen lädt weiter', async () => {
  const w = welt();
  w.store.rcVideoArchiv = { running: true, queue: [ITEM], current: null, done: [], errors: [] };
  const p = await w.archiv.handle({ action: 'pause' });
  assert.strictEqual(p.running, false);
  assert.strictEqual(p.stopReason, 'paused');
  assert.strictEqual(p.queue.length, 1, 'nichts verworfen');
  await w.archiv.handle({ action: 'resume' });
  await bisFertig(w);
  assert.strictEqual(w.store.rcVideoArchiv.done.length, 1);
});

// ---- Anfragen, auf die niemand antwortet ----
const bis = async (fn) => { for (let i = 0; i < 2000 && !fn(); i++) await new Promise((r) => setImmediate(r)); assert.ok(fn(), 'nicht eingetreten: ' + fn); };
const HAENGER = {
  'Vimeo-Config': (u) => /\/config$/.test(u.pathname),
  'Vimeo-Segment': (u) => /seg\/v-2\.mp4$/.test(u.pathname),
  'Stück an RookHub': (u, i) => i.method === 'PUT' && /\/tracks\/video$/.test(u.pathname),
  'Untertitel an RookHub': (u) => /\/subtitles$/.test(u.pathname),
  'Abfrage nach dem Hochladen': (u, i) => i.method === 'GET' && /\/uploads\/[^/]+$/.test(u.pathname),
};

test('hängende Anfrage: Pause hält sofort an und behält den Stand, Fortsetzen lädt das Video fertig', async () => {
  for (const [wo, haengt] of Object.entries(HAENGER)) {
    let an = true;
    const w = welt({ haengt: (u, i) => an && haengt(u, i) });
    await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
    await bis(() => w.zaehler.haengt > 0);
    await w.archiv.handle({ action: 'pause' });
    await bis(() => !w.archiv.busy);
    const st = w.store.rcVideoArchiv;
    assert.deepStrictEqual([st.running, st.stopReason, st.errors.length, !!st.current], [false, 'paused', 0, true], wo);
    an = false;
    await w.archiv.handle({ action: 'resume' });
    await bis(() => w.store.rcVideoArchiv.done.length === 1);
    const up = [...w.server.uploads.values()];
    assert.strictEqual(up.length, 1, wo);
    assert.deepStrictEqual(Buffer.from(up[0].data.video), Buffer.from(w.erwartet.video), wo);
  }
});

test('hängende Anfrage: Abbrechen beendet den Lauf und verwirft den Upload in RookHub', async () => {
  const w = welt({ haengt: HAENGER['Stück an RookHub'] });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bis(() => w.zaehler.haengt > 0);
  await w.archiv.handle({ action: 'cancelAll' });
  await bis(() => !w.archiv.busy);
  assert.strictEqual(w.server.uploads.size, 0);
  const st = w.store.rcVideoArchiv;
  assert.deepStrictEqual([st.current, st.queue.length, st.errors.length], [null, 0, 0]);
});

test('Pause und gleich danach Fortsetzen: der Lauf bleibt nicht stehen, der Upload wird nicht verworfen', async () => {
  let an = true;
  const w = welt({ haengt: (u, i) => an && HAENGER['Vimeo-Segment'](u, i) });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bis(() => w.zaehler.haengt > 0);
  an = false;
  await Promise.all([w.archiv.handle({ action: 'pause' }), w.archiv.handle({ action: 'resume' })]);
  await bis(() => w.store.rcVideoArchiv.done.length === 1);
  assert.strictEqual(w.server.next, 2, 'nur EIN Upload angelegt');
});

test('niemand antwortet: nach der Zeitgrenze ein zweiter Versuch, dann gilt das Video als gescheitert; die Abfrage des Popups endet auch', async () => {
  const w = welt({ haengt: HAENGER['Vimeo-Config'], fetchTimeoutMs: 20 });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await new Promise((r) => setTimeout(r, 200));
  await bis(() => !w.archiv.busy);
  assert.strictEqual(w.zaehler.haengt, 2);
  assert.match(w.store.rcVideoArchiv.errors[0].error, /timeout/);
});

// ---- Pausier-Schutz (v1.88.6): unerwartete Anbieter-Antworten → sofort anhalten, nicht wiederholen, an RookHub melden ----
const ITEM2 = Object.assign({}, ITEM, { vimeoId: '2000000002', title: 'Zwei', lessonId: 'l2' });
const ITEM3 = Object.assign({}, ITEM, { vimeoId: '2000000003', title: 'Drei', lessonId: 'l3' });
const anfragenAn = (w, re) => w.zaehler.vimeo.filter((p) => re.test(p)).length;

test('Pausier-Schutz: Erkennung (classifyResponse), Retry-After, bereinigter Antwortanfang', () => {
  const c = (r) => Hls.classifyResponse(r);
  for (const s of [401, 403, 429]) assert.deepStrictEqual(c({ status: s, kind: 'bytes' }), { reason: 'http', block: true, retry: false });
  assert.deepStrictEqual(c({ status: 503, kind: 'json' }), { reason: 'http', block: false, retry: true });
  for (const s of [404, 410]) assert.deepStrictEqual(c({ status: s, kind: 'm3u8' }), { reason: 'http', block: false, retry: false });
  assert.strictEqual(c({ status: 200, kind: 'json', text: '<!DOCTYPE html><p>x</p>' }).reason, 'html');
  assert.strictEqual(c({ status: 200, kind: 'm3u8', contentType: 'text/html', text: '<title>Just a moment...</title>' }).reason, 'challenge');
  assert.strictEqual(c({ status: 403, kind: 'json', contentType: 'text/html', text: '<div class="cf-turnstile">' }).reason, 'challenge');
  assert.strictEqual(c({ status: 200, kind: 'json', redirected: true, finalUrl: 'https://vimeo.com/log_in', text: '{}' }).reason, 'login');
  assert.strictEqual(c({ status: 200, kind: 'json', redirected: true, finalUrl: 'https://vimeo.com/video/1', text: '{}' }), null, 'andere Umleitung ist in Ordnung');
  assert.strictEqual(c({ status: 200, kind: 'json', redirected: true, finalUrl: 'https://vimeo.com/login?next=1', text: '{}' }).reason, 'login');
  assert.strictEqual(c({ status: 200, kind: 'json', text: '' }).reason, 'empty');
  assert.strictEqual(c({ status: 200, kind: 'json', text: '{kaputt' }).reason, 'json');
  assert.strictEqual(c({ status: 200, kind: 'm3u8', text: 'hallo' }).reason, 'format');
  assert.strictEqual(c({ status: 200, kind: 'bytes', byteLength: 0 }).reason, 'empty');
  assert.strictEqual(c({ status: 200, kind: 'bytes', contentType: 'application/json', byteLength: 5 }).reason, 'content_type');
  assert.strictEqual(c({ status: 200, kind: 'bytes', contentType: 'video/mp4', byteLength: 5 }), null);
  assert.strictEqual(c({ status: 206, kind: 'm3u8', text: '#EXTM3U' }), null);
  assert.strictEqual(Hls.retryAfterSec('120'), 120);
  assert.strictEqual(Hls.retryAfterSec(new Date(1000 + 30000).toUTCString(), 1000), 30);
  assert.strictEqual(Hls.retryAfterSec(null), null);
  const s = Hls.cleanSnippet('x'.repeat(10) + ' https://a.vimeocdn.com/exp=1~acl=%2F~hmac=abc/s.mp4?token=geheim mail ich@example.org von 10.1.2.3 Set-Cookie: sid=abc; Bearer rkh_123');
  assert.doesNotMatch(s, /geheim|hmac=abc|ich@example|10\.1\.2\.3|sid=abc|rkh_123/);
  assert.ok(Hls.cleanSnippet('y'.repeat(5000)).length <= 2000);
  assert.strictEqual(Hls.cleanUrl('https://v.vimeocdn.com/exp=1~acl=2~hmac=3/a.mp4?s=1'), 'https://v.vimeocdn.com/exp=…~acl=…~hmac=…/a.mp4');
});

test('Pausier-Schutz: 403 auf ein Segment → kein zweiter Anbieter-Abruf, alles angehalten, Stand bleibt, Meldung, Fortsetzen macht weiter', async () => {
  let einmal = true;
  const w = welt({ vimeoFail: (u, resp) => (einmal && /seg\/v-3\.mp4$/.test(u.pathname) ? ((einmal = false), resp(403, '<html>Forbidden</html>', { 'Content-Type': 'text/html' })) : null) });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM, ITEM2], referer: 'https://chessly.com/' });
  await bisFertig(w);
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.stopReason, 'provider_blocked');
  assert.deepStrictEqual([st.block.status, st.block.reason, st.block.host, st.block.resumeAfter], [403, 'http', 'vod.vimeocdn.com', null]);
  assert.match(w.zaehler.vimeo[w.zaehler.vimeo.length - 1], /seg\/v-3\.mp4$/, 'nach dem 403 kein weiterer Abruf bei Vimeo');
  assert.strictEqual(anfragenAn(w, /seg\/v-3\.mp4$/), 1);
  assert.ok(st.current && st.current.uploadId, 'laufendes Video samt Upload behalten');
  assert.strictEqual(st.queue.length, 1, 'Warteschlange behalten');
  assert.strictEqual(st.errors.length, 0);
  assert.strictEqual(w.server.reports.length, 1);
  const rep = w.server.reports[0];
  assert.deepStrictEqual([rep.source, rep.vimeoId, rep.status, rep.reason, rep.blocked, rep.host, rep.courseId], ['chessly', '1033725246', 403, 'http', true, 'vod.vimeocdn.com', 'c1']);
  assert.doesNotMatch(rep.url, /\?/);
  // Kein automatisches Wiederaufnehmen: state/wake und neues Einreihen starten nichts.
  await w.archiv.handle({ action: 'state' });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM3], referer: 'https://chessly.com/' });
  await bisFertig(w);
  assert.strictEqual(w.store.rcVideoArchiv.running, false);
  assert.strictEqual(w.store.rcVideoArchiv.queue.length, 2);
  const uploadVorher = w.store.rcVideoArchiv.current.uploadId;
  await w.archiv.handle({ action: 'resume' });
  await bisFertig(w);
  const st2 = w.store.rcVideoArchiv;
  assert.strictEqual(st2.done.length, 3);
  assert.strictEqual(st2.block, null);
  assert.strictEqual(w.server.uploads.size, 3, 'derselbe Upload fortgesetzt, kein zusätzlicher');
  assert.strictEqual(w.server.uploads.get(uploadVorher).state, 'done');
});

test('Pausier-Schutz: 429 mit Retry-After → angehalten, Fortsetzen erst danach', async () => {
  let n = 0;
  const w = welt({ vimeoFail: (u, resp) => (/\/config$/.test(u.pathname) && n++ === 0 ? resp(429, 'slow down', { 'Retry-After': '120' }) : null) });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w);
  let st = w.store.rcVideoArchiv;
  assert.strictEqual(st.stopReason, 'provider_blocked');
  assert.strictEqual(st.block.status, 429);
  assert.strictEqual(st.block.resumeAfter, st.block.at + 120000);
  assert.strictEqual(anfragenAn(w, /\/config$/), 1, 'kein zweiter Config-Abruf');
  const r = await w.archiv.handle({ action: 'resume' });
  assert.strictEqual(r.resumeRefused, true);
  await bisFertig(w);
  assert.strictEqual(anfragenAn(w, /\/config$/), 1);
  w.tick(121000);
  await w.archiv.handle({ action: 'resume' });
  await bisFertig(w);
  st = w.store.rcVideoArchiv;
  assert.strictEqual(st.done.length, 1);
});

test('Pausier-Schutz: HTML/Cloudflare statt Playlist bzw. Login-Umleitung → sofort angehalten, kein zweiter Abruf', async () => {
  for (const [fall, antwort, grund] of [
    ['challenge', (resp) => resp(200, '<!DOCTYPE html><title>Just a moment...</title>', { 'Content-Type': 'text/html' }), 'challenge'],
    ['login', (resp) => Object.assign(resp(200, '{}'), { redirected: true, url: 'https://vimeo.com/login' }), 'login'],
  ]) {
    const w = welt({ vimeoFail: (u, resp) => (fall === 'login' ? /\/config$/ : /master\.m3u8$/).test(u.pathname) ? antwort(resp) : null });
    await w.archiv.handle({ action: 'enqueue', items: [ITEM, ITEM2], referer: 'https://chessly.com/' });
    await bisFertig(w);
    const st = w.store.rcVideoArchiv;
    assert.strictEqual(st.stopReason, 'provider_blocked', fall);
    assert.strictEqual(st.block.reason, grund, fall);
    assert.strictEqual(anfragenAn(w, fall === 'login' ? /\/config$/ : /master\.m3u8$/), 1, fall);
    assert.strictEqual(w.zaehler.seg, 0, fall);
    assert.strictEqual(st.queue.length, 1, fall);
  }
});

test('Pausier-Schutz: 5xx → genau eine Wiederholung; bleibt es kaputt, scheitert das Video ohne weitere Versuche', async () => {
  let n = 0;
  const w1 = welt({ vimeoFail: (u, resp) => (/\/config$/.test(u.pathname) && n++ === 0 ? resp(503, '') : null) });
  await w1.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w1);
  assert.strictEqual(w1.store.rcVideoArchiv.done.length, 1);
  assert.strictEqual(anfragenAn(w1, /\/config$/), 2);
  const w2 = welt({ vimeoFail: (u, resp) => (/\/config$/.test(u.pathname) ? resp(502, '') : null) });
  await w2.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w2);
  const st = w2.store.rcVideoArchiv;
  assert.strictEqual(anfragenAn(w2, /\/config$/), 2, 'höchstens eine Wiederholung');
  assert.strictEqual(st.errors.length, 1);
  assert.match(st.errors[0].error, /HTTP 502/);
  assert.strictEqual(st.failStreak, 1);
});

test('Pausier-Schutz: 404/leer bei zwei Videos hintereinander → angehalten (provider_streak), je Video+Art nur eine Meldung, alte RookHub (404) schadet nicht', async () => {
  const w = welt({ reportStatus: 404, vimeoFail: (u, resp) => (/\/config$/.test(u.pathname) ? (/2000000002/.test(u.pathname) ? resp(200, '') : resp(404, 'not found')) : null) });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM, ITEM2, ITEM3], referer: 'https://chessly.com/' });
  await bisFertig(w);
  let st = w.store.rcVideoArchiv;
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.stopReason, 'provider_streak');
  assert.strictEqual(st.errors.length, 2);
  assert.strictEqual(st.queue.length, 1, 'drittes Video wartet');
  assert.strictEqual(anfragenAn(w, /\/config$/), 2, 'je Video ein Abruf, keine Wiederholung');
  assert.deepStrictEqual(w.server.reports.map((r) => [r.vimeoId, r.reason, r.status]), [['1033725246', 'http', 404], ['2000000002', 'empty', 200]]);
  // Fehlgeschlagene erneut: gleiche Fehler werden nicht noch einmal gemeldet.
  await w.archiv.handle({ action: 'retry' });
  await bisFertig(w);
  st = w.store.rcVideoArchiv;
  assert.strictEqual(w.server.reports.length, 2);
});

test('Lauf (v1.88.6): enqueue während eines laufenden Videos — Fortschritts-Saves überschreiben die Warteschlange nicht', async () => {
  const beobachtet = [];
  let zaehlen = false;
  const w = welt({ onSave: (s) => { if (zaehlen && s.current && s.current.item.vimeoId === ITEM.vimeoId) beobachtet.push(s.queue.length); } });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  for (let i = 0; i < 2000 && !(w.store.rcVideoArchiv.current && w.store.rcVideoArchiv.current.phase === 'download'); i++) await new Promise((r) => setImmediate(r));
  assert.strictEqual(w.store.rcVideoArchiv.current.phase, 'download');
  const viele = Array.from({ length: 28 }, (_, i) => Object.assign({}, ITEM, { vimeoId: String(2000000100 + i), title: 'V' + i, lessonId: 'x' + i }));
  const r = await w.archiv.handle({ action: 'enqueue', items: viele, referer: 'https://chessly.com/' });
  assert.strictEqual(r.added, 28);
  zaehlen = true;
  for (let i = 0; i < 20000 && w.archiv.busy; i++) await new Promise((res) => setImmediate(res));
  await bisFertig(w);
  assert.ok(beobachtet.length >= 2, 'Fortschritt des ersten Videos wurde gespeichert (' + beobachtet.length + ')');
  assert.ok(beobachtet.every((n) => n === 28), 'Warteschlange während des ersten Videos: ' + beobachtet.join(','));
  const st = w.store.rcVideoArchiv;
  assert.strictEqual(st.queue.length, 0);
  assert.strictEqual(st.done.length, 29, 'alle abgearbeitet');
});

test('Warteschlange bearbeiten (v1.88.8): entfernen, vorziehen, nur Warteschlange leeren, einen Fehlgeschlagenen erneut', async () => {
  const w = welt();
  const cur = { item: ITEM, phase: 'download' };
  w.store.rcVideoArchiv = { running: false, stopReason: 'paused', queue: [ITEM2, ITEM3], current: cur, done: [], errors: [{ item: Object.assign({}, ITEM, { vimeoId: '2000000009' }), vimeoId: '2000000009', source: 'chessly', error: 'x' }] };
  let st = await w.archiv.handle({ action: 'moveFirst', key: 'chessly:2000000003' });
  assert.deepStrictEqual(st.queue.map((x) => x.vimeoId), ['2000000003', '2000000002']);
  st = await w.archiv.handle({ action: 'remove', key: 'chessly:2000000002' });
  assert.deepStrictEqual(st.queue.map((x) => x.vimeoId), ['2000000003']);
  st = await w.archiv.handle({ action: 'remove', key: 'chessly:1033725246' });
  assert.strictEqual(st.current.item.vimeoId, '1033725246', 'das laufende Video bleibt (eigenes Abbrechen)');
  st = await w.archiv.handle({ action: 'clearQueue' });
  assert.strictEqual(st.queue.length, 0);
  assert.ok(st.current, 'Warteschlange leeren lässt das laufende Video stehen');
  const r = await w.archiv.handle({ action: 'retryOne', key: 'chessly:2000000009' });
  assert.strictEqual(r.added, 1);
  assert.strictEqual(w.store.rcVideoArchiv.errors.length, 0);
  assert.deepStrictEqual(w.store.rcVideoArchiv.queue.map((x) => x.vimeoId), ['2000000009']);
});

test('Fehlgeschlagene erneut: Einträge samt Upload-Stand bleiben, bis sie eingereiht sind', async () => {
  const fehler = (id, resume) => ({ item: Object.assign({}, ITEM, { vimeoId: id }), source: 'chessly', vimeoId: id, error: 'HTTP 502', resume });
  const stand = { uploadId: 'u1', video: 100, audio: 50 };
  for (const [status, aktion] of [[401, 'retry'], [500, 'retry'], [401, 'retryOne'], [500, 'retryOne']]) {
    const w = welt();
    w.server.knownFail = status;
    w.store.rcVideoArchiv = { running: false, queue: [], current: null, done: [], errors: [fehler('2000000009', stand), fehler('2000000008', null)] };
    await assert.rejects(w.archiv.handle({ action: aktion, key: 'chessly:2000000009' }), aktion + ' ' + status);
    assert.deepStrictEqual(w.store.rcVideoArchiv.errors.map((e) => [e.vimeoId, e.resume]), [['2000000009', stand], ['2000000008', null]], aktion + ' ' + status);
    assert.strictEqual(w.store.rcVideoArchiv.queue.length, 0);
  }
  // Danach klappt es: eingereiht mit Upload-Stand, aus der Fehlerliste raus. Was RookHub schon kennt, ist erledigt.
  const w = welt();
  w.server.known.add('2000000008');
  w.store.rcVideoArchiv = { running: false, stopReason: 'provider_blocked', queue: [], current: null, done: [], errors: [fehler('2000000009', stand), fehler('2000000008', null)] };
  const r = await w.archiv.handle({ action: 'retry' });
  assert.deepStrictEqual([r.added, r.known], [1, 1]);
  assert.deepStrictEqual(w.store.rcVideoArchiv.errors, []);
  assert.deepStrictEqual(w.store.rcVideoArchiv.queue.map((x) => [x.vimeoId, x._resume]), [['2000000009', stand]]);
});

test('Von der Seite neu eingereiht: ein Fehlgeschlagener behält seinen Upload-Stand; schon Wartendes bleibt nicht als Fehler stehen', async () => {
  const w = welt();
  const stand = { uploadId: 'u1', video: 100, audio: 50 };
  const e = (it, resume) => ({ item: it, source: it.source, vimeoId: it.vimeoId, error: 'x', resume });
  w.store.rcVideoArchiv = { running: false, stopReason: 'provider_blocked', queue: [ITEM3], current: null, done: [], errors: [e(ITEM2, stand), e(ITEM3, null)] };
  await w.archiv.handle({ action: 'enqueue', items: [ITEM2, ITEM3], referer: 'https://chessly.com/' });
  const st = w.store.rcVideoArchiv;
  assert.deepStrictEqual(st.queue.map((x) => [x.vimeoId, x._resume || null]), [[ITEM3.vimeoId, null], [ITEM2.vimeoId, stand]]);
  assert.deepStrictEqual(st.errors, []);
});

test('Dauer aus den Kursdaten (v1.88.8): chessly liefert sie, Chessables getList (bisher) nicht', () => {
  assert.strictEqual(Src.chesslyVideo({ videoVimeoId: '879509094', videoDurationSec: 611 }).durationSec, 611);
  const ohne = Src.chessableListVideo({ list: { videoInformation: { providerName: 'vimeo', providerId: '1133955738', id: 1 }, title: 'Intro', data: [] } });
  assert.strictEqual(ohne.durationSec, undefined);
  const mit = Src.chessableListVideo({ list: { videoInformation: { providerName: 'vimeo', providerId: '1133955738', duration: 754 }, title: 'Intro', data: [] } });
  assert.strictEqual(mit.durationSec, 754);
});

test('RookHub-Token ungültig (v1.89.0): alles angehalten, laufendes Video samt Upload bleibt; nach dem Erneuern macht Fortsetzen dort weiter', async () => {
  const w = welt();
  w.server.revokeAfterPuts = 1;
  const zweites = Object.assign({}, ITEM, { vimeoId: '2000000001', title: 'Zwei' });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM, zweites], referer: 'https://chessly.com/' });
  await bisFertig(w);
  let st = w.store.rcVideoArchiv;
  assert.deepStrictEqual([st.running, st.stopReason, st.errors.length, st.queue.length], [false, 'auth', 0, 1]);
  assert.strictEqual(st.current.item.vimeoId, ITEM.vimeoId);
  assert.ok(st.current.uploadId);
  // Fortsetzen mit dem weiter ungültigen Token: hält sofort wieder an, nichts geht verloren.
  w.server.revokeAfterPuts = null;
  w.server.clientToken = 'rkh_alt';
  await w.archiv.handle({ action: 'resume' });
  await bisFertig(w);
  st = w.store.rcVideoArchiv;
  assert.deepStrictEqual([st.stopReason, st.errors.length, st.queue.length, !!st.current], ['auth', 0, 1, true]);
  // Erneuert: der Token wird je Anfrage frisch gelesen.
  w.server.clientToken = null;
  const segVorher = w.zaehler.seg;
  await w.archiv.handle({ action: 'resume' });
  await bisFertig(w);
  st = w.store.rcVideoArchiv;
  assert.deepStrictEqual([st.running, st.done.length, st.errors.length, st.queue.length], [false, 2, 0, 0]);
  assert.strictEqual(w.server.uploads.size, 2, 'das angefangene Video lief im selben Upload weiter');
  assert.deepStrictEqual(Buffer.from([...w.server.uploads.values()][0].data.video), Buffer.from(w.erwartet.video));
  assert.ok(w.zaehler.seg - segVorher < 24, 'schon hochgeladene Teile nicht erneut geladen');
});

// ---- Abruftempo (v1.93.0) ----
test('Tempo: feste Stufen, Obergrenze 2x, Ungültiges → 1x; Uhr und Restzeit rechnen damit', () => {
  assert.strictEqual(Pacing.MAX_SPEED, 2);
  assert.deepStrictEqual(Pacing.SPEEDS, [0.5, 0.75, 1, 1.25, 1.5, 2]);
  for (const s of Pacing.SPEEDS) assert.strictEqual(Pacing.normalizeSpeed(s), s);
  for (const s of [2.01, 3, 16, 1e9]) assert.strictEqual(Pacing.normalizeSpeed(s), 2);
  for (const s of [undefined, null, NaN, Infinity, 0, -1, 0.1, 1.1, '2', 'x', {}, true]) assert.strictEqual(Pacing.normalizeSpeed(s), 1);
  let uhr = 0;
  const warten = (speed) => { const p = Pacing.createPacer({ leadSec: 15, now: () => uhr, speed }); p.start(0); return p.waitMs(75); };
  assert.deepStrictEqual([0.5, 1, 2, 50].map(warten), [120000, 60000, 30000, 30000]);
  assert.deepStrictEqual([0.5, 1, 2, 50].map((s) => Pacing.remainingSec(600, 300, 15, s)), [630, 315, 158, 158]);
  // Wechsel: ab jetzt im neuen Tempo; angesparte Zeit (Uhr weiter als geladen) verfällt.
  const p = Pacing.createPacer({ leadSec: 15, now: () => uhr });
  p.start(0);
  uhr += 100000;
  p.setSpeed(1, 40);
  assert.strictEqual(p.position(), 100, 'gleiches Tempo ändert nichts');
  p.setSpeed(2, 40);
  assert.strictEqual(p.position(), 40);
  assert.strictEqual(p.waitMs(75), 10000);
  uhr += 10000;
  assert.strictEqual(p.position(), 60);
  p.setSpeed(0.5, 75);   // Geladenes liegt im Vorlauf: die Uhr springt nicht nach vorn
  assert.strictEqual(p.position(), 60);
  assert.strictEqual(p.waitMs(80), 10000);
});

test('Tempo im Lauf: gilt für die ganze Warteschlange; gespeicherter Wert über 2 wird im Hintergrund begrenzt', async () => {
  const dauer = async (speed) => {
    const w = welt();
    w.store.rcVideoArchiv = { speed };
    await w.archiv.handle({ action: 'enqueue', items: [ITEM, ITEM2], referer: 'https://chessly.com/' });
    await bisFertig(w);
    assert.strictEqual(w.store.rcVideoArchiv.done.length, 2);
    return w.geschlafen();
  };
  const [halb, eins, zwei, hundert, kaputt] = [await dauer(0.5), await dauer(1), await dauer(2), await dauer(100), await dauer('schnell')];
  // Je Video 30 s − 15 s Vorlauf = 15 s Spielzeit warten, dazu feste kleine Pausen (Zufall, daher Bereiche).
  assert.ok(halb - eins > 24000, halb + ' / ' + eins);
  assert.ok(eins - zwei > 9000, eins + ' / ' + zwei);
  assert.ok(Math.abs(hundert - zwei) < 4000, 'nicht schneller als 2x: ' + hundert + ' / ' + zwei);
  assert.ok(Math.abs(kaputt - eins) < 4000);
  const w = welt();
  assert.strictEqual((await w.archiv.handle({ action: 'setSpeed', speed: 8 })).speed, 2);
  assert.strictEqual((await w.archiv.handle({ action: 'setSpeed', speed: 'x' })).speed, 1);
  assert.strictEqual((await w.archiv.handle({ action: 'setSpeed', speed: 1.25 })).speed, 1.25);
  assert.strictEqual((await w.archiv.handle({ action: 'clearList' })).speed, 1.25);
});

test('Tempo-Wechsel im laufenden Video: derselbe Lauf, nichts doppelt geladen, Restzeit sofort im neuen Tempo', async () => {
  let gewechselt = null;
  const w = welt({ onSave: (s) => {
    if (gewechselt || !s.current || s.current.phase !== 'download' || !(s.current.loadedSec >= 6)) return;
    gewechselt = w.archiv.handle({ action: 'setSpeed', speed: 0.5 });
  } });
  await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
  await bisFertig(w);
  assert.ok(gewechselt);
  const c = (await gewechselt).current;
  assert.strictEqual(c.etaSec, Pacing.remainingSec(c.totalSec, c.loadedSec, null, 0.5));
  assert.ok(w.geschlafen() > 24000, 'der Rest lief mit 0,5x: ' + w.geschlafen());
  assert.strictEqual(w.zaehler.seg, 12, 'jedes Teil genau einmal');
  assert.strictEqual(w.server.uploads.size, 1);
  assert.strictEqual(w.store.rcVideoArchiv.done.length, 1);
  assert.strictEqual(w.store.rcVideoArchiv.speed, 0.5);
});

test('Tempo: 429 (Video oder Einlesen) → zurück auf 1x mit Hinweis, langsameres Tempo bleibt; 403 ändert es nicht', async () => {
  const lauf = async (speed, status) => {
    let n = 0;
    const w = welt({ vimeoFail: (u, resp) => (/seg\/v-2\.mp4$/.test(u.pathname) && n++ === 0 ? resp(status, 'nein', { 'Retry-After': '120' }) : null) });
    await w.archiv.handle({ action: 'setSpeed', speed });
    await w.archiv.handle({ action: 'enqueue', items: [ITEM], referer: 'https://chessly.com/' });
    await bisFertig(w);
    assert.strictEqual(w.store.rcVideoArchiv.stopReason, 'provider_blocked');
    return w;
  };
  const w = await lauf(2, 429);
  assert.strictEqual(w.store.rcVideoArchiv.speed, 1);
  assert.ok(w.store.rcVideoArchiv.speedReset);
  assert.strictEqual((await w.archiv.handle({ action: 'resume' })).resumeRefused, true, 'Retry-After gilt weiter');
  assert.strictEqual((await w.archiv.handle({ action: 'setSpeed', speed: 1.5 })).speedReset, null);
  assert.strictEqual((await w.archiv.handle({ action: 'resume' })).resumeRefused, true, 'auch nach neuer Wahl');
  const langsam = (await lauf(0.5, 429)).store.rcVideoArchiv;
  assert.deepStrictEqual([langsam.speed, !!langsam.speedReset], [0.5, false]);
  assert.strictEqual((await lauf(2, 403)).store.rcVideoArchiv.speed, 2);
  const seite = welt();
  await seite.archiv.handle({ action: 'setSpeed', speed: 2 });
  const st = await seite.archiv.handle({ action: 'providerBlocked', source: 'chessable', courseId: '1', info: { status: 429, reason: 'http', block: true, host: 'www.chessable.com' } });
  assert.strictEqual(st.speed, 1);
});
