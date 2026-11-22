const crypto = require('crypto');
const {
  normalizeText,
  parseDurationToSeconds,
  parseViewsToNumber,
} = require('./music-filter');

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

let cachedYtCfg = null;

function resetSessionContext() {
  cachedYtCfg = null;
}

/**
 * Extrait un objet JSON équilibré situé juste après `marker` dans du HTML/JS,
 * en gérant correctement les chaînes "..." et échappements \".
 */
function extractJsonObjectAfter(html, marker) {
  if (!html || !marker) return null;
  const idx = html.indexOf(marker);
  if (idx === -1) return null;

  let pos = marker.endsWith('{') ? idx + marker.length - 1 : idx + marker.length;

  if (!marker.endsWith('{')) {
    while (pos < html.length && /[\s=(]/.test(html[pos])) {
      pos++;
    }
  }

  if (pos >= html.length || html[pos] !== '{') {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = pos; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonStr = html.slice(pos, i + 1);
        try {
          return JSON.parse(jsonStr);
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Fusionne tous les blocs `ytcfg.set({...})` présents dans la page HTML YouTube.
 */
function extractYtCfg(html) {
  if (!html) return null;
  const merged = {};
  let found = false;
  let searchFrom = 0;

  while (searchFrom < html.length) {
    const idx = html.indexOf('ytcfg.set(', searchFrom);
    if (idx === -1) break;
    const obj = extractJsonObjectAfter(html.slice(idx), 'ytcfg.set(');
    if (obj && typeof obj === 'object') {
      Object.assign(merged, obj);
      found = true;
    }
    searchFrom = idx + 'ytcfg.set('.length;
  }

  return found ? merged : null;
}

/**
 * Parse un fichier de cookies (tableau JSON ou format Netscape cookies.txt).
 */
function parseCookiesText(content) {
  const raw = String(content || '').trim();
  if (!raw) return [];

  if (raw.startsWith('[') || raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed.cookies || [];
    return list
      .filter((c) => c && c.name && typeof c.value !== 'undefined')
      .map((c) => ({
        name: String(c.name),
        value: String(c.value),
        domain: String(c.domain || '.youtube.com'),
        path: String(c.path || '/'),
        secure: c.secure !== false,
        httpOnly: Boolean(c.httpOnly),
        expirationDate: c.expirationDate ? Number(c.expirationDate) : undefined,
      }));
  }

  // Format Netscape cookies.txt
  const cookies = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let httpOnly = false;
    let working = trimmed;
    if (working.startsWith('#HttpOnly_')) {
      httpOnly = true;
      working = working.slice('#HttpOnly_'.length);
    } else if (working.startsWith('#')) {
      continue;
    }

    const cols = working.split('\t');
    if (cols.length < 7) continue;

    const domain = cols[0].trim();
    const path = cols[2].trim() || '/';
    const secure = cols[3].trim().toUpperCase() === 'TRUE';
    const exp = parseInt(cols[4].trim(), 10);
    const name = cols[5].trim();
    const value = cols.slice(6).join('\t');

    if (!name) continue;
    cookies.push({
      name,
      value,
      domain,
      path,
      secure,
      httpOnly,
      expirationDate: Number.isFinite(exp) && exp > 0 ? exp : undefined,
    });
  }

  return cookies;
}

/**
 * Génère l'en-tête SAPISIDHASH requis pour les requêtes authentifiées YouTube InnerTube.
 */
function generateSapisidHash(
  sapisid,
  origin = 'https://www.youtube.com',
  timestampSec = Math.floor(Date.now() / 1000)
) {
  if (!sapisid) return null;
  const hash = crypto
    .createHash('sha1')
    .update(`${timestampSec} ${sapisid} ${origin}`)
    .digest('hex');
  return `SAPISIDHASH ${timestampSec}_${hash}`;
}

/**
 * Lit les cookies YouTube actifs de la session Electron.
 */
async function buildSessionCookieContext(electronSession) {
  const all = await electronSession.cookies.get({});
  const ytCookies = all.filter(
    (c) =>
      c.domain &&
      (c.domain === 'youtube.com' ||
        c.domain.endsWith('.youtube.com') ||
        c.domain === 'www.youtube.com')
  );

  const byName = new Map();
  for (const c of ytCookies) {
    if (!byName.has(c.name) || c.domain === '.youtube.com') {
      byName.set(c.name, c);
    }
  }

  const cookieHeader = Array.from(byName.values())
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  const sapisid =
    (byName.get('SAPISID') && byName.get('SAPISID').value) ||
    (byName.get('__Secure-3PAPISID') && byName.get('__Secure-3PAPISID').value) ||
    (byName.get('__Secure-1PAPISID') && byName.get('__Secure-1PAPISID').value) ||
    null;
  const sapisid1p = (byName.get('__Secure-1PAPISID') && byName.get('__Secure-1PAPISID').value) || null;
  const sapisid3p = (byName.get('__Secure-3PAPISID') && byName.get('__Secure-3PAPISID').value) || null;

  const hasAuth =
    byName.has('LOGIN_INFO') ||
    byName.has('SID') ||
    byName.has('SAPISID') ||
    (byName.has('__Secure-1PSID') && byName.has('__Secure-1PAPISID'));

  return {
    cookieHeader,
    sapisid,
    sapisid1p,
    sapisid3p,
    hasAuth,
    cookiesCount: byName.size,
  };
}

function getText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (typeof node.content === 'string') return node.content;
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => r.text || '').join('');
  }
  return '';
}

function pickBestThumbnail(thumbnails, fallbackVideoId) {
  if (Array.isArray(thumbnails) && thumbnails.length > 0) {
    const sorted = [...thumbnails].sort((a, b) => (a.width || 0) - (b.width || 0));
    const chosen = sorted[sorted.length - 1];
    if (chosen && chosen.url) {
      return chosen.url.startsWith('//') ? `https:${chosen.url}` : chosen.url;
    }
  }
  if (fallbackVideoId && !fallbackVideoId.startsWith('PL') && !fallbackVideoId.startsWith('RD')) {
    return `https://i.ytimg.com/vi/${fallbackVideoId}/hqdefault.jpg`;
  }
  return '';
}

function timestampToSeconds(ts) {
  const parts = String(ts).split(':').map((p) => parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function formatSecondsToTimestamp(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/**
 * Extrait un sommaire de pistes/chapitres depuis une description YouTube.
 */
function parseTracklistFromText(text) {
  if (!text || typeof text !== 'string') return [];
  const lines = text.split(/\r?\n/);
  const entries = [];
  const seenSeconds = new Set();

  const startRe = /^\s*(?:[-*•·]|\d+[.)])?\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*(?:[-–—:|•·]\s*|\s+)(.+?)\s*$/;
  const endRe = /^\s*(.+?)\s*[-–—:|•·]?\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length < 6) continue;

    let ts = null;
    let title = null;

    const mStart = line.match(startRe);
    if (mStart) {
      ts = mStart[1];
      title = mStart[2];
    } else {
      const mEnd = line.match(endRe);
      if (mEnd && !/^\d{1,2}:\d{2}/.test(mEnd[1])) {
        title = mEnd[1];
        ts = mEnd[2];
      }
    }

    if (!ts || !title) continue;
    const cleanTitle = title.replace(/^[-–—:|•·\s]+|[-–—:|•·\s]+$/g, '').trim();
    if (!cleanTitle || cleanTitle.length < 2) continue;

    const seconds = timestampToSeconds(ts);
    if (seenSeconds.has(seconds)) continue;
    seenSeconds.add(seconds);

    entries.push({
      time: formatSecondsToTimestamp(seconds),
      seconds,
      title: cleanTitle,
    });
  }

  if (entries.length < 2) return [];
  return entries.sort((a, b) => a.seconds - b.seconds);
}

