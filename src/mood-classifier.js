const { normalizeText } = require('./music-filter');

const MOOD_LIST = ['Calme', 'Énergique', 'Mélancolique', 'Planant', 'Sombre', 'Joyeux'];
const ENERGY_LIST = ['Douce', 'Modérée', 'Intense'];
const VOICE_LIST = ['Instrumental', 'Avec paroles'];

const GENRE_RULES = [
  { name: 'Jazz', re: /\b(jazz|smooth\s+jazz|bebop|swing|nu\s+jazz|jazz\s+hop|fusion|saxophone|chet\s+baker|bill\s+evans|miles\s+davis)\b/ },
  { name: 'Lo-Fi', re: /\b(lofi|lo-fi|chillhop|study\s+beats|lofi\s+beats|lofi\s+hip\s*hop)\b/ },
  { name: 'City Pop', re: /\b(city\s+pop|kayokyoku|tatsuro|mariya\s+takeuchi|anri|miki\s+matsubara|80s\s+japan|tokyo\s+80s)\b/ },
  { name: 'OST / Anime', re: /\b(ost|soundtracks?|bande\s+originale|bgm|anime|ghibli|zelda|final\s+fantasy|persona|nier|hollow\s+knight|minecraft|animal\s+crossing|video\s+game|film\s+score|cowboy\s+bebop|evangelion|jojo|studio\s+ghibli)\b/ },
  { name: 'DnB / Breakcore', re: /\b(dnb|drum\s+and\s+bass|drum\s*&\s*bass|breakcore|jungle|liquid\s+dnb|atmospheric\s+dnb|intelligent\s+dnb|ps1\s+dnb)\b/ },
  { name: 'Ambient', re: /\b(ambient|dark\s+ambient|drone|atmospheric|soundscape|downtempo|brian\s+eno|aphex\s+twin|boards\s+of\s+canada)\b/ },
  { name: 'Classique / Piano', re: /\b(classical|classique|piano|orchestral|neoclassical|baroque|romantic|chopin|debussy|satie|rachmaninoff|vivaldi|bach|mozart|beethoven|violin|cello|symphony)\b/ },
  { name: 'Bossa Nova', re: /\b(bossa\s+nova|bossa|samba|mpb|brazilian|jobim|joao\s+gilberto|astrud|stan\s+getz)\b/ },
  { name: 'Synthwave', re: /\b(synthwave|retrowave|vaporwave|outrun|cyberpunk|chillwave|darksynth|80s\s+synth)\b/ },
  { name: 'Hip-Hop / Beats', re: /\b(hip\s*hop|boom\s+bap|rap|beats|instrumental\s+hip\s*hop|nujabes|j\s+dilla|mf\s+doom|phonk|trap)\b/ },
  { name: 'Rock / Indie', re: /\b(rock|indie|shoegaze|dream\s+pop|post-rock|post-punk|math\s+rock|alt\s+rock|grunge|punk|britpop|psychedelic\s+rock|metal)\b/ },
  { name: 'Électro / House', re: /\b(electronic|electro|house|deep\s+house|techno|acid\s+techno|uk\s+garage|idm|trip-hop|trance|dubstep|french\s+touch|daft\s+punk|minimal)\b/ },
  { name: 'Funk / Soul', re: /\b(funk|soul|neo-soul|r&b|rnb|motown|disco|nu-disco|groove|groovy|boogie)\b/ },
  { name: 'Folk / Acoustique', re: /\b(folk|acoustic|acoustique|guitar|guitare|country|blues|unplugged|psychedelic\s+folk)\b/ },
  { name: 'Shibuya-kei', re: /\b(shibuya-kei|shibuya\s+kei|lamp|cymbals|pizzicato\s+five|cornelius|j-pop|jpop)\b/ },
];

const GENRE_LIST = GENRE_RULES.map((g) => g.name);

