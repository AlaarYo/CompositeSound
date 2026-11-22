const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseDurationToSeconds,
  parseViewsToNumber,
  classifyContent,
  filterMusicItems,
} = require('../src/music-filter');

test('parseDurationToSeconds gère MM:SS, HH:MM:SS et formats texte', () => {
  assert.equal(parseDurationToSeconds('4:12'), 252);
  assert.equal(parseDurationToSeconds('1:02:05'), 3725);
  assert.equal(parseDurationToSeconds('45 min'), 2700);
  assert.equal(parseDurationToSeconds('1h20'), 4800);
  assert.equal(parseDurationToSeconds(600), 600);
});

test('parseViewsToNumber gère les formats FR et EN', () => {
  assert.equal(parseViewsToNumber('1,2 M de vues'), 1200000);
  assert.equal(parseViewsToNumber('1.5M views'), 1500000);
  assert.equal(parseViewsToNumber('450 k vues'), 450000);
  assert.equal(parseViewsToNumber('12 345 vues'), 12345);
  assert.equal(parseViewsToNumber('1,234,567 views'), 1234567);
  assert.equal(parseViewsToNumber('Aucune vue'), 0);
});

test('classifyContent accepte les playlists vidéo, albums, morceaux et OST', () => {
  const acceptedCases = [
    {
      name: 'Playlist vidéo communautaire ambiance',
      item: {
        id: 'vid_pl_1',
        type: 'video',
        titre: 'playlists that make you feel like a 70s detective',
        channel: 'nora',
        duree_secondes: 2520,
      },
      expectedKind: 'playlist-video',
    },
    {
      name: 'Playlist vidéo au titre énigmatique avec sommaire de pistes',
      item: {
        id: '6rJILu9fF8c',
        type: 'video',
        titre: 'real',
        channel: 'mai',
        category: 'Entertainment',
        duree_secondes: 1714,
        sommaire: [
          { time: '00:00', seconds: 0, title: 'The Roost - Animal Crossing' },
          { time: '01:25', seconds: 85, title: 'Greetings - Pilotredsun' },
          { time: '04:56', seconds: 296, title: 'My Folks Place - Packtion' },
          { time: '08:09', seconds: 489, title: 'Amore Mio Aiutami - Piero Piccioni' },
        ],
      },
      expectedKind: 'playlist-video',
    },
    {
      name: 'Mix Jazz & City Pop 1h',
      item: {
        id: 'vid_mix_1',
        type: 'video',
        titre: 'Late Night Tokyo City Pop & Smooth Jazz Mix',
        channel: 'Vinyl Lounge',
        duree_secondes: 3600,
      },
      expectedKind: 'playlist-video',
    },
    {
      name: 'OST de jeu vidéo même en catégorie Gaming',
      item: {
        id: 'vid_ost_1',
        type: 'video',
        titre: 'Hollow Knight Official Soundtrack OST',
        channel: 'Christopher Larkin',
        category: 'Gaming',
        duree_secondes: 3200,
      },
      expectedKind: 'ost',
    },
    {
      name: 'Full Album complet',
      item: {
        id: 'vid_album_1',
        type: 'video',
        titre: 'Nujabes - Modal Soul (Full Album)',
        channel: 'Hydeout',
        duree_secondes: 3400,
      },
      expectedKind: 'album',
    },
    {
      name: 'Morceau officiel sur chaîne - Topic',
      item: {
        id: 'vid_topic_1',
        type: 'video',
        titre: 'Midnight Pretenders',
        channel: 'Tomoko Aran - Topic',
        duree_secondes: 345,
      },
      expectedKind: 'track',
    },
    {
      name: 'Morceau avec marqueur Official Audio',
      item: {
        id: 'vid_track_1',
        type: 'video',
        titre: 'Daft Punk - Veridis Quo (Official Audio)',
        channel: 'Daft Punk',
        duree_secondes: 345,
      },
      expectedKind: 'track',
    },
    {
      name: 'Playlist YouTube PL...',
      item: {
        id: 'PL1234567890',
        type: 'playlist',
        titre: 'Best Smooth Jazz & Bossa Nova',
        channel: 'Collector',
      },
      expectedKind: 'yt-playlist',
    },
    {
      name: 'Mix YouTube RD...',
      item: {
        id: 'RDMMabc123',
        type: 'playlist',
        titre: 'Mix - Tatsuro Yamashita',
        channel: 'YouTube',
      },
      expectedKind: 'yt-playlist',
    },
  ];

  for (const tc of acceptedCases) {
    const verdict = classifyContent(tc.item);
    assert.equal(verdict.isMusic, true, `${tc.name} devrait être accepté (${verdict.reason})`);
    assert.equal(verdict.contentKind, tc.expectedKind, `${tc.name} mauvais contentKind`);
  }
});