function parseVideoRenderer(r, options = {}) {
  const id = r.videoId;
  if (!id) return null;

  const navUrl = r.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '';
  const isShort = Boolean(
    r.navigationEndpoint?.reelWatchEndpoint || navUrl.includes('/shorts/')
  );

  let durationText = getText(r.lengthText);
  if (!durationText && Array.isArray(r.thumbnailOverlays)) {
    for (const ov of r.thumbnailOverlays) {
      const ts = ov.thumbnailOverlayTimeStatusRenderer;
      if (ts) {
        if (ts.style === 'SHORTS') {
          return { id, type: 'video', titre: getText(r.title), isShort: true };
        }
        durationText = getText(ts.text);
        break;
      }
    }
  }

  const badges = r.ownerBadges || [];
  const isOfficialArtist = badges.some((b) => {
    const mr = b.metadataBadgeRenderer || {};
    return (
      mr.style === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' ||
      mr.icon?.iconType === 'OFFICIAL_ARTIST_BADGE' ||
      mr.icon?.iconType === 'MUSIC_NOTE'
    );
  });

  const viewsText = getText(r.viewCountText || r.shortViewCountText);
  const snippets = Array.isArray(r.detailedMetadataSnippets)
    ? r.detailedMetadataSnippets.map((s) => getText(s.snippetText)).join(' ')
    : '';
  const description = getText(r.descriptionSnippet) || snippets;

  const channelId =
    r.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
    r.longBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
    r.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
    r.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.navigationEndpoint
      ?.browseEndpoint?.browseId ||
    '';

  return {
    id,
    type: 'video',
    titre: getText(r.title),
    channel: getText(r.ownerText || r.longBylineText || r.shortBylineText),
    channelId,
    isOfficialArtist,
    durationText,
    duree_secondes: parseDurationToSeconds(durationText),
    viewsText,
    vues: parseViewsToNumber(viewsText),
    publishedText: getText(r.publishedTimeText),
    thumbnail: pickBestThumbnail(r.thumbnail?.thumbnails, id),
    description,
    isShort,
    fromMusicChip: Boolean(options.fromMusicChip),
  };
}

function parsePlaylistOrRadioRenderer(r, options = {}) {
  const id = r.playlistId;
  if (!id) return null;

  const thumbs =
    r.thumbnail?.thumbnails ||
    r.thumbnails?.[0]?.thumbnails ||
    r.thumbnailRenderer?.playlistVideoThumbnailRenderer?.thumbnail?.thumbnails;
  const seedVideoId = r.navigationEndpoint?.watchEndpoint?.videoId || null;
  const videoCountText = getText(r.videoCountText) || (r.videoCount ? `${r.videoCount}` : '');

  return {
    id,
    type: 'playlist',
    seedVideoId,
    titre: getText(r.title),
    channel: getText(r.shortBylineText || r.longBylineText) || 'YouTube',
    isOfficialArtist: false,
    durationText: videoCountText,
    duree_secondes: 0,
    viewsText: '',
    vues: 0,
    publishedText: '',
    thumbnail: pickBestThumbnail(thumbs, seedVideoId || id),
    description: videoCountText ? `Playlist YouTube (${videoCountText})` : 'Playlist YouTube',
    isShort: false,
    fromMusicChip: Boolean(options.fromMusicChip),
  };
}

function collectLockupOverlayInfo(node, state = { durationText: '', isShort: false }) {
  if (!node || typeof node !== 'object') return state;
  if (Array.isArray(node)) {
    for (const item of node) collectLockupOverlayInfo(item, state);
    return state;
  }

  if (node.thumbnailBadgeViewModel) {
    const badge = node.thumbnailBadgeViewModel;
    if (badge.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_SHORTS') {
      state.isShort = true;
    }
    const text = String(badge.text || '').trim();
    if (text && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) {
      state.durationText = text;
    } else if (text && !state.durationText && /\d/.test(text)) {
      state.durationText = text;
    }
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectLockupOverlayInfo(val, state);
    }
  }
  return state;
}

function hasArtistBadgeInLockup(meta) {
  const serialized = JSON.stringify(meta || {});
  return (
    serialized.includes('MUSIC_NOTE') ||
    serialized.includes('OFFICIAL_ARTIST_BADGE') ||
    serialized.includes('AUDIO_BADGE') ||
    serialized.includes('VERIFIED_ARTIST')
  );
}

function parseLockupViewModel(vm, options = {}) {
  const contentType = vm.contentType || '';
  const tapCmd = vm.rendererContext?.commandContext?.onTap?.innertubeCommand || {};
  const watchEp = tapCmd.watchEndpoint || {};
  const browseEp = tapCmd.browseEndpoint || {};

  const isPlaylist =
    contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
    contentType === 'LOCKUP_CONTENT_TYPE_ALBUM' ||
    String(vm.contentId || '').startsWith('PL') ||
    String(vm.contentId || '').startsWith('RD') ||
    String(vm.contentId || '').startsWith('OLAK5uy_');

  const id = isPlaylist
    ? vm.contentId || watchEp.playlistId || (browseEp.browseId || '').replace(/^VL/, '')
    : vm.contentId || watchEp.videoId;

  if (!id) return null;

  const meta = vm.metadata?.lockupMetadataViewModel || {};
  const title = getText(meta.title);
  const rows = meta.metadata?.contentMetadataViewModel?.metadataRows || [];

  let channel = '';
  let viewsText = '';
  let publishedText = '';

  const rowTexts = rows.map((row) =>
    (row.metadataParts || []).map((part) => getText(part.text)).filter(Boolean)
  );

  if (rowTexts[0] && rowTexts[0].length > 0) {
    channel = rowTexts[0][0];
  }

  for (let i = 0; i < rowTexts.length; i++) {
    for (const part of rowTexts[i]) {
      const norm = normalizeText(part);
      if (/\b(vues?|views?)\b/.test(norm)) {
        viewsText = part;
      } else if (/\b(il y a|ago|streamed|diffus)\b/.test(norm)) {
        publishedText = part;
      } else if (i === 0 && !channel) {
        channel = part;
      }
    }
  }

  const thumbSources =
    vm.contentImage?.thumbnailViewModel?.image?.sources ||
    vm.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image
      ?.sources ||
    [];

  const overlayInfo = collectLockupOverlayInfo(vm.contentImage || {});
  const isShort = Boolean(
    overlayInfo.isShort ||
      tapCmd.reelWatchEndpoint ||
      (browseEp.canonicalBaseUrl || '').includes('/shorts/')
  );

  const seedVideoId = watchEp.videoId || null;

  let channelId =
    meta.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand
      ?.browseEndpoint?.browseId || '';
  if (!channelId && Array.isArray(rows)) {
    for (const row of rows) {
      for (const part of row.metadataParts || []) {
        const runs = part?.text?.commandRuns || [];
        for (const run of runs) {
          const bid = run?.onTap?.innertubeCommand?.browseEndpoint?.browseId || '';
          if (bid && bid.startsWith('UC')) {
            channelId = bid;
            break;
          }
        }
        if (channelId) break;
      }
      if (channelId) break;
    }
  }

  return {
    id,
    type: isPlaylist ? 'playlist' : 'video',
    contentType,
    seedVideoId,
    titre: title,
    channel: channel || (isPlaylist ? 'YouTube' : ''),
    channelId,
    isOfficialArtist: hasArtistBadgeInLockup(meta),
    durationText: overlayInfo.durationText,
    duree_secondes: isPlaylist ? 0 : parseDurationToSeconds(overlayInfo.durationText),
    viewsText,
    vues: parseViewsToNumber(viewsText),
    publishedText,
    thumbnail: pickBestThumbnail(thumbSources, seedVideoId || id),
    description: '',
    isShort,
    fromMusicChip: Boolean(options.fromMusicChip),
  };
}