const MOOD_RULES = [
  {
    name: 'Calme',
    re: /\b(calme|calm|chill|chilling|relax|relaxing|detente|soft|doux|douce|peaceful|cozy|study|etudier|focus|sleep|dormir|cafe|coffee|gentle|quiet|tranquille|serene|slow\s+jazz|smooth\s+jazz|lofi|lo-fi|bossa|acoustic|acoustique|reading|lire|afternoon|sunday|dimanche|warm|comfort)\b/g,
  },
  {
    name: 'Énergique',
    re: /\b(energique|energetic|upbeat|intense|fast|rapide|workout|gym|sport|running|cardio|hype|pump|dance|party|club|rave|dnb|drum\s+and\s+bass|breakcore|jungle|techno|house|acid|phonk|eurobeat|metal|punk|rock|funk|disco|power|boss\s+battle|action|driving|adrenaline|high\s+energy)\b/g,
  },
  {
    name: 'Mélancolique',
    re: /\b(melancolique|melancholic|melancholy|sad|triste|nostalgic|nostalgie|nostalgia|bittersweet|lonely|alone|solitude|emotional|emotion|crying|tears|heartbreak|rain|rainy|pluie|autumn|automne|winter|hiver|memory|memories|souvenirs|longing|wistful|somber|ballad|slowed|missing|farewell|goodbye|adieu)\b/g,
  },
  {
    name: 'Planant',
    re: /\b(planant|dreamy|ethereal|floating|flotter|ambient|space|cosmic|astral|psychedelic|dream\s+pop|shoegaze|vaporwave|synthwave|chillwave|downtempo|trip-hop|atmospheric|hypnotic|trance|night\s+drive|late\s+night|midnight|minuit|3am|2am|4am|nuit|nocturne|stargazing|liminal|surreal|reverie|cloud|celestial)\b/g,
  },
  {
    name: 'Sombre',
    re: /\b(sombre|dark|gothic|goth|noir|villain|evil|eerie|haunting|horror|creepy|industrial|dark\s+ambient|darksynth|witch\s+house|post-punk|doom|shadow|ombre|detective|70s\s+noir|mysterious|mysterieux|occult|abyss|dystopian|cyberpunk|brooding|sinister|tense|thriller|gritty|underground)\b/g,
  },
  {
    name: 'Joyeux',
    re: /\b(joyeux|happy|joyful|sunny|soleil|summer|ete|spring|printemps|groovy|groove|feel\s+good|good\s+vibes|cheerful|bright|uplifting|fun|playful|city\s+pop|shibuya-kei|bossa\s+nova|samba|nu-disco|motown|morning|matin|smile|optimistic|vibrant|fresh|breezy|beach|plage|vacation)\b/g,
  },
];

const GENRE_MOOD_HINTS = {
  Jazz: ['Calme', 'Planant'],
  'Lo-Fi': ['Calme', 'Mélancolique'],
  'City Pop': ['Joyeux', 'Planant'],
  'OST / Anime': ['Planant', 'Mélancolique'],
  'DnB / Breakcore': ['Énergique'],
  Ambient: ['Planant', 'Calme'],
  'Classique / Piano': ['Calme', 'Mélancolique'],
  'Bossa Nova': ['Calme', 'Joyeux'],
  Synthwave: ['Planant', 'Énergique'],
  'Hip-Hop / Beats': ['Calme', 'Énergique'],
  'Rock / Indie': ['Énergique', 'Mélancolique'],
  'Électro / House': ['Énergique', 'Planant'],
  'Funk / Soul': ['Joyeux', 'Énergique'],
  'Folk / Acoustique': ['Calme', 'Mélancolique'],
  'Shibuya-kei': ['Joyeux', 'Calme'],
};

const ENERGY_INTENSE_RE =
  /\b(intense|breakcore|dnb|drum\s+and\s+bass|jungle|techno|acid|metal|punk|phonk|eurobeat|rave|workout|gym|hype|fast|rapide|boss\s+battle|hardcore|dubstep|club|party|high\s+energy|energetic|energique)\b/;

const ENERGY_SOFT_RE =
  /\b(calme|calm|soft|doux|douce|sleep|dormir|study|etudier|relax|relaxing|ambient|lofi|lo-fi|piano|bossa|smooth\s+jazz|acoustic|acoustique|peaceful|cozy|gentle|slow|slowed|quiet|lullaby|nocturne|rain|pluie|chill)\b/;

