const test = require('node:test');
const assert = require('node:assert');
const { createHistoryReporter, buildStatsUrl, generateCpn } = require('../src/history-reporter');

function setup({ loggedIn = true, tracking = true } = {}) {
  let clock = 1_000_000;
  const pings = [];
  const statuses = [];
  const reporter = createHistoryReporter({
    now: () => clock,
    logger: { log() {}, warn() {} },
    isLoggedIn: async () => loggedIn,
    fetchTracking: async (id) =>
      tracking
        ? {
            playbackUrl: `https://s.youtube.com/api/stats/playback?docid=${id}&el=detailpage`,
            watchtimeUrl: `https://s.youtube.com/api/stats/watchtime?docid=${id}`,
            clientVersion: '2.20251120.01.00',
          }
        : null,
    sendPing: async (url) => {
      pings.push(new URL(url));
      return true;
    },
    onStatus: (s) => statuses.push(s),
  });
  // Simule une lecture continue : 1 rapport toutes les `step` secondes
  async function play(videoId, fromSec, toSec, step = 5) {
    for (let t = fromSec; t <= toSec; t += step) {
      await reporter.progress({ videoId, currentTime: t, duration: 300, playing: true });
      clock += step * 1000;
    }
  }
  return { reporter, pings, statuses, play, tick: (ms) => (clock += ms) };
}

test('generateCpn produit 16 caractères url-safe', () => {
  const cpn = generateCpn();
  assert.match(cpn, /^[A-Za-z0-9_-]{16}$/);
});

test('buildStatsUrl ne remplace pas les paramètres par défaut existants', () => {
  const u = new URL(
    buildStatsUrl('https://s.youtube.com/api/stats/playback?el=detailpage&len=10', { cpn: 'x' }, { el: 'embedded', c: 'WEB' })
  );
  assert.strictEqual(u.searchParams.get('el'), 'detailpage');
  assert.strictEqual(u.searchParams.get('c'), 'WEB');
  assert.strictEqual(u.searchParams.get('cpn'), 'x');
});

test("pas d'inscription avant 5 s d'écoute (skip)", async () => {
  const { pings, play } = setup();
  await play('dQw4w9WgXcQ', 0, 3, 1);
  assert.strictEqual(pings.length, 0);
});

test("ping de lecture puis watchtime après écoute", async () => {
  const { pings, statuses, play } = setup();
  await play('dQw4w9WgXcQ', 0, 60, 5);
  const playback = pings.filter((p) => p.pathname.endsWith('/playback'));
  const watchtime = pings.filter((p) => p.pathname.endsWith('/watchtime'));
  assert.strictEqual(playback.length, 1);
  assert.ok(watchtime.length >= 1);
  assert.strictEqual(playback[0].searchParams.get('ver'), '2');
  assert.strictEqual(playback[0].searchParams.get('c'), 'WEB');
  assert.strictEqual(watchtime[0].searchParams.get('cpn'), playback[0].searchParams.get('cpn'));
  assert.ok(Number(watchtime[0].searchParams.get('et')) > Number(watchtime[0].searchParams.get('st')));
  assert.ok(statuses.some((s) => s.state === 'recorded'));
});

test('changement de vidéo : ping final + nouveau cpn', async () => {
  const { pings, play } = setup();
  await play('aaaaaaaaaaa', 0, 20, 5);
  await play('bbbbbbbbbbb', 0, 10, 5);
  const finals = pings.filter((p) => p.searchParams.get('final') === '1');
  assert.strictEqual(finals.length, 1);
  assert.strictEqual(finals[0].searchParams.get('docid'), 'aaaaaaaaaaa');
  const playbacks = pings.filter((p) => p.pathname.endsWith('/playback'));
  assert.strictEqual(playbacks.length, 2);
  assert.notStrictEqual(playbacks[0].searchParams.get('cpn'), playbacks[1].searchParams.get('cpn'));
});

test('non connecté : aucun ping', async () => {
  const { pings, statuses, play } = setup({ loggedIn: false });
  await play('dQw4w9WgXcQ', 0, 30, 5);
  assert.strictEqual(pings.length, 0);
  assert.ok(statuses.some((s) => s.state === 'not-logged'));
});

test('tracking indisponible : statut erreur, pas de boucle', async () => {
  const { pings, statuses, play } = setup({ tracking: false });
  await play('dQw4w9WgXcQ', 0, 60, 5);
  assert.strictEqual(pings.length, 0);
  assert.strictEqual(statuses.filter((s) => s.state === 'error').length, 1);
});

test('vitesse 2x, pause, stop() et getCurrent() fonctionnent correctement', async () => {
  const pings = [];
  let clock = 10000;
  const reporter = createHistoryReporter({
    isLoggedIn: async () => true,
    fetchTracking: async () => ({
      playbackUrl: 'https://s.youtube.com/api/stats/playback?docid=vid2x000001',
      watchtimeUrl: 'https://s.youtube.com/api/stats/watchtime?docid=vid2x000001',
    }),
    sendPing: async (url) => {
      pings.push(url);
      return true;
    },
    now: () => clock,
    logger: { log() {}, warn() {} },
  });

  await reporter.progress({ videoId: 'vid2x000001', currentTime: 0, duration: 200, playing: true });
  clock += 5000;
  await reporter.progress({ videoId: 'vid2x000001', currentTime: 10, duration: 200, playing: true });
  assert.strictEqual(pings.length, 2);
  assert.ok(pings[0].includes('playback'));
  assert.ok(pings[1].includes('watchtime'));

  const cur = reporter.getCurrent();
  assert.ok(cur);
  assert.strictEqual(cur.watched, 10);

  clock += 2000;
  await reporter.progress({ videoId: 'vid2x000001', currentTime: 14, duration: 200, playing: false });
  assert.strictEqual(pings.length, 3);
  assert.ok(pings[2].includes('watchtime'));
  assert.ok(pings[2].includes('state=paused'));

  await reporter.stop();
  assert.strictEqual(reporter.getCurrent(), null);
  assert.strictEqual(pings.length, 4);
  assert.ok(pings[3].includes('final=1'));
});
