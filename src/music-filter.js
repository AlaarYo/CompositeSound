/**
 * Filtre et classification stricte de contenu musical pour CompositeSound.
 * Garde uniquement : playlists vidéo / mixes, albums, morceaux et OST.
 * Exclut : Shorts, podcasts, réactions, tutos, gaming, actus, essais, vlogs, etc.
 */

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Convertit une durée texte ("4:12", "1:23:45", "45 min", "1h20") en secondes.
 */
function parseDurationToSeconds(text) {
  if (typeof text === 'number' && Number.isFinite(text)) {
    return Math.max(0, Math.floor(text));
  }
  const raw = String(text || '').trim();
  if (!raw) return 0;

  if (/^\d+$/.test(raw)) {
    return parseInt(raw, 10);
  }

  // Format H:MM:SS ou MM:SS
  const colonMatch = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (colonMatch) {
    if (colonMatch[3] !== undefined) {
      return (
        parseInt(colonMatch[1], 10) * 3600 +
        parseInt(colonMatch[2], 10) * 60 +
        parseInt(colonMatch[3], 10)
      );
    }
    return parseInt(colonMatch[1], 10) * 60 + parseInt(colonMatch[2], 10);
  }

  // Format texte FR/EN : "1 h 25 min", "45 min", "1h20", "30 sec"
  const norm = normalizeText(raw);
  const hMatch = norm.match(/(\d+)\s*h(?:eures?|ours?)?(?=\s|$|\d)/);
  const mMatch = norm.match(/(\d+)\s*m(?:in(?:utes?)?)?(?=\s|$|\d)/);
  const sMatch = norm.match(/(\d+)\s*s(?:ec(?:ondes?|onds?)?)?(?=\s|$)/);
  const hCompactMatch =
    !mMatch && !sMatch ? norm.match(/\d+\s*h(?:eures?|ours?)?\s*(\d{1,2})\b/) : null;
  if (hMatch || mMatch || sMatch) {
    const hours = hMatch ? parseInt(hMatch[1], 10) : 0;
    const mins = mMatch
      ? parseInt(mMatch[1], 10)
      : hCompactMatch
      ? parseInt(hCompactMatch[1], 10)
      : 0;
    const secs = sMatch ? parseInt(sMatch[1], 10) : 0;
    return hours * 3600 + mins * 60 + secs;
  }

  return 0;
}

/**
 * Convertit un compteur de vues YouTube FR/EN en entier.
 */
function parseViewsToNumber(text) {
  if (typeof text === 'number' && Number.isFinite(text)) {
    return Math.max(0, Math.floor(text));
  }
  const raw = normalizeText(String(text || '').replace(/[\u00a0\u202f]/g, ' ')).trim();
  if (!raw || raw.includes('aucune vue') || raw.includes('no views')) return 0;

  // Format abrégé avec multiplicateur : "1,2 m de vues", "450 k vues", "1.5M views", "2,1 md"
  const suffixed = raw.match(/(\d+(?:[.,]\d+)?)\s*(md|m|k|b)\b/);
  if (suffixed) {
    const num = parseFloat(suffixed[1].replace(',', '.'));
    const unit = suffixed[2];
    const mult = unit === 'md' || unit === 'b' ? 1e9 : unit === 'm' ? 1e6 : 1e3;
    return Number.isFinite(num) ? Math.round(num * mult) : 0;
  }

  // Format entier complet : "12 345 vues", "1,234,567 views"
  const digitsOnly = raw.replace(/[^\d]/g, '');
  return digitsOnly ? parseInt(digitsOnly, 10) : 0;
}

const EXCLUDED_CATEGORIES = new Set([
  'news & politics',
  'actualites et politique',
  'sports',
  'sport',
  'science & technology',
  'science et technologie',
  'autos & vehicles',
  'auto/moto',
  'howto & style',
  'vie pratique et style',
  'education',
  'comedy',
  'humour',
  'pets & animals',
  'animaux',
  'travel & events',
  'voyages et evenements',
]);