const INSTRUMENTAL_RE =
  /\b(instrumental|bgm|ost|soundtracks?|bande\s+originale|piano|orchestral|classical|classique|beats|lofi|lo-fi|ambient|smooth\s+jazz|no\s+vocals|no\s+lyrics|sans\s+paroles|backing\s+track|guitar\s+solo|vinyl\s+set|chillhop|boom\s+bap\s+beats|cafe|coffee|study|focus|sleep)\b/;

const VOCAL_RE =
  /\b(lyrics|paroles|vocals|vocal|avec\s+paroles|songs|chansons|singer|singing|feat\.?|ft\.?|rap|j-pop|jpop|k-pop|kpop|city\s+pop|r&b|rnb|soul|indie\s+pop|dream\s+pop|shibuya-kei|ballad|duet|choir)\b/;

const TAG_SYNONYMS = {
  calme: ['calme', 'calm', 'chill', 'doux', 'douce', 'relax', 'lofi', 'bossa', 'ambient'],
  energique: ['energique', 'energetic', 'intense', 'rapide', 'dnb', 'breakcore', 'techno', 'house', 'upbeat', 'workout'],
  melancolique: ['melancolique', 'melancholic', 'sad', 'triste', 'nostalgie', 'nostalgic', 'pluie', 'rain'],
  planant: ['planant', 'dreamy', 'ambient', 'ethereal', 'space', 'nuit', 'night', 'synthwave', 'vaporwave', 'shoegaze'],
  sombre: ['sombre', 'dark', 'noir', 'gothic', 'mysterious', 'villain', 'post-punk', 'darksynth'],
  joyeux: ['joyeux', 'happy', 'sunny', 'summer', 'groovy', 'city pop', 'funk', 'bossa', 'shibuya-kei'],
  douce: ['douce', 'doux', 'soft', 'calme', 'chill'],
  moderee: ['moderee', 'modere', 'groove', 'midtempo'],
  intense: ['intense', 'energique', 'rapide', 'breakcore', 'dnb', 'techno', 'metal'],
  instrumental: ['instrumental', 'bgm', 'ost', 'piano', 'ambient', 'beats'],
  'avec paroles': ['avec paroles', 'lyrics', 'vocals', 'songs', 'chansons'],
  dnb: ['dnb', 'drum and bass', 'jungle', 'breakcore'],
  bossa: ['bossa', 'bossa nova', 'samba'],
  'city pop': ['city pop', 'kayokyoku', 'j-pop'],
  ost: ['ost', 'soundtrack', 'anime', 'bgm', 'film', 'game', 'jeu'],
  classique: ['classique', 'classical', 'piano', 'neoclassical', 'orchestral', 'baroque'],
  ambient: ['ambient', 'chill', 'planant', 'atmospheric'],
  lofi: ['lofi', 'lo-fi', 'chillhop', 'beats'],
  pluie: ['pluie', 'rain', 'rainy'],
  nuit: ['nuit', 'night', 'midnight', 'minuit', 'nocturne'],
  etude: ['etude', 'study', 'focus', 'work', 'travailler'],
};