test('classifyContent rejette Shorts, podcasts, réactions, tutos, reviews, gaming, vlogs et essais', () => {
  const rejectedCases = [
    {
      name: 'YouTube Short musical',
      item: {
        id: 'short_1',
        type: 'video',
        titre: 'Amazing Jazz Piano Solo Official Audio',
        channel: 'Jazz - Topic',
        duree_secondes: 35,
        isShort: true,
      },
    },
    {
      name: 'Podcast par contentType',
      item: {
        id: 'pod_1',
        type: 'video',
        contentType: 'LOCKUP_CONTENT_TYPE_PODCAST',
        titre: 'Music Industry Talk #12',
        channel: 'Music Talk',
        duree_secondes: 4200,
        fromMusicChip: true,
      },
    },
    {
      name: 'Podcast par titre',
      item: {
        id: 'pod_2',
        type: 'video',
        titre: 'The Jazz Podcast Episode #42',
        channel: 'JazzTalk',
        duree_secondes: 3600,
      },
    },
    {
      name: 'Vidéo réaction musicale',
      item: {
        id: 'react_1',
        type: 'video',
        titre: 'Vocal Coach Reacts to Bohemian Rhapsody',
        channel: 'Coach Reacts',
        duree_secondes: 900,
        fromMusicChip: true,
      },
    },
    {
      name: 'Tutoriel piano',
      item: {
        id: 'tuto_1',
        type: 'video',
        titre: 'How to play Clair de Lune - Piano Tutorial',
        channel: 'PianoLessons',
        duree_secondes: 620,
      },
    },
    {
      name: 'Tier list / Ranking albums',
      item: {
        id: 'tier_1',
        type: 'video',
        titre: 'Ranking every Daft Punk album tier list',
        channel: 'MusicReviewer',
        duree_secondes: 1400,
        fromMusicChip: true,
      },
    },
    {
      name: 'Gameplay Walkthrough',
      item: {
        id: 'game_1',
        type: 'video',
        titre: 'Elden Ring Boss Fight Gameplay Walkthrough',
        channel: 'GamerPro',
        category: 'Gaming',
        duree_secondes: 1800,
      },
    },
    {
      name: 'Vlog',
      item: {
        id: 'vlog_1',
        type: 'video',
        titre: 'A day in my life in Tokyo Vlog',
        channel: 'Traveler',
        duree_secondes: 900,
      },
    },
    {
      name: 'Actualités / News',
      item: {
        id: 'news_1',
        type: 'video',
        titre: 'Music Industry News Update',
        channel: 'Daily News',
        category: 'News & Politics',
        duree_secondes: 480,
      },
    },
    {
      name: 'Video Essay sur un genre',
      item: {
        id: 'essay_1',
        type: 'video',
        titre: 'How City Pop Conquered the Internet - Video Essay',
        channel: 'CultureChannel',
        duree_secondes: 1500,
      },
    },
  ];

  for (const tc of rejectedCases) {
    const verdict = classifyContent(tc.item);
    assert.equal(verdict.isMusic, false, `${tc.name} devrait être rejeté`);
    assert.equal(verdict.contentKind, 'excluded');
  }
});

test('filterMusicItems calcule les stats et respecte hiddenIds', () => {
  const items = [
    { id: 'v1', type: 'video', titre: 'Lo-Fi Beats Mix 1h', duree_secondes: 3600 },
    { id: 'v2', type: 'video', titre: 'Nujabes - Aruarian Dance (Official Audio)', duree_secondes: 250 },
    { id: 'v3', type: 'video', titre: 'Guitar Tutorial for Beginners', duree_secondes: 600 },
  ];

  const result = filterMusicItems(items, new Set(['v2']));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 'v1');
  assert.deepEqual(result.stats, { totalFetched: 3, kept: 1, excluded: 2 });
});

test('classifyContent exclut les playlists/musiques 100 % IA sans faux positifs', () => {
  const ai1 = classifyContent({
    id: 'ai_1',
    type: 'video',
    titre: 'Suno AI Smooth Jazz Playlist 1h',
    channel: 'AI Music Lab',
    duree_secondes: 3600,
  });
  assert.equal(ai1.isMusic, false);
  assert.equal(ai1.reason, 'ai-music');

  const ai2 = classifyContent({
    id: 'ai_2',
    type: 'video',
    titre: 'Chill Lo-Fi Beats - AI Generated Music',
    channel: 'SynthBot',
    duree_secondes: 2400,
  });
  assert.equal(ai2.isMusic, false);
  assert.equal(ai2.reason, 'ai-music');

  const ai3 = classifyContent({
    id: 'ai_3',
    type: 'video',
    titre: 'Musique générée par IA pour étudier',
    channel: 'Atelier',
    duree_secondes: 1800,
  });
  assert.equal(ai3.isMusic, false);

  // Faux positifs potentiels ("mai", "rain", "no ai") doivent rester acceptés
  const humanMai = classifyContent({
    id: 'hum_1',
    type: 'video',
    titre: 'Rainy City Pop Mix (No AI - Human Curated)',
    channel: 'mai',
    duree_secondes: 2200,
  });
  assert.equal(humanMai.isMusic, true);
});

test('cas limites music-filter : durées complexes, K-Drama OST, chaînes Records hors-sujet, typage track', () => {
  assert.equal(parseDurationToSeconds('1h 30 sec'), 3630);

  const kdramaOst = classifyContent({
    id: 'kdrama_1',
    type: 'video',
    titre: 'Goblin K-Drama OST - Stay With Me (Official Audio)',
    channel: 'Stone Music Entertainment',
    duree_secondes: 200,
  });
  assert.equal(kdramaOst.isMusic, true);
  assert.equal(kdramaOst.contentKind, 'ost');

  const guinness = classifyContent({
    id: 'gwr_1',
    type: 'video',
    titre: 'Fastest 100m Sprint Ever',
    channel: 'Guinness World Records',
    duree_secondes: 180,
  });
  assert.equal(guinness.isMusic, false);

  const singleWithAlbumDesc = classifyContent({
    id: 'trk_desc_1',
    type: 'video',
    titre: 'Artist - Single Song (Official Audio)',
    channel: 'Artist - Topic',
    description: 'Taken from the full album released in 2024',
    duree_secondes: 210,
  });
  assert.equal(singleWithAlbumDesc.isMusic, true);
  assert.equal(singleWithAlbumDesc.contentKind, 'track');
});