/**
 * Extrait récursivement les cartes vidéo/playlist, les chips de filtre et le token de continuation
 * depuis ytInitialData ou une réponse youtubei/v1/browse.
 */
function parseBrowseItems(data, options = {}) {
  const items = [];
  const chips = [];
  const continuationTokens = [];
  const seenIds = new Set();
  const seenChips = new Set();

  function addItem(item) {
    if (!item || !item.id || !item.titre || seenIds.has(item.id)) return;
    seenIds.add(item.id);
    items.push(item);
  }

  function isShortsShelf(shelf) {
    if (!shelf || typeof shelf !== 'object') return false;
    const title = normalizeText(getText(shelf.title));
    if (title === 'shorts' || title.includes('youtube shorts')) return true;
    if (shelf.icon?.iconType === 'YOUTUBE_SHORTS_BRAND_24') return true;
    return false;
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }

    // Exclure explicitement les sections/cartes Shorts
    if (node.reelItemRenderer || node.shortsLockupViewModel || node.reelShelfRenderer) {
      return;
    }
    if (node.richSectionRenderer) {
      const shelf = node.richSectionRenderer.content?.richShelfRenderer;
      if (isShortsShelf(shelf)) return;
    }

    if (node.feedFilterChipBarRenderer && Array.isArray(node.feedFilterChipBarRenderer.contents)) {
      for (const c of node.feedFilterChipBarRenderer.contents) {
        const chip = c.chipCloudChipRenderer;
        if (!chip) continue;
        const label = getText(chip.text).trim();
        const token = chip.navigationEndpoint?.continuationCommand?.token || null;
        if (label && !seenChips.has(label)) {
          seenChips.add(label);
          chips.push({
            label,
            token,
            isSelected: Boolean(chip.isSelected),
          });
        }
      }
    }

    if (node.continuationItemRenderer) {
      const token = node.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token;
      if (token && !continuationTokens.includes(token)) {
        continuationTokens.push(token);
      }
    }

    if (node.videoRenderer) {
      addItem(parseVideoRenderer(node.videoRenderer, options));
      return;
    }

    if (node.gridVideoRenderer) {
      addItem(parseVideoRenderer(node.gridVideoRenderer, options));
      return;
    }

    if (node.compactVideoRenderer) {
      addItem(parseVideoRenderer(node.compactVideoRenderer, options));
      return;
    }

    if (node.playlistRenderer) {
      addItem(parsePlaylistOrRadioRenderer(node.playlistRenderer, options));
      return;
    }

    if (node.radioRenderer) {
      addItem(parsePlaylistOrRadioRenderer(node.radioRenderer, options));
      return;
    }

    if (node.lockupViewModel) {
      addItem(parseLockupViewModel(node.lockupViewModel, options));
      return;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        walk(val);
      }
    }
  }

  walk(data);

  return {
    items,
    chips,
    continuationToken: continuationTokens[0] || null,
    continuationTokens,
  };
}

function buildInnerTubeHeaders(cfg, cookieContext, useNativeSessionFetch = false) {
  const clientVersion = (cfg && cfg.INNERTUBE_CLIENT_VERSION) || '2.20250101.00.00';
  const headers = {
    'User-Agent': CHROME_USER_AGENT,
    'Content-Type': 'application/json',
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com/',
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    'X-YouTube-Client-Name': '1',
    'X-YouTube-Client-Version': clientVersion,
    'X-Goog-AuthUser': String((cfg && cfg.SESSION_INDEX) ?? 0),
  };

  if (cfg && cfg.DELEGATED_SESSION_ID) {
    headers['X-Goog-PageId'] = String(cfg.DELEGATED_SESSION_ID);
  }
  if (cfg && cfg.VISITOR_DATA) {
    headers['X-Goog-Visitor-Id'] = String(cfg.VISITOR_DATA);
  }
  // Avec session.defaultSession.fetch(), Chromium gère automatiquement le Cookie jar
  // ET sauvegarde les en-têtes Set-Cookie de rotation sur le disque.
  if (!useNativeSessionFetch && cookieContext && cookieContext.cookieHeader) {
    headers.Cookie = cookieContext.cookieHeader;
  }
  if (cookieContext && (cookieContext.sapisid || cookieContext.sapisid1p || cookieContext.sapisid3p)) {
    const ts = Math.floor(Date.now() / 1000);
    const origin = 'https://www.youtube.com';
    const parts = [];
    if (cookieContext.sapisid) {
      const h = generateSapisidHash(cookieContext.sapisid, origin, ts);
      if (h) parts.push(h);
    }
    if (cookieContext.sapisid1p) {
      const h1 = crypto.createHash('sha1').update(`${ts} ${cookieContext.sapisid1p} ${origin}`).digest('hex');
      parts.push(`SAPISID1PHASH ${ts}_${h1}`);
    }
    if (cookieContext.sapisid3p) {
      const h3 = crypto.createHash('sha1').update(`${ts} ${cookieContext.sapisid3p} ${origin}`).digest('hex');
      parts.push(`SAPISID3PHASH ${ts}_${h3}`);
    }
    if (parts.length > 0) headers.Authorization = parts.join(' ');
  }

  return headers;
}

function withTimeoutInit(init = {}, timeoutMs = 15000) {
  if (init && init.signal) return init;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { ...init, signal: AbortSignal.timeout(timeoutMs) };
  }
  return init;
}

function performFetch(electronSession, url, init = {}) {
  const fetchInit = withTimeoutInit(init, 15000);
  if (electronSession && typeof electronSession.fetch === 'function') {
    return electronSession.fetch(url, {
      ...fetchInit,
      credentials: 'include',
    });
  }
  return fetch(url, fetchInit);
}

function buildInnerTubeContext(cfg) {
  return {
    client: {
      clientName: 'WEB',
      clientVersion: (cfg && cfg.INNERTUBE_CLIENT_VERSION) || '2.20250101.00.00',
      hl: (cfg && cfg.HL) || 'fr',
      gl: (cfg && cfg.GL) || 'FR',
      visitorData: (cfg && cfg.VISITOR_DATA) || undefined,
    },
  };
}

async function callInnerTube(electronSession, endpoint, body, cfg, cookieContext) {
  const apiKeyParam = cfg && cfg.INNERTUBE_API_KEY ? `?key=${encodeURIComponent(cfg.INNERTUBE_API_KEY)}` : '';
  const url = `https://www.youtube.com/youtubei/v1/${endpoint}${apiKeyParam}`;
  const useNativeSessionFetch = Boolean(electronSession && typeof electronSession.fetch === 'function');
  const res = await performFetch(electronSession, url, {
    method: 'POST',
    headers: buildInnerTubeHeaders(cfg, cookieContext, useNativeSessionFetch),
    body: JSON.stringify({
      context: buildInnerTubeContext(cfg),
      ...body,
    }),
  });
  if (!res.ok) {
    throw new Error(`YouTube InnerTube ${endpoint} HTTP ${res.status}`);
  }
  return res.json();
}

async function bootstrapHomeContext(electronSession) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  const useNativeSessionFetch = Boolean(electronSession && typeof electronSession.fetch === 'function');
  const headers = {
    'User-Agent': CHROME_USER_AGENT,
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
  };
  if (!useNativeSessionFetch && cookieContext.cookieHeader) {
    headers.Cookie = cookieContext.cookieHeader;
  }

  const res = await performFetch(electronSession, 'https://www.youtube.com/', { headers });
  if (!res.ok) {
    throw new Error(`Chargement accueil YouTube impossible (HTTP ${res.status})`);
  }
  const html = await res.text();
  const cfg = extractYtCfg(html);
  if (cfg) cachedYtCfg = cfg;

  const initialData =
    extractJsonObjectAfter(html, 'var ytInitialData = ') ||
    extractJsonObjectAfter(html, 'window["ytInitialData"] = ') ||
    extractJsonObjectAfter(html, 'ytInitialData = ');

  return { cfg, initialData, cookieContext };
}