function countMatches(re, text) {
  if (!text) return 0;
  re.lastIndex = 0;
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

/**
 * Analyse 100 % locale et ultra-rapide (< 0.2ms) du mood, de l'énergie, des voix et des genres.
 */
function analyzeMood(item, override = null) {
  const titleNorm = normalizeText(item?.titre || item?.title || '');
  const channelNorm = normalizeText(item?.channel || item?.author || '');
  const descNorm = normalizeText(item?.description || '');
  const tracklistNorm = normalizeText(
    Array.isArray(item?.sommaire) ? item.sommaire.map((t) => t.title || '').join(' ') : ''
  );
  const keywordsNorm = normalizeText(
    Array.isArray(item?.keywords) ? item.keywords.join(' ') : ''
  );

  const combinedNorm = `${titleNorm} ${channelNorm} ${tracklistNorm} ${descNorm} ${keywordsNorm}`.trim();

  // 1. Détection des sous-genres
  const genres = [];
  for (const rule of GENRE_RULES) {
    if (rule.re.test(combinedNorm)) {
      genres.push(rule.name);
    }
  }
  if (item?.contentKind === 'ost' && !genres.includes('OST / Anime')) {
    genres.unshift('OST / Anime');
  }

  // 2. Score pondéré des ambiances (titre x3, tracklist x2, reste x1)
  const moodScores = new Map(MOOD_LIST.map((m) => [m, 0]));
  for (const rule of MOOD_RULES) {
    const score =
      countMatches(rule.re, titleNorm) * 3 +
      countMatches(rule.re, tracklistNorm) * 2 +
      countMatches(rule.re, `${channelNorm} ${descNorm} ${keywordsNorm}`);
    moodScores.set(rule.name, score);
  }

  // Bonus doux depuis les genres détectés
  for (const genre of genres) {
    const hints = GENRE_MOOD_HINTS[genre] || [];
    hints.forEach((m, idx) => {
      moodScores.set(m, (moodScores.get(m) || 0) + (idx === 0 ? 2 : 1));
    });
  }

  const rankedMoods = Array.from(moodScores.entries())
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1]);

  let moods = rankedMoods.slice(0, 3).map(([m]) => m);
  if (moods.length === 0) {
    const dur = item?.duree_secondes || 0;
    if (item?.contentKind === 'ost') moods = ['Planant'];
    else if (dur >= 1200) moods = ['Calme'];
    else moods = ['Planant'];
  }
  let ambiance = moods[0];

  // 3. Niveau d'énergie
  let energie = 'Modérée';
  const intenseHit =
    ENERGY_INTENSE_RE.test(titleNorm) ||
    ENERGY_INTENSE_RE.test(tracklistNorm) ||
    genres.includes('DnB / Breakcore');
  const softHit =
    ENERGY_SOFT_RE.test(titleNorm) ||
    ENERGY_SOFT_RE.test(tracklistNorm) ||
    genres.includes('Ambient') ||
    genres.includes('Lo-Fi') ||
    genres.includes('Bossa Nova') ||
    genres.includes('Classique / Piano');

  if (intenseHit && !softHit) {
    energie = 'Intense';
  } else if (softHit && !intenseHit) {
    energie = 'Douce';
  } else if (ambiance === 'Énergique') {
    energie = 'Intense';
  } else if (ambiance === 'Calme') {
    energie = 'Douce';
  }

  // 4. Présence vocale
  const instScore =
    (INSTRUMENTAL_RE.test(titleNorm) ? 3 : 0) +
    (INSTRUMENTAL_RE.test(tracklistNorm) ? 2 : 0) +
    (INSTRUMENTAL_RE.test(`${channelNorm} ${descNorm}`) ? 1 : 0);
  const vocalScore =
    (VOCAL_RE.test(titleNorm) ? 3 : 0) +
    (VOCAL_RE.test(tracklistNorm) ? 2 : 0) +
    (VOCAL_RE.test(`${channelNorm} ${descNorm}`) ? 1 : 0);

  let voix = 'Mixte';
  if (instScore > vocalScore && instScore >= 2) {
    voix = 'Instrumental';
  } else if (vocalScore > instScore && vocalScore >= 2) {
    voix = 'Avec paroles';
  } else if (
    genres.includes('OST / Anime') ||
    genres.includes('Lo-Fi') ||
    genres.includes('Ambient') ||
    genres.includes('Classique / Piano')
  ) {
    voix = 'Instrumental';
  } else if (item?.contentKind === 'track') {
    voix = 'Avec paroles';
  }

  // 5. Surcharge manuelle utilisateur (si définie)
  let hasOverride = false;
  if (override && typeof override === 'object') {
    if (override.ambiance && MOOD_LIST.includes(override.ambiance)) {
      ambiance = override.ambiance;
      moods = [ambiance, ...moods.filter((m) => m !== ambiance)].slice(0, 3);
      hasOverride = true;
    }
    if (Array.isArray(override.moods) && override.moods.length > 0) {
      const validMoods = override.moods.filter((m) => MOOD_LIST.includes(m));
      if (validMoods.length > 0) {
        moods = validMoods;
        ambiance = moods[0];
        hasOverride = true;
      }
    }
    if (override.energie && ENERGY_LIST.includes(override.energie)) {
      energie = override.energie;
      hasOverride = true;
    }
    if (override.voix && ['Instrumental', 'Avec paroles', 'Mixte'].includes(override.voix)) {
      voix = override.voix;
      hasOverride = true;
    }
  }

  const mots_cles = [];
  const pushUnique = (val) => {
    if (!val) return;
    if (!mots_cles.some((k) => normalizeText(k) === normalizeText(val))) {
      mots_cles.push(val);
    }
  };

  pushUnique(ambiance);
  pushUnique(energie);
  if (voix !== 'Mixte') pushUnique(voix);
  for (const g of genres) {
    if (mots_cles.length >= 6) break;
    pushUnique(g);
  }

  return {
    ambiance,
    moods,
    energie,
    voix,
    genres: genres.slice(0, 4),
    mots_cles,
    manualOverride: hasOverride,
  };
}

