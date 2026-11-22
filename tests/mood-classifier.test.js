const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MOOD_LIST,
  ENERGY_LIST,
  GENRE_LIST,
  analyzeMood,
  enrichItemsWithMood,
  filterAndScoreByMood,
  pickRandomSuggestions,
} = require('../src/mood-classifier');

test('analyzeMood détecte ambiance, énergie, voix et genres depuis titre et tracklist', () => {
  const noirJazz = analyzeMood({
    id: 'm1',
    titre: 'playlists that make you feel like a 70s detective',
    channel: 'nora',
    duree_secondes: 2520,
    sommaire: [
      { time: '00:00', seconds: 0, title: 'Smooth Jazz Noir Saxophone' },
      { time: '04:10', seconds: 250, title: 'Midnight Mystery Instrumental' },
    ],
  });

  assert.equal(noirJazz.ambiance, 'Sombre');
  assert.ok(noirJazz.genres.includes('Jazz'));
  assert.equal(noirJazz.voix, 'Instrumental');

  const dnb = analyzeMood({
    id: 'm2',
    titre: 'High Energy Atmospheric DnB & Breakcore Mix',
    duree_secondes: 3100,
  });
  assert.equal(dnb.ambiance, 'Énergique');
  assert.equal(dnb.energie, 'Intense');
  assert.ok(dnb.genres.includes('DnB / Breakcore'));

  const rainyPiano = analyzeMood({
    id: 'm3',
    titre: 'Sad Rainy Night Nostalgic Piano Mix',
    duree_secondes: 1800,
  });
  assert.equal(rainyPiano.ambiance, 'Mélancolique');
  assert.equal(rainyPiano.energie, 'Douce');
  assert.equal(rainyPiano.voix, 'Instrumental');
  assert.ok(rainyPiano.genres.includes('Classique / Piano'));

  const cityPop = analyzeMood({
    id: 'm4',
    titre: 'Sunny Summer Tokyo City Pop Mix',
    duree_secondes: 2400,
  });
  assert.equal(cityPop.ambiance, 'Joyeux');
  assert.ok(cityPop.genres.includes('City Pop'));
  assert.equal(cityPop.voix, 'Avec paroles');
});

test('analyzeMood respecte la surcharge manuelle utilisateur', () => {
  const res = analyzeMood(
    { id: 'm5', titre: 'Calm Ambient Mix', duree_secondes: 1200 },
    { ambiance: 'Sombre', energie: 'Intense', voix: 'Avec paroles' }
  );
  assert.equal(res.ambiance, 'Sombre');
  assert.equal(res.energie, 'Intense');
  assert.equal(res.voix, 'Avec paroles');
  assert.equal(res.manualOverride, true);
});

test('filterAndScoreByMood filtre par ambiance, énergie, voix, genres et synonymes', () => {
  const raw = [
    { id: '1', titre: 'Rainy Lo-Fi Chill Study Beats', contentKind: 'playlist-video', duree_secondes: 3600 },
    { id: '2', titre: 'Upbeat Breakcore Rave Mix', contentKind: 'playlist-video', duree_secondes: 2400 },
    { id: '3', titre: 'Hollow Knight Official Soundtrack OST', contentKind: 'ost', duree_secondes: 3200 },
    { id: '4', titre: 'Summer Bossa Nova Cafe Mix', contentKind: 'playlist-video', duree_secondes: 2800 },
  ];
  const items = enrichItemsWithMood(raw);

  const lofiMatches = filterAndScoreByMood(items, { keywords: 'pluie lofi' });
  assert.equal(lofiMatches.length, 1);
  assert.equal(lofiMatches[0].id, '1');

  const intenseMatches = filterAndScoreByMood(items, { energy: 'Intense' });
  assert.equal(intenseMatches.length, 1);
  assert.equal(intenseMatches[0].id, '2');

  const ostMatches = filterAndScoreByMood(items, { genres: ['OST / Anime'] });
  assert.equal(ostMatches.length, 1);
  assert.equal(ostMatches[0].id, '3');

  const bossaMatches = filterAndScoreByMood(items, { genres: ['Bossa Nova'], voice: 'Instrumental' });
  assert.equal(bossaMatches.length, 1);
  assert.equal(bossaMatches[0].id, '4');
});