/**
 * Maintien silencieux de la session YouTube via session.defaultSession.fetch()
 * pour déclencher la rotation naturelle des cookies sans surcharger le réseau.
 */
async function keepSessionAlive(electronSession) {
  try {
    const cookieContext = await buildSessionCookieContext(electronSession);
    if (!cookieContext.hasAuth) return false;
    await performFetch(electronSession, 'https://www.youtube.com/generate_204', {
      method: 'GET',
      headers: { 'User-Agent': CHROME_USER_AGENT },
    });
    return true;
  } catch {
    return false;
  }
}

function mergeItems(targetMap, incoming) {
  for (const item of incoming) {
    const prev = targetMap.get(item.id);
    if (!prev) {
      targetMap.set(item.id, item);
      continue;
    }
    targetMap.set(item.id, {
      ...prev,
      ...item,
      fromMusicChip: Boolean(prev.fromMusicChip || item.fromMusicChip),
      duree_secondes: item.duree_secondes || prev.duree_secondes || 0,
      durationText: item.durationText || prev.durationText || '',
      vues: item.vues || prev.vues || 0,
      viewsText: item.viewsText || prev.viewsText || '',
      channel: item.channel || prev.channel || '',
      thumbnail: item.thumbnail || prev.thumbnail || '',
      isOfficialArtist: Boolean(prev.isOfficialArtist || item.isOfficialArtist),
      seedVideoId: item.seedVideoId || prev.seedVideoId || null,
    });
  }
}

/**
 * Récupère les recommandations personnalisées du compte YouTube connecté.
 */
async function fetchHomeRecommendations(electronSession, options = {}) {
  const cookieContext = await buildSessionCookieContext(electronSession);

  if (options.continuationToken) {
    let cfg = cachedYtCfg;
    if (!cfg) {
      const boot = await bootstrapHomeContext(electronSession);
      cfg = boot.cfg;
    }
    const loggedIn = cfg ? cfg.LOGGED_IN !== false : cookieContext.hasAuth;
    if (!loggedIn) {
      return {
        items: [],
        continuationTokens: [],
        loggedIn: false,
        sessionExpired: Boolean(cookieContext.hasAuth),
        rawCount: 0,
      };
    }

    const browseRes = await callInnerTube(
      electronSession,
      'browse',
      { continuation: options.continuationToken },
      cfg,
      cookieContext
    );
    const parsed = parseBrowseItems(browseRes, {
      fromMusicChip: Boolean(options.fromMusicChip),
    });

    return {
      items: parsed.items,
      continuationTokens: parsed.continuationTokens.map((t) => ({
        token: t,
        fromMusicChip: Boolean(options.fromMusicChip),
      })),
      loggedIn: true,
      sessionExpired: false,
      rawCount: parsed.items.length,
    };
  }

  // Chargement initial plafonné à 5 requêtes réseau max
  const { cfg, initialData } = await bootstrapHomeContext(electronSession);
  const loggedIn = cfg ? cfg.LOGGED_IN !== false && cookieContext.hasAuth : cookieContext.hasAuth;

  if (!loggedIn) {
    return {
      items: [],
      continuationTokens: [],
      loggedIn: false,
      sessionExpired: Boolean(cookieContext.hasAuth),
      rawCount: 0,
    };
  }

  const itemMap = new Map();
  const nextContinuations = [];

  if (initialData) {
    const homeParsed = parseBrowseItems(initialData, { fromMusicChip: false });
    mergeItems(itemMap, homeParsed.items);

    const musicChip = homeParsed.chips.find((c) =>
      /^(musique|music)$/i.test(normalizeText(c.label))
    );
    const mixChip = homeParsed.chips.find((c) =>
      /^(mix|mixes)$/i.test(normalizeText(c.label))
    );

    let budget = 4; // +1 appel déjà fait sur youtube.com = 5 max

    if (musicChip && musicChip.token && budget > 0) {
      try {
        budget--;
        const musicData = await callInnerTube(
          electronSession,
          'browse',
          { continuation: musicChip.token },
          cfg,
          cookieContext
        );
        const musicParsed = parseBrowseItems(musicData, { fromMusicChip: true });
        mergeItems(itemMap, musicParsed.items);

        if (musicParsed.continuationToken && budget > 0) {
          budget--;
          const musicPage2 = await callInnerTube(
            electronSession,
            'browse',
            { continuation: musicParsed.continuationToken },
            cfg,
            cookieContext
          );
          const page2Parsed = parseBrowseItems(musicPage2, { fromMusicChip: true });
          mergeItems(itemMap, page2Parsed.items);
          for (const t of page2Parsed.continuationTokens) {
            nextContinuations.push({ token: t, fromMusicChip: true });
          }
        } else if (musicParsed.continuationToken) {
          nextContinuations.push({ token: musicParsed.continuationToken, fromMusicChip: true });
        }
      } catch (err) {
        console.warn('[YouTube] Erreur chip Musique:', err.message);
      }
    }

    if (mixChip && mixChip.token && budget > 0) {
      try {
        budget--;
        const mixData = await callInnerTube(
          electronSession,
          'browse',
          { continuation: mixChip.token },
          cfg,
          cookieContext
        );
        const mixParsed = parseBrowseItems(mixData, { fromMusicChip: true });
        mergeItems(itemMap, mixParsed.items);
      } catch (err) {
        console.warn('[YouTube] Erreur chip Mix:', err.message);
      }
    }

    if (homeParsed.continuationToken && budget > 0) {
      try {
        budget--;
        const homePage2 = await callInnerTube(
          electronSession,
          'browse',
          { continuation: homeParsed.continuationToken },
          cfg,
          cookieContext
        );
        const home2Parsed = parseBrowseItems(homePage2, { fromMusicChip: false });
        mergeItems(itemMap, home2Parsed.items);
        for (const t of home2Parsed.continuationTokens) {
          nextContinuations.push({ token: t, fromMusicChip: false });
        }
      } catch (err) {
        console.warn('[YouTube] Erreur continuation accueil:', err.message);
      }
    } else if (homeParsed.continuationToken) {
      nextContinuations.push({ token: homeParsed.continuationToken, fromMusicChip: false });
    }
  }

  return {
    items: Array.from(itemMap.values()),
    continuationTokens: nextContinuations,
    loggedIn: true,
    sessionExpired: false,
    rawCount: itemMap.size,
  };
}