const PODCAST_RE =
  /\b(podcast|episodes?\s*#\d+|interview|debat|conference|ted\s*talk|audiobook|livre audio)\b/;

const NON_MUSIC_TITLE_RE =
  /\b(reaction|reactions|reacts?\s+to|reacting\s+to|first\s+time\s+hearing|review|reviews|critique|tier\s*list|ranking|iceberg|explained|explique|video\s+essay|documentary|documentaire|making\s+of|behind\s+the\s+scenes|breakdown|analysis|analyse|tutorial|tuto|how\s+to\s+play|lesson|cours\s+de|synthesia|tabs|chords|fl\s+studio|ableton|beat\s+making|gameplay|walkthrough|playthrough|let'?s\s+play|speedrun|twitch|vod|trailer|bande[- ]annonce|teaser|unboxing|vlog|q&a|news|actualite|drama|white\s+noise|bruit\s+blanc|guided\s+meditation|hypnose)\b/;

const ASMR_RE = /\basmr\b/;
const RAIN_SOUNDS_RE = /\b(rain\s+sounds|bruit\s+de\s+pluie)\b/;

const AI_MUSIC_RE =
  /\b(ai[\s-]generated(\s+music)?|ai\s+music|made\s+with\s+(suno|udio|ai)|suno\s+ai|udio\s+ai|suno\s*v[234]|ai\s+cover|ai\s+song|ai\s+playlist|ai\s+mix|musique\s+ia|generee?\s+par\s+ia|100%\s+ai|created\s+with\s+ai|generated\s+by\s+ai|ai\s+slop)\b/;
const HUMAN_NO_AI_RE = /\b(no\s+ai|not\s+ai|anti[\s-]ai|sans\s+ia|human\s+curated)\b/;

const STRONG_MUSIC_CONTAINER_RE =
  /\b(playlists?|megamix|mixtape|compilations?|full\s+albums?|album\s+complet|albums?|ost|soundtracks?|bande\s+originale|bgm|songs\s+to|songs\s+that|songs\s+for|music\s+to|music\s+for|musique\s+pour|chansons\s+pour|vinyl\s+set|dj\s+set|boiler\s+room|tiny\s+desk|live\s+session|acoustic\s+session|colors\s+show|jukebox|chill\s+radio|music\s+radio|game\s+music|anime\s+music|film\s+score|discography|full\s+ep)\b|\bmix\b|pov:.*playlist/;

const GENRES_RE =
  /\b(lofi|lo-fi|jazz|smooth\s+jazz|bossa\s+nova|city\s+pop|shibuya-kei|synthwave|vaporwave|retrowave|chillwave|ambient|drum\s+and\s+bass|dnb|jungle|breakcore|techno|house|deep\s+house|uk\s+garage|funk|soul|r&b|neo-soul|hip\s*hop|boom\s+bap|rap|indie|shoegaze|dream\s+pop|post-rock|math\s+rock|rock|metal|classical|classique|piano|orchestral|baroque|chopin|debussy|satie|electronic|electro|idm|downtempo|trip-hop|dub|reggae|afrobeat|folk|psychedelic|acoustic|instrumental|chillhop|beats|phonk|kayokyoku|j-pop|j-rock|k-pop|french\s+touch|nu-disco|disco|swing|bebop|blues|trance|dubstep|grime|grunge|punk|ska|samba|flamenco|celtic|medieval\s+music|bardcore|chiptune|8-bit)\b/;

const OFFICIAL_TRACK_MARKERS_RE =
  /\b(official\s+audio|official\s+music\s+video|official\s+video|lyric\s+video|lyrics|paroles|feat\.?|ft\.?|remastered|remix|extended|slowed|reverb|nightcore|audio\s+officiel|clip\s+officiel)\b/;

const OST_KIND_RE =
  /\b(ost|soundtracks?|bgm|bande\s+originale|game\s+music|anime\s+music|film\s+score)\b/;

const ALBUM_KIND_RE = /\b(full\s+albums?|album\s+complet|albums?|discography|full\s+ep)\b/;

const PLAYLIST_VIDEO_KIND_RE =
  /\b(playlists?|megamix|mixtape|compilations?|songs\s+to|songs\s+that|songs\s+for|music\s+to|music\s+for|musique\s+pour|chansons\s+pour|live\s+session|acoustic\s+session|dj\s+set|vinyl\s+set|boiler\s+room|tiny\s+desk|jukebox|chill\s+radio|music\s+radio)\b|\bmix\b|pov:.*playlist/;

const ARTIST_TITLE_PATTERN = /^[^|]{2,45}\s+[-–—]\s+[^|]{2,60}/;

function detectContentKind(item, titleNorm, combinedText, durationSeconds) {
  const id = String(item.id || '');
  if (
    item.type === 'playlist' ||
    id.startsWith('PL') ||
    id.startsWith('RD') ||
    id.startsWith('OLAK5uy_')
  ) {
    if (id.startsWith('OLAK5uy_')) return 'album';
    return 'yt-playlist';
  }
  if (OST_KIND_RE.test(titleNorm) || OST_KIND_RE.test(combinedText)) return 'ost';
  if (ALBUM_KIND_RE.test(titleNorm)) return 'album';
  if (
    PLAYLIST_VIDEO_KIND_RE.test(titleNorm) ||
    durationSeconds >= 720 ||
    (Array.isArray(item.sommaire) && item.sommaire.length >= 4)
  ) {
    return 'playlist-video';
  }
  return 'track';
}

/**
 * Évalue si un élément YouTube est un contenu musical admissible et détermine son type.
 * @returns {{ isMusic: boolean, contentKind: string, confidence: number, reason: string }}
 */
function classifyContent(item) {
  if (!item || typeof item !== 'object') {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'invalid' };
  }

  const rawTitle = String(item.titre || item.title || '').trim();
  const titleNorm = normalizeText(rawTitle);
  const channelRaw = String(item.channel || item.author || '').trim();
  const channelNorm = normalizeText(channelRaw);
  const descNorm = normalizeText(item.description || '');
  const catNorm = normalizeText(item.category || '');
  const combinedNorm = `${titleNorm} ${channelNorm} ${descNorm}`.trim();
  const titleAndChannelNorm = `${titleNorm} ${channelNorm}`.trim();

  const durationSeconds =
    typeof item.duree_secondes === 'number' && item.duree_secondes > 0
      ? item.duree_secondes
      : parseDurationToSeconds(item.durationText || '');

  // 1. Exclusions strictes immédiates
  if (item.isShort === true || (durationSeconds > 0 && durationSeconds < 50)) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'short' };
  }

  if (
    item.contentType === 'LOCKUP_CONTENT_TYPE_PODCAST' ||
    PODCAST_RE.test(titleAndChannelNorm)
  ) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'podcast' };
  }

  const isTopicOrMusicChannel =
    /\s-\sTopic$/i.test(channelRaw) ||
    /vevo$/i.test(channelRaw) ||
    (!/world\s+records/i.test(channelRaw) && /(?:records|soundtracks?|music)$/i.test(channelRaw.trim()));

  const hasGenreSignal = GENRES_RE.test(combinedNorm);
  const hasContainerSignal = STRONG_MUSIC_CONTAINER_RE.test(combinedNorm);
  const hasOfficialMarker = OFFICIAL_TRACK_MARKERS_RE.test(titleNorm);

  if (
    NON_MUSIC_TITLE_RE.test(titleNorm) &&
    !(
      (item.isOfficialArtist || isTopicOrMusicChannel || OST_KIND_RE.test(titleNorm)) &&
      !/\b(podcast|reaction|reactions|tier\s*list|gameplay|walkthrough|playthrough|let'?s\s+play|speedrun|unboxing|vlog)\b/.test(
        titleNorm
      )
    )
  ) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'non-music-format' };
  }

  if (
    !HUMAN_NO_AI_RE.test(combinedNorm) &&
    (AI_MUSIC_RE.test(titleAndChannelNorm) || AI_MUSIC_RE.test(descNorm))
  ) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'ai-music' };
  }

  if (ASMR_RE.test(titleNorm) && !hasGenreSignal && !hasContainerSignal && !hasOfficialMarker) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'asmr-non-music' };
  }

  if (RAIN_SOUNDS_RE.test(titleNorm) && !hasGenreSignal && !hasContainerSignal) {
    return { isMusic: false, contentKind: 'excluded', confidence: 0, reason: 'ambient-noise' };
  }

  // 2. Signaux positifs pondérés
  let score = 0;
  const reasons = [];

  if (item.fromMusicChip) {
    score += 40;
    reasons.push('music-chip');
  }

  if (item.isOfficialArtist || isTopicOrMusicChannel) {
    score += 55;
    reasons.push('official-artist-channel');
  }

  if (catNorm === 'music' || catNorm === 'musique') {
    score += 45;
    reasons.push('music-category');
  }

  const id = String(item.id || '');
  if (id.startsWith('RD') || id.startsWith('OLAK5uy_')) {
    score += 50;
    reasons.push('yt-music-collection-id');
  } else if (item.type === 'playlist' || id.startsWith('PL')) {
    score += 15;
    reasons.push('yt-playlist-id');
  }

  if (hasContainerSignal) {
    score += 45;
    reasons.push('container-keyword');
  }

  if (hasGenreSignal) {
    score += 30;
    reasons.push('genre');
  }

  if (hasOfficialMarker) {
    score += 30;
    reasons.push('track-marker');
  }

  const trackCount = Array.isArray(item.sommaire) ? item.sommaire.length : 0;
  if (trackCount >= 3) {
    score += 35;
    reasons.push('tracklist');
  }

  if (
    ARTIST_TITLE_PATTERN.test(rawTitle) &&
    (score > 0 || (durationSeconds >= 90 && durationSeconds <= 540))
  ) {
    score += 15;
    reasons.push('artist-title-pattern');
  }

  if (durationSeconds >= 720 && durationSeconds <= 14400 && score > 0) {
    score += 10;
    reasons.push('long-mix-duration');
  } else if (item.fromMusicChip && durationSeconds >= 50 && durationSeconds <= 720) {
    score += 10;
    reasons.push('music-chip-track-duration');
  }

  // Catégorie explicitement non musicale : rejet sauf très fort signal explicite
  if (catNorm && EXCLUDED_CATEGORIES.has(catNorm) && score < 75) {
    return {
      isMusic: false,
      contentKind: 'excluded',
      confidence: score,
      reason: `excluded-category:${catNorm}`,
    };
  }

  const isMusic = score >= 45;
  if (!isMusic) {
    return {
      isMusic: false,
      contentKind: 'excluded',
      confidence: score,
      reason: 'low-music-score',
    };
  }

  return {
    isMusic: true,
    contentKind: detectContentKind(item, titleNorm, combinedNorm, durationSeconds),
    confidence: Math.min(100, score),
    reason: reasons.join('+') || 'music',
  };
}

/**
 * Filtre une liste d'éléments YouTube et ajoute contentKind / confidence.
 */
function filterMusicItems(items, hiddenIds = new Set()) {
  const hidden = hiddenIds instanceof Set ? hiddenIds : new Set(hiddenIds || []);
  const kept = [];
  let excluded = 0;

  for (const item of items || []) {
    if (!item || !item.id || hidden.has(item.id)) {
      excluded++;
      continue;
    }

    const verdict = classifyContent(item);
    if (!verdict.isMusic) {
      excluded++;
      continue;
    }

    kept.push({
      ...item,
      contentKind: verdict.contentKind,
      musicConfidence: verdict.confidence,
      filterReason: verdict.reason,
    });
  }

  return {
    items: kept,
    stats: {
      totalFetched: (items || []).length,
      kept: kept.length,
      excluded,
    },
  };
}

module.exports = {
  normalizeText,
  parseDurationToSeconds,
  parseViewsToNumber,
  classifyContent,
  filterMusicItems,
};