test('pickRandomSuggestions évite de répéter la sélection précédente', () => {
  const pool = Array.from({ length: 10 }, (_, i) => ({ id: `v${i}` }));
  const prev = new Set(['v0', 'v1', 'v2', 'v3', 'v4']);
  const picked = pickRandomSuggestions(pool, 5, prev);
  assert.equal(picked.length, 5);
  for (const item of picked) {
    assert.equal(prev.has(item.id), false);
  }
  assert.ok(MOOD_LIST.length >= 6 && ENERGY_LIST.length === 3 && GENRE_LIST.length >= 10);
});

test('pickNextSameMoodItem choisit le même mood sans rejouer la même musique', () => {
  const { pickNextSameMoodItem } = require('../src/mood-classifier');
  const current = {
    id: 'a1',
    titre: 'Chill Rainy Jazz Mix',
    mood: { ambiance: 'Calme', energie: 'Douce', voix: 'Instrumental', genres: ['Jazz'] },
  };
  const candidates = [
    current,
    {
      id: 'a1-dup',
      titre: 'Chill Rainy Jazz Mix',
      mood: { ambiance: 'Calme', energie: 'Douce', voix: 'Instrumental', genres: ['Jazz'] },
    },
    {
      id: 'b2',
      titre: 'Hardcore Phonk Workout',
      mood: { ambiance: 'Énergique', energie: 'Intense', voix: 'Avec paroles', genres: ['Phonk'] },
    },
    {
      id: 'c3',
      titre: 'Late Night Coffee Jazz',
      mood: { ambiance: 'Calme', energie: 'Douce', voix: 'Instrumental', genres: ['Jazz'] },
    },
  ];
  const next = pickNextSameMoodItem(current, candidates, ['a1']);
  assert.ok(next);
  assert.equal(next.id, 'c3');
});

test('pickNextSameMoodItem respecte les champs racine d’enrichItemsWithMood et surcharges manuelles', () => {
  const { enrichItemsWithMood, pickNextSameMoodItem } = require('../src/mood-classifier');
  const raw = [
    { id: 'x1', titre: 'Ambient Track One' },
    { id: 'x2', titre: 'Ambient Track Two' },
    { id: 'x3', titre: 'Upbeat Track Three' },
  ];
  const enriched = enrichItemsWithMood(raw, {
    x1: { ambiance: 'Sombre', energie: 'Intense', voix: 'Instrumental' },
    x2: { ambiance: 'Sombre', energie: 'Intense', voix: 'Instrumental' },
    x3: { ambiance: 'Joyeux', energie: 'Douce', voix: 'Avec paroles' },
  });
  const next = pickNextSameMoodItem(enriched[0], enriched, ['x1']);
  assert.ok(next);
  assert.equal(next.id, 'x2');
});

test('filterAndScoreByMood gère synonymes multi-mots et frontières de mots courts', () => {
  const { enrichItemsWithMood, filterAndScoreByMood } = require('../src/mood-classifier');
  const items = enrichItemsWithMood([
    { id: 'cp1', titre: 'Tatsuro Yamashita - Ride on Time (80s Japanese Funk)' },
    { id: 'nost1', titre: 'Nostalgic Piano Ballad' },
    { id: 'ost1', titre: 'Hollow Knight OST - Greenpath' },
  ]);
  const cpRes = filterAndScoreByMood(items, { keywords: 'city pop' });
  assert.equal(cpRes.length, 1);
  assert.equal(cpRes[0].id, 'cp1');

  const ostRes = filterAndScoreByMood(items, { keywords: 'ost' });
  assert.equal(ostRes.length, 1);
  assert.equal(ostRes[0].id, 'ost1');
});