function findFirstByKey(node, targetKey) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const el of node) {
      const found = findFirstByKey(el, targetKey);
      if (found) return found;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(node, targetKey)) {
    return node[targetKey];
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      const found = findFirstByKey(val, targetKey);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Récupère les informations du compte YouTube connecté (nom, handle, avatar).
 */
async function fetchAccountInfo(electronSession) {
  try {
    const cookieContext = await buildSessionCookieContext(electronSession);
    if (!cookieContext.hasAuth) return null;

    if (!cachedYtCfg) {
      await bootstrapHomeContext(electronSession);
    }
    if (!cachedYtCfg) return null;

    const data = await callInnerTube(electronSession, 'account/account_menu', {}, cachedYtCfg, cookieContext);
    const header = findFirstByKey(data, 'activeAccountHeaderRenderer');
    if (!header) return null;

    const accountName = getText(header.accountName).trim();
    const channelHandle = getText(header.channelHandle).trim();
    const avatarUrl = pickBestThumbnail(header.accountPhoto?.thumbnails, '');

    if (!accountName && !channelHandle) return null;
    return { accountName, channelHandle, avatarUrl };
  } catch {
    return null;
  }
}

function extractNativeChapters(nextData) {
  const chapters = [];
  const seen = new Set();

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }
    const ch = node.chapterRenderer || node.macroMarkersListItemRenderer;
    if (ch) {
      const title = getText(ch.title).trim();
      const ms = Number(ch.timeRangeStartMillis);
      const sec = Number.isFinite(ms)
        ? Math.floor(ms / 1000)
        : timestampToSeconds(getText(ch.timeDescription));
      if (title && !seen.has(sec)) {
        seen.add(sec);
        chapters.push({
          time: formatSecondsToTimestamp(sec),
          seconds: sec,
          title,
        });
      }
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(nextData);
  return chapters.length >= 2 ? chapters.sort((a, b) => a.seconds - b.seconds) : [];
}

/**
 * Récupère description, catégorie, durée et chapitres/tracklist d'une vidéo.
 */
async function fetchVideoDetails(electronSession, videoId) {
  if (!videoId) return null;
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Fallback avec contexte minimal
    }
  }
  const cfg = cachedYtCfg || {};

  const playerData = await callInnerTube(electronSession, 'player', { videoId }, cfg, cookieContext);
  const vd = playerData?.videoDetails || {};
  const micro = playerData?.microformat?.playerMicroformatRenderer || {};

  const description = vd.shortDescription || getText(micro.description) || '';
  const category = micro.category || '';
  const keywords = Array.isArray(vd.keywords) ? vd.keywords.slice(0, 12) : [];
  const durationSeconds = parseInt(vd.lengthSeconds || micro.lengthSeconds || '0', 10) || 0;
  const views = parseInt(vd.viewCount || micro.viewCount || '0', 10) || 0;
  let channelId = vd.channelId || micro.externalChannelId || '';
  let channelAvatar = '';
  let subscriberCountText = '';
  let isSubscribed = null;

  let sommaire = parseTracklistFromText(description);

  if (sommaire.length === 0 || cookieContext.hasAuth) {
    try {
      const nextData = await callInnerTube(electronSession, 'next', { videoId }, cfg, cookieContext);
      if (sommaire.length === 0) {
        sommaire = extractNativeChapters(nextData);
      }
      const sec = findFirstByKey(nextData, 'videoSecondaryInfoRenderer');
      const owner = sec?.owner?.videoOwnerRenderer;
      if (owner) {
        if (!channelId) {
          channelId =
            owner.navigationEndpoint?.browseEndpoint?.browseId ||
            owner.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
            '';
        }
        const thumbs = owner.thumbnail?.thumbnails || [];
        if (thumbs.length > 0) channelAvatar = thumbs[thumbs.length - 1].url || '';
        subscriberCountText = getText(owner.subscriberCountText) || '';
      }
      const subRenderer = sec?.subscribeButton?.subscribeButtonRenderer;
      if (subRenderer && typeof subRenderer.subscribed === 'boolean') {
        isSubscribed = subRenderer.subscribed;
      } else {
        const subVm = findFirstByKey(nextData, 'subscribeButtonViewModel');
        if (subVm) {
          const stateSub = extractSubscribedStateFromPayload(nextData, subVm);
          if (typeof stateSub === 'boolean') isSubscribed = stateSub;
        }
      }
    } catch {
      // Ignorer
    }
  }

  return {
    id: videoId,
    title: vd.title || '',
    author: vd.author || '',
    channelId,
    channelAvatar,
    subscriberCountText,
    isSubscribed,
    thumbnail: pickBestThumbnail(vd.thumbnail?.thumbnails, videoId),
    description,
    category,
    keywords,
    durationSeconds,
    views,
    sommaire,
  };
}

/**
 * Récupère les vidéos/pistes d'une playlist YouTube (PL... ou Mix RD...).
 */
async function fetchPlaylistItems(electronSession, playlistId) {
  if (!playlistId) return [];
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Fallback
    }
  }
  const cfg = cachedYtCfg || {};
  const tracks = [];
  const seen = new Set();

  function collectPlaylistTracks(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) collectPlaylistTracks(el);
      return;
    }

    const r = node.playlistVideoRenderer || node.playlistPanelVideoRenderer;
    if (r && r.videoId && !seen.has(r.videoId)) {
      seen.add(r.videoId);
      const durationText = getText(r.lengthText);
      const seconds = parseInt(r.lengthSeconds || '0', 10) || parseDurationToSeconds(durationText);
      tracks.push({
        videoId: r.videoId,
        title: getText(r.title),
        channel: getText(r.shortBylineText || r.longBylineText),
        time: durationText || (seconds > 0 ? formatSecondsToTimestamp(seconds) : ''),
        seconds: 0,
        durationSeconds: seconds,
        index: tracks.length,
      });
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') collectPlaylistTracks(val);
    }
  }

  if (playlistId.startsWith('RD')) {
    const nextData = await callInnerTube(electronSession, 'next', { playlistId }, cfg, cookieContext);
    collectPlaylistTracks(nextData);
  } else {
    const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
    const browseData = await callInnerTube(electronSession, 'browse', { browseId }, cfg, cookieContext);
    collectPlaylistTracks(browseData);
  }

  return tracks;
}

/**
 * Recherche sur tout YouTube via youtubei/v1/search (fonctionne avec ou sans compte connecté).
 */
async function searchYouTubeMusic(electronSession, query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { items: [], continuationToken: null };

  const cookieContext = electronSession
    ? await buildSessionCookieContext(electronSession)
    : { cookieHeader: '', sapisid: null, hasAuth: false };

  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Fallback avec contexte minimal si bootstrap impossible
    }
  }
  const cfg = cachedYtCfg || {};

  const searchRes = await callInnerTube(
    electronSession,
    'search',
    { query: cleanQuery },
    cfg,
    cookieContext
  );
  const parsed = parseBrowseItems(searchRes, { fromMusicChip: false });
  return {
    items: parsed.items,
    continuationToken: parsed.continuationToken || null,
  };
}

function findCommentsContinuationToken(nextData) {
  let token = null;

  function walk(node) {
    if (!node || typeof node !== 'object' || token) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }

    if (
      node.itemSectionRenderer &&
      (node.itemSectionRenderer.sectionIdentifier === 'comment-item-section' ||
        node.itemSectionRenderer.targetId === 'comments-section')
    ) {
      const contents = node.itemSectionRenderer.contents || [];
      for (const c of contents) {
        const t = c?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
        if (t) {
          token = t;
          return;
        }
      }
    }

    if (
      node.engagementPanelSectionListRenderer &&
      node.engagementPanelSectionListRenderer.panelIdentifier === 'engagement-panel-comments-section'
    ) {
      const t = findFirstByKey(node.engagementPanelSectionListRenderer, 'continuationCommand')?.token;
      if (t) {
        token = t;
        return;
      }
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(nextData);
  return token;
}

/**
 * Extrait les commentaires YouTube (format classique commentRenderer + format moderne commentEntityPayload).
 */
function parseCommentsResponse(data) {
  const comments = [];
  const seen = new Set();

  function addComment(c) {
    if (!c || !c.text) return;
    const key = `${c.author}::${c.text.slice(0, 60)}`;
    if (seen.has(key)) return;
    seen.add(key);
    comments.push(c);
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }

    if (node.commentRenderer) {
      const r = node.commentRenderer;
      addComment({
        id: r.commentId || '',
        author: getText(r.authorText) || 'Utilisateur YouTube',
        avatar: pickBestThumbnail(r.authorThumbnail?.thumbnails, ''),
        text: getText(r.contentText).trim(),
        publishedTime: getText(r.publishedTimeText),
        likes: getText(r.voteCount) || '0',
        isPinned: Boolean(r.pinnedCommentBadge),
        isOwner: Boolean(r.authorIsChannelOwner),
      });
      return;
    }

    if (node.commentEntityPayload) {
      const p = node.commentEntityPayload;
      const author = p.author || {};
      const props = p.properties || {};
      const toolbar = p.toolbar || {};
      addComment({
        id: props.commentId || '',
        author: author.displayName || 'Utilisateur YouTube',
        avatar: author.avatarThumbnailUrl || '',
        text: String(props.content?.content || '').trim(),
        publishedTime: String(props.publishedTime || ''),
        likes: String(toolbar.likeCountNotliked || toolbar.likeCountA11y || '0'),
        isPinned: Boolean(p.pinnedText),
        isOwner: Boolean(author.isCreator),
      });
      return;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(data);
  return comments.slice(0, 35);
}

/**
 * Récupère les commentaires YouTube d'une vidéo.
 */
async function fetchVideoComments(electronSession, videoId) {
  if (!videoId) return [];
  const cookieContext = electronSession
    ? await buildSessionCookieContext(electronSession)
    : { cookieHeader: '', sapisid: null, hasAuth: false };

  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Fallback
    }
  }
  const cfg = cachedYtCfg || {};

  const nextData = await callInnerTube(electronSession, 'next', { videoId }, cfg, cookieContext);
  const token = findCommentsContinuationToken(nextData);
  if (!token) return [];

  const commentsData = await callInnerTube(
    electronSession,
    'next',
    { continuation: token },
    cfg,
    cookieContext
  );
  return parseCommentsResponse(commentsData);
}