function enrichItemsWithMood(items, overridesMap = {}) {
  const map = overridesMap && typeof overridesMap === 'object' ? overridesMap : {};
  return (items || []).map((item) => {
    if (!item || typeof item !== 'object') return item;
    const mood = analyzeMood(item, (item.id && map[item.id]) || null);
    return {
      ...item,
      ...mood,
    };
  });
}

function buildSearchBlob(item) {
  return normalizeText(
    [
      item.titre || '',
      item.channel || '',
      item.ambiance || '',
      (item.moods || []).join(' '),
      item.energie || '',
      item.voix || '',
      (item.genres || []).join(' '),
      (item.mots_cles || []).join(' '),
      item.description || '',
      (item.sommaire || []).map((t) => t.title || '').join(' '),
    ].join(' ')
  );
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termMatchesBlob(blob, rawTerm) {
  const norm = normalizeText(rawTerm).trim();
  if (!norm) return true;
  const variants = TAG_SYNONYMS[norm] || [norm];
  return variants.some((v) => {
    if (v.length <= 4) {
      return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(v)}(?:$|[^a-z0-9])`).test(blob);
    }
    return blob.includes(v);
  });
}

function parseKeywordTerms(keywords) {
  let rest = normalizeText(keywords).trim();
  if (!rest) return [];
  const terms = [];
  // Extraire d'abord les clés multi-mots connues de TAG_SYNONYMS (ex: "city pop", "avec paroles")
  const multiWordKeys = Object.keys(TAG_SYNONYMS)
    .filter((k) => k.includes(' '))
    .sort((a, b) => b.length - a.length);
  for (const phrase of multiWordKeys) {
    const re = new RegExp(`(?:^|[\\s,;]+)${escapeRegExp(phrase)}(?=$|[\\s,;]+)`, 'g');
    if (re.test(rest)) {
      terms.push(phrase);
      rest = rest.replace(re, ' ');
    }
  }
  for (const word of rest.split(/[\s,;]+/)) {
    const w = word.trim();
    if (w) terms.push(w);
  }
  return terms;
}

/**
 * Filtre et trie les contenus musicaux par mood, énergie, voix, genres et mots-clés libres.
 */
function filterAndScoreByMood(items, filters = {}) {
  const {
    mood = null,
    energy = null,
    voice = null,
    genres = [],
    keywords = '',
  } = filters || {};

  const typedTerms = parseKeywordTerms(keywords);

  const selectedGenres = Array.isArray(genres) ? genres.filter(Boolean) : [];
  const scored = [];

  for (const item of items || []) {
    let score = 0;

    if (mood) {
      const itemMoods = Array.isArray(item.moods) ? item.moods : [item.ambiance].filter(Boolean);
      const normMood = normalizeText(mood);
      const primaryMatch = normalizeText(item.ambiance) === normMood;
      const secondaryMatch = itemMoods.some((m) => normalizeText(m) === normMood);
      if (!primaryMatch && !secondaryMatch) continue;
      score += primaryMatch ? 50 : 28;
    }

    if (energy) {
      if (normalizeText(item.energie) !== normalizeText(energy)) continue;
      score += 20;
    }

    if (voice) {
      if (normalizeText(item.voix) !== normalizeText(voice)) continue;
      score += 18;
    }

    if (selectedGenres.length > 0) {
      const itemGenres = (item.genres || []).map(normalizeText);
      const blob = buildSearchBlob(item);
      let allMatch = true;
      for (const g of selectedGenres) {
        const ng = normalizeText(g);
        if (itemGenres.includes(ng) || termMatchesBlob(blob, ng)) {
          score += 22;
        } else {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }

    if (typedTerms.length > 0) {
      const blob = buildSearchBlob(item);
      let allTermsMatch = true;
      for (const term of typedTerms) {
        if (termMatchesBlob(blob, term)) {
          score += 15;
        } else {
          allTermsMatch = false;
          break;
        }
      }
      if (!allTermsMatch) continue;
    }

    if (item.contentKind === 'playlist-video') score += 5;

    scored.push({ item, score });
  }

  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.item);
}

/**
 * Roulette musicale inspirée de MAI_V2 : tire 5 suggestions en évitant la sélection précédente.
 */
function pickRandomSuggestions(matches, count = 5, previousIds = new Set()) {
  const list = Array.isArray(matches) ? matches : [];
  const shuffle = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  if (list.length <= count) {
    return shuffle(list);
  }

  const prev = previousIds instanceof Set ? previousIds : new Set(previousIds || []);
  const freshPool = list.filter((it) => !prev.has(it.id));
  const chosen = shuffle(freshPool).slice(0, count);

  if (chosen.length < count) {
    const chosenIds = new Set(chosen.map((it) => it.id));
    const extras = shuffle(list.filter((it) => !chosenIds.has(it.id)));
    chosen.push(...extras.slice(0, count - chosen.length));
  }

  return chosen;
}

/**
 * Sélectionne la prochaine musique ayant le même mood que `currentItem` dans `candidates`,
 * sans jamais rejouer exactement la même musique (et en évitant les titres récemment joués).
 */
function extractItemMood(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.mood && typeof item.mood === 'object') return item.mood;
  if (item.ambiance || item.energie || item.voix || Array.isArray(item.genres)) {
    return {
      ambiance: item.ambiance || '',
      energie: item.energie || '',
      voix: item.voix || '',
      genres: Array.isArray(item.genres) ? item.genres : [],
    };
  }
  return analyzeMood(item);
}

function pickNextSameMoodItem(currentItem, candidates, recentIds = []) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length === 0) return null;

  const currentId = currentItem && currentItem.id ? String(currentItem.id) : '';
  const currentTitleNorm = normalizeText((currentItem && (currentItem.titre || currentItem.title)) || '');
  const recentSet = recentIds instanceof Set ? recentIds : new Set(recentIds || []);

  // Ne jamais rejouer exactement la même vidéo (même ID ou même titre normalisé)
  const notSame = list.filter((it) => {
    if (!it || !it.id) return false;
    if (currentId && String(it.id) === currentId) return false;
    const t = normalizeText(it.titre || it.title || '');
    if (currentTitleNorm && t && t === currentTitleNorm) return false;
    return true;
  });

  if (notSame.length === 0) return null;

  // Préférer les titres non encore joués récemment
  const unplayed = notSame.filter((it) => !recentSet.has(it.id));
  const pool = unplayed.length > 0 ? unplayed : notSame;

  const refMood = currentItem ? extractItemMood(currentItem) : null;

  if (!refMood) {
    return pool[Math.floor(Math.random() * pool.length)];
  }

  const refAmbiance = refMood.ambiance || '';
  const refEnergie = refMood.energie || '';
  const refVoix = refMood.voix || '';
  const refGenres = new Set((refMood.genres || []).map((g) => normalizeText(g)));

  let bestScore = -1;
  let bestBucket = [];

  for (const it of pool) {
    const m = extractItemMood(it);
    let score = 0;
    if (refAmbiance && m.ambiance === refAmbiance) score += 100;
    if (refEnergie && m.energie === refEnergie) score += 35;
    if (refVoix && m.voix === refVoix) score += 15;
    if (refGenres.size > 0 && Array.isArray(m.genres)) {
      for (const g of m.genres) {
        if (refGenres.has(normalizeText(g))) {
          score += 12;
          break;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestBucket = [it];
    } else if (score === bestScore) {
      bestBucket.push(it);
    }
  }

  if (bestBucket.length === 0) return pool[0];
  return bestBucket[Math.floor(Math.random() * bestBucket.length)];
}

module.exports = {
  MOOD_LIST,
  ENERGY_LIST,
  VOICE_LIST,
  GENRE_LIST,
  TAG_SYNONYMS,
  analyzeMood,
  enrichItemsWithMood,
  filterAndScoreByMood,
  pickRandomSuggestions,
  pickNextSameMoodItem,
};