// ========================================================
// HISTORIQUE YOUTUBE (pings videostats, comme la page /watch)
// ========================================================
function pickTracking(playerResponse) {
  const pt = playerResponse && playerResponse.playbackTracking;
  const playbackUrl = pt && pt.videostatsPlaybackUrl && pt.videostatsPlaybackUrl.baseUrl;
  const watchtimeUrl = pt && pt.videostatsWatchtimeUrl && pt.videostatsWatchtimeUrl.baseUrl;
  if (!playbackUrl) return null;
  return { playbackUrl, watchtimeUrl: watchtimeUrl || null };
}

/**
 * Récupère les URL de suivi (playbackTracking) d'une vidéo pour le compte connecté.
 * 1) InnerTube /player (léger)  2) secours : page /watch (identique au navigateur).
 */
async function fetchPlaybackTracking(electronSession, videoId) {
  if (!videoId) return null;
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cookieContext.hasAuth) return null;
  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Contexte minimal
    }
  }
  let cfg = cachedYtCfg || {};

  let tracking = null;
  try {
    const data = await callInnerTube(
      electronSession,
      'player',
      { videoId, racyCheckOk: true, contentCheckOk: true },
      cfg,
      cookieContext
    );
    tracking = pickTracking(data);
    if (tracking) tracking.source = 'innertube';
  } catch {
    tracking = null;
  }

  if (!tracking) {
    const useNative = Boolean(electronSession && typeof electronSession.fetch === 'function');
    const headers = {
      'User-Agent': CHROME_USER_AGENT,
      'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    };
    if (!useNative && cookieContext.cookieHeader) headers.Cookie = cookieContext.cookieHeader;
    const res = await performFetch(
      electronSession,
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      { headers }
    );
    if (res.ok) {
      const html = await res.text();
      const pageCfg = extractYtCfg(html);
      if (pageCfg) cfg = { ...cfg, ...pageCfg };
      const playerResponse =
        extractJsonObjectAfter(html, 'var ytInitialPlayerResponse = ') ||
        extractJsonObjectAfter(html, 'ytInitialPlayerResponse = ');
      tracking = pickTracking(playerResponse);
      if (tracking) tracking.source = 'watch-page';
    }
  }

  if (!tracking) return null;
  tracking.clientVersion = cfg.INNERTUBE_CLIENT_VERSION || '2.20250101.00.00';
  tracking.authUser = String(cfg.SESSION_INDEX ?? 0);
  tracking.pageId = cfg.DELEGATED_SESSION_ID ? String(cfg.DELEGATED_SESSION_ID) : null;
  return tracking;
}

/**
 * Envoie un ping videostats authentifié (cookies du compte + SAPISIDHASH).
 */
async function sendStatsPing(electronSession, url, videoId, tracking = {}) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  const headers = {
    'User-Agent': CHROME_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    Origin: 'https://www.youtube.com',
    Referer: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId || '')}`,
    'X-Goog-AuthUser': tracking.authUser || '0',
  };
  if (tracking.pageId) headers['X-Goog-PageId'] = tracking.pageId;
  if (cookieContext.cookieHeader) headers.Cookie = cookieContext.cookieHeader;
  const authParts = [];
  const h0 = generateSapisidHash(cookieContext.sapisid, 'https://www.youtube.com');
  const h1 = generateSapisidHash(cookieContext.sapisid1p, 'https://www.youtube.com');
  const h3 = generateSapisidHash(cookieContext.sapisid3p, 'https://www.youtube.com');
  if (h0) authParts.push(h0);
  if (h1) authParts.push(h1.replace('SAPISIDHASH ', 'SAPISID1PHASH '));
  if (h3) authParts.push(h3.replace('SAPISIDHASH ', 'SAPISID3PHASH '));
  if (authParts.length > 0) headers.Authorization = authParts.join(' ');

  // Utiliser fetch() Node plutôt que session.fetch() : Chromium bloque certaines
  // requêtes GET vers s.youtube.com avec net::ERR_BLOCKED_BY_CLIENT quand Referer/Origin sont forcés.
  const res = await fetch(url, withTimeoutInit({ method: 'GET', headers }, 10000));
  return res.ok;
}

// ========================================================
// ABONNEMENTS & PAGES CHAÎNE (InnerTube)
// ========================================================
function extractSubscribedStateFromPayload(data, subVm) {
  if (!data) return null;
  const key = subVm && subVm.stateEntityStoreKey;
  const mutations =
    data.frameworkUpdates?.entityBatchUpdate?.mutations || [];
  // 1. Correspondance exacte sur stateEntityStoreKey
  if (key) {
    for (const m of mutations) {
      if (m.entityKey === key) {
        const st = m.payload?.subscriptionStateEntity;
        if (st && typeof st.subscribed === 'boolean') return st.subscribed;
      }
    }
  }
  // 2. Fallback sur n'importe quelle subscriptionStateEntity présente dans la réponse
  for (const m of mutations) {
    const st = m.payload?.subscriptionStateEntity;
    if (st && typeof st.subscribed === 'boolean') {
      return st.subscribed;
    }
  }
  const subRenderer = findFirstByKey(data, 'subscribeButtonRenderer');
  if (subRenderer && typeof subRenderer.subscribed === 'boolean') {
    return subRenderer.subscribed;
  }
  if (subVm && typeof subVm.isSubscribed === 'boolean') {
    return subVm.isSubscribed;
  }
  return null;
}

/**
 * Extrait récursivement la liste des chaînes depuis FEchannels (channelRenderer / gridChannelRenderer).
 */
function parseSubscribedChannels(data) {
  const byId = new Map();

  function normalizeAvatar(url) {
    if (!url) return '';
    if (url.startsWith('//')) return 'https:' + url;
    return url;
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }

    const r = node.channelRenderer || node.gridChannelRenderer;
    if (r && r.channelId) {
      const id = r.channelId;
      if (!byId.has(id)) {
        const thumbs = r.thumbnail?.thumbnails || [];
        const avatar = thumbs.length > 0 ? normalizeAvatar(thumbs[thumbs.length - 1].url) : '';
        const handle =
          r.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
          getText(r.subscriberCountText) ||
          '';
        byId.set(id, {
          channelId: id,
          title: getText(r.title) || 'Chaîne YouTube',
          handle: handle.startsWith('/') ? handle.slice(1) : '',
          avatar,
          subscriberCountText: getText(r.subscriberCountText) || getText(r.videoCountText) || '',
        });
      }
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(data);
  return Array.from(byId.values());
}

/**
 * Charge directement une page YouTube authentifiée (/feed/subscriptions, /feed/channels, /feed/history, etc.)
 * et extrait ytcfg + ytInitialData (exactement comme bootstrapHomeContext, fiable avec tous les comptes).
 */
async function fetchYouTubePageData(electronSession, pagePath) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  const useNativeSessionFetch = Boolean(electronSession && typeof electronSession.fetch === 'function');
  const headers = {
    'User-Agent': CHROME_USER_AGENT,
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
  };
  if (!useNativeSessionFetch && cookieContext.cookieHeader) {
    headers.Cookie = cookieContext.cookieHeader;
  }
  const url = pagePath.startsWith('http') ? pagePath : `https://www.youtube.com${pagePath}`;
  const res = await performFetch(electronSession, url, { headers, cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Chargement ${pagePath} impossible (HTTP ${res.status})`);
  }
  const html = await res.text();
  const isConsentPage = html.includes('consent.youtube.com');
  const cfg = extractYtCfg(html);
  if (cfg) cachedYtCfg = cfg;

  const initialData =
    extractJsonObjectAfter(html, 'var ytInitialData = ') ||
    extractJsonObjectAfter(html, 'window["ytInitialData"] = ') ||
    extractJsonObjectAfter(html, 'ytInitialData = ');

  const loggedIn = !isConsentPage && Boolean(cfg && cfg.LOGGED_IN === true);
  return { cfg: cfg || cachedYtCfg || {}, initialData, cookieContext, loggedIn, isConsentPage };
}

/**
 * Récupère les vidéos récentes des abonnements YouTube (/feed/subscriptions + pagination InnerTube).
 */
async function fetchSubscriptionsFeed(electronSession, options = {}) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cookieContext.hasAuth) {
    return { loggedIn: false, sessionExpired: false, items: [], continuationTokens: [] };
  }

  let data = null;
  if (options.continuationToken) {
    if (!cachedYtCfg) {
      try {
        await bootstrapHomeContext(electronSession);
      } catch {
        // Contexte minimal
      }
    }
    data = await callInnerTube(
      electronSession,
      'browse',
      { continuation: options.continuationToken },
      cachedYtCfg || {},
      cookieContext
    );
  } else {
    try {
      const page = await fetchYouTubePageData(electronSession, '/feed/subscriptions');
      if (!page.loggedIn) {
        return { loggedIn: false, sessionExpired: true, items: [], continuationTokens: [] };
      }
      data = page.initialData;
    } catch {
      data = null;
    }
    if (!data) {
      if (!cachedYtCfg) {
        try {
          await bootstrapHomeContext(electronSession);
        } catch {
          // Contexte minimal
        }
      }
      data = await callInnerTube(
        electronSession,
        'browse',
        { browseId: 'FEsubscriptions' },
        cachedYtCfg || {},
        cookieContext
      );
    }
  }

  const parsed = parseBrowseItems(data);
  return {
    loggedIn: true,
    sessionExpired: false,
    items: parsed.items,
    continuationTokens: parsed.continuationTokens,
  };
}

/**
 * Récupère la liste des chaînes auxquelles l'utilisateur est abonné (/feed/channels).
 */
async function fetchSubscribedChannels(electronSession) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cookieContext.hasAuth) {
    return { loggedIn: false, sessionExpired: false, channels: [] };
  }

  let data = null;
  try {
    const page = await fetchYouTubePageData(electronSession, '/feed/channels');
    if (!page.loggedIn) {
      return { loggedIn: false, sessionExpired: true, channels: [] };
    }
    data = page.initialData;
  } catch {
    data = null;
  }

  if (!data) {
    if (!cachedYtCfg) {
      try {
        await bootstrapHomeContext(electronSession);
      } catch {
        // Contexte minimal
      }
    }
    data = await callInnerTube(
      electronSession,
      'browse',
      { browseId: 'FEchannels' },
      cachedYtCfg || {},
      cookieContext
    );
  }

  return {
    loggedIn: true,
    sessionExpired: false,
    channels: parseSubscribedChannels(data),
  };
}

function parseChannelHeader(data, fallbackChannelId = '') {
  const meta = data?.metadata?.channelMetadataRenderer || {};
  const c4 = data?.header?.c4TabbedHeaderRenderer || null;
  const pageHeader = data?.header?.pageHeaderRenderer || null;
  const phVm = pageHeader?.content?.pageHeaderViewModel || null;

  const normalizeImg = (url) => {
    if (!url) return '';
    return url.startsWith('//') ? 'https:' + url : url;
  };

  let avatar = '';
  const metaAvatars = meta.avatar?.thumbnails || [];
  if (metaAvatars.length > 0) avatar = normalizeImg(metaAvatars[metaAvatars.length - 1].url);
  if (!avatar && c4?.avatar?.thumbnails?.length) {
    avatar = normalizeImg(c4.avatar.thumbnails[c4.avatar.thumbnails.length - 1].url);
  }
  if (!avatar && phVm?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources?.length) {
    const srcs = phVm.image.decoratedAvatarViewModel.avatar.avatarViewModel.image.sources;
    avatar = normalizeImg(srcs[srcs.length - 1].url);
  }

  let banner = '';
  const c4Banners = c4?.banner?.thumbnails || [];
  if (c4Banners.length > 0) banner = normalizeImg(c4Banners[c4Banners.length - 1].url);
  const phBanners = phVm?.banner?.imageBannerViewModel?.image?.sources || [];
  if (!banner && phBanners.length > 0) banner = normalizeImg(phBanners[phBanners.length - 1].url);

  let subscriberCountText = getText(c4?.subscriberCountText) || '';
  if (!subscriberCountText && phVm?.metadata?.contentMetadataViewModel?.metadataRows) {
    for (const row of phVm.metadata.contentMetadataViewModel.metadataRows) {
      for (const part of row.metadataParts || []) {
        const txt = getText(part.text);
        if (/abonn|subscrib/i.test(txt)) {
          subscriberCountText = txt;
          break;
        }
      }
      if (subscriberCountText) break;
    }
  }

  const subVm = findFirstByKey(data, 'subscribeButtonViewModel');
  const isSubscribed = extractSubscribedStateFromPayload(data, subVm);

  return {
    channelId: meta.externalId || c4?.channelId || fallbackChannelId,
    title: meta.title || c4?.title || pageHeader?.pageTitle || 'Chaîne YouTube',
    description: meta.description || '',
    handle: (meta.vanityChannelUrl || '').split('/').pop() || '',
    avatar,
    banner,
    subscriberCountText,
    isSubscribed,
  };
}

/**
 * Récupère les infos et les vidéos d'une chaîne YouTube (onglet Vidéos).
 */
async function fetchChannelPage(electronSession, channelId, options = {}) {
  if (!channelId) return { ok: false, channel: null, items: [], continuationTokens: [] };
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cachedYtCfg) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Contexte minimal
    }
  }
  const cfg = cachedYtCfg || {};

  let data = null;
  let parsed = { items: [], continuationTokens: [] };

  if (options.continuationToken) {
    data = await callInnerTube(
      electronSession,
      'browse',
      { continuation: options.continuationToken },
      cfg,
      cookieContext
    );
    parsed = parseBrowseItems(data);
  } else {
    try {
      const page = await fetchYouTubePageData(
        electronSession,
        `/channel/${encodeURIComponent(channelId)}/videos`
      );
      if (page.initialData) {
        data = page.initialData;
        parsed = parseBrowseItems(data);
      }
    } catch {
      data = null;
    }

    if (!data) {
      data = await callInnerTube(
        electronSession,
        'browse',
        { browseId: channelId, params: 'EgZ2aWRlb3PyBgQKAjoA' },
        cfg,
        cookieContext
      );
      parsed = parseBrowseItems(data);
    }

    // Secours : si l'onglet Vidéos est vide (ex: chaîne Artiste / Topic), charger l'accueil de la chaîne
    if (parsed.items.length === 0) {
      try {
        const homePage = await fetchYouTubePageData(
          electronSession,
          `/channel/${encodeURIComponent(channelId)}`
        );
        if (homePage.initialData) {
          const homeParsed = parseBrowseItems(homePage.initialData);
          if (homeParsed.items.length > 0) {
            data = homePage.initialData;
            parsed = homeParsed;
          }
        }
      } catch {
        // Garder data initial
      }
    }
  }

  const channel = options.continuationToken ? null : parseChannelHeader(data, channelId);
  const channelTitle = (channel && channel.title) || options.channelTitle || '';
  const items = (parsed.items || []).map((it) => ({
    ...it,
    channel: it.channel || channelTitle,
    channelId: it.channelId || channelId,
  }));

  return {
    ok: true,
    channel,
    items,
    continuationTokens: parsed.continuationTokens || [],
  };
}

/**
 * S'abonne ou se désabonne d'une chaîne YouTube via InnerTube (vérifie la confirmation YouTube).
 */
async function setChannelSubscription(electronSession, channelId, subscribe = true) {
  if (!channelId) return { ok: false, error: 'Identifiant de chaîne manquant.' };
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cookieContext.hasAuth) {
    return { ok: false, error: 'Connectez-vous à votre compte YouTube pour vous abonner.' };
  }
  if (!cachedYtCfg || !cachedYtCfg.INNERTUBE_API_KEY) {
    try {
      await bootstrapHomeContext(electronSession);
    } catch {
      // Contexte minimal
    }
  }
  const cfg = cachedYtCfg || {};
  const endpoint = subscribe ? 'subscription/subscribe' : 'subscription/unsubscribe';
  const apiKeyParam = cfg.INNERTUBE_API_KEY
    ? `?key=${encodeURIComponent(cfg.INNERTUBE_API_KEY)}`
    : '';
  const url = `https://www.youtube.com/youtubei/v1/${endpoint}${apiKeyParam}`;

  const headers = {
    ...buildInnerTubeHeaders(cfg, cookieContext, false),
    'X-Origin': 'https://www.youtube.com',
    Referer: `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`,
    'X-YouTube-Bootstrap-Logged-In': 'true',
  };

  const body = {
    context: buildInnerTubeContext(cfg),
    channelIds: [channelId],
    params: subscribe ? 'EgIIAhgA' : 'CgIIAhgA',
  };
  if (cfg.DELEGATED_SESSION_ID) {
    body.context.user = { onBehalfOfUser: String(cfg.DELEGATED_SESSION_ID) };
  }

  // Utiliser fetch() Node avec Cookie + X-Origin + SAPISID*HASH :
  // garantit que la mutation est réellement enregistrée sur le compte YouTube.
  const res = await fetch(
    url,
    withTimeoutInit(
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      15000
    )
  );
  if (!res.ok) {
    return { ok: false, error: `YouTube a refusé la requête (HTTP ${res.status}).` };
  }

  const data = await res.json().catch(() => ({}));
  const confirmedState = extractSubscribedStateFromPayload(data, null);
  const hasMutation =
    Boolean(data.frameworkUpdates) ||
    (Array.isArray(data.actions) && data.actions.length > 0) ||
    Boolean(data.newNotificationButton);

  if (typeof confirmedState === 'boolean' && confirmedState !== Boolean(subscribe)) {
    return {
      ok: false,
      error: "YouTube n'a pas confirmé la modification d'abonnement (session peut-être expirée).",
    };
  }
  if (!hasMutation && confirmedState === null) {
    return {
      ok: false,
      error: "YouTube n'a pas enregistré l'abonnement. Resynchronisez vos cookies puis réessayez.",
    };
  }

  return {
    ok: true,
    subscribed: typeof confirmedState === 'boolean' ? confirmedState : Boolean(subscribe),
    channelId,
  };
}

/**
 * Parse FEhistory en conservant les groupes par date (Aujourd'hui, Hier, ...) comme sur youtube.com/feed/history.
 */
function parseHistoryResponse(data) {
  const sections = [];
  const flatItems = [];
  const seenFlat = new Set();
  const continuationTokens = [];

  function extractSections(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) extractSections(el);
      return;
    }

    if (node.itemSectionRenderer) {
      const sec = node.itemSectionRenderer;
      const title = getText(sec.header?.itemSectionHeaderRenderer?.title) || '';
      const parsed = parseBrowseItems(sec.contents || []);
      if (parsed.items.length > 0) {
        sections.push({ title, items: parsed.items });
        for (const it of parsed.items) {
          if (!seenFlat.has(it.id)) {
            seenFlat.add(it.id);
            flatItems.push({ ...it, historySection: title });
          }
        }
      }
      for (const tk of parsed.continuationTokens || []) {
        if (!continuationTokens.includes(tk)) continuationTokens.push(tk);
      }
      return;
    }

    if (node.continuationItemRenderer) {
      const tk =
        node.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token || '';
      if (tk && !continuationTokens.includes(tk)) continuationTokens.push(tk);
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') extractSections(val);
    }
  }

  extractSections(data);

  // Fallback si la structure ne contient pas d'itemSectionRenderer
  if (flatItems.length === 0) {
    const fallback = parseBrowseItems(data);
    return {
      items: fallback.items,
      sections: fallback.items.length > 0 ? [{ title: '', items: fallback.items }] : [],
      continuationTokens: fallback.continuationTokens,
    };
  }

  return { items: flatItems, sections, continuationTokens };
}

/**
 * Récupère l'historique de visionnage YouTube du compte connecté (/feed/history + pagination InnerTube).
 */
async function fetchWatchHistory(electronSession, options = {}) {
  const cookieContext = await buildSessionCookieContext(electronSession);
  if (!cookieContext.hasAuth) {
    return { loggedIn: false, items: [], sections: [], continuationTokens: [] };
  }

  let data = null;
  if (options.continuationToken) {
    if (!cachedYtCfg) {
      try {
        await bootstrapHomeContext(electronSession);
      } catch {
        // Contexte minimal
      }
    }
    data = await callInnerTube(
      electronSession,
      'browse',
      { continuation: options.continuationToken },
      cachedYtCfg || {},
      cookieContext
    );
  } else {
    try {
      const page = await fetchYouTubePageData(electronSession, '/feed/history');
      if (!page.loggedIn) {
        return { loggedIn: false, sessionExpired: true, items: [], sections: [], continuationTokens: [] };
      }
      data = page.initialData;
    } catch {
      data = null;
    }
    if (!data) {
      if (!cachedYtCfg) {
        try {
          await bootstrapHomeContext(electronSession);
        } catch {
          // Contexte minimal
        }
      }
      data = await callInnerTube(
        electronSession,
        'browse',
        { browseId: 'FEhistory' },
        cachedYtCfg || {},
        cookieContext
      );
    }
  }

  const parsed = parseHistoryResponse(data);
  return {
    loggedIn: true,
    items: parsed.items,
    sections: parsed.sections,
    continuationTokens: parsed.continuationTokens,
  };
}

module.exports = {
  CHROME_USER_AGENT,
  fetchPlaybackTracking,
  sendStatsPing,
  parseSubscribedChannels,
  parseChannelHeader,
  fetchSubscriptionsFeed,
  fetchSubscribedChannels,
  fetchChannelPage,
  setChannelSubscription,
  fetchWatchHistory,
  resetSessionContext,
  extractJsonObjectAfter,
  extractYtCfg,
  parseCookiesText,
  generateSapisidHash,
  buildSessionCookieContext,
  parseTracklistFromText,
  parseBrowseItems,
  fetchHomeRecommendations,
  fetchAccountInfo,
  fetchVideoDetails,
  fetchPlaylistItems,
  searchYouTubeMusic,
  parseCommentsResponse,
  fetchVideoComments,
  keepSessionAlive,
};
