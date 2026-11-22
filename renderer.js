// ========================================================
// ÉTAT GLOBAL COMPOSITESOUND
// ========================================================
const FAVORITES_PLAYLIST_ID = 'pl_favorites';

let recommendations = [];
let feedStats = { totalFetched: 0, kept: 0, excluded: 0 };
let feedUpdatedAt = null;
let feedFromCache = false;
let feedHasMore = false;
let isLoadingFeed = false;

let playlists = [];
let activePlaylistId = FAVORITES_PLAYLIST_ID;
let favoriteIdSet = new Set();

let offlineItems = [];
let offlineById = new Map();
let activeDownloads = new Map();
let ytdlpStatus = { installed: false, version: null };
let ffmpegStatus = { installed: false, version: null };
let offlineStats = { count: 0, totalBytes: 0 };

let playQueue = [];
let currentItem = null;
let ytIframeInitTimer = null;
let activeViewId = 'screen-recs';
let isYouTubeLoggedIn = false;
let accountInfo = null;
let isVideoVisible = false;
let activeKindFilter = 'all';
let searchQuery = '';
let watchtimeState = { verified: null, docid: '' };

// Recherche globale YouTube (hors page d'accueil)
const ytSearchState = {
  active: false,
  query: '',
  items: [],
  stats: { totalFetched: 0, kept: 0, excluded: 0 },
};

// Égaliseur paramétrique 5 bandes
const DEFAULT_EQ_BANDS = [
  { label: 'Sub / Basse', type: 'lowshelf', freq: 60, gain: 0, q: 0.7 },
  { label: 'Bas-médium', type: 'peaking', freq: 230, gain: 0, q: 1.0 },
  { label: 'Médium', type: 'peaking', freq: 910, gain: 0, q: 1.0 },
  { label: 'Haut-médium', type: 'peaking', freq: 3600, gain: 0, q: 1.0 },
  { label: 'Aigus', type: 'highshelf', freq: 10000, gain: 0, q: 0.7 },
];

const EQ_PRESETS = {
  flat: { preampDb: 0, gains: [0, 0, 0, 0, 0] },
  bass: { preampDb: -1.5, gains: [6, 3.5, 0, 0, 1] },
  jazz: { preampDb: -1, gains: [3, 1.5, -1.5, 2, 3.5] },
  clarity: { preampDb: -1, gains: [-1, 0, 1.5, 4, 5.5] },
  vocal: { preampDb: -1, gains: [-2, 0.5, 4, 3.5, 1] },
  night: { preampDb: -2, gains: [2.5, 1, -1, -2.5, -4] },
};

function loadSavedEqConfig() {
  try {
    const raw = localStorage.getItem('cs_eq_config');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.bands) && parsed.bands.length === 5) {
        return parsed;
      }
    }
  } catch {
    // Ignorer
  }
  return {
    enabled: false,
    preampDb: 0,
    bands: DEFAULT_EQ_BANDS.map((b) => ({ ...b })),
  };
}

let eqConfig = loadSavedEqConfig();
let offlineAudioCtx = null;
let offlineEqPreamp = null;
let offlineEqFilters = [];
let offlineAudioSourceAttached = false;

function saveEqConfig() {
  try {
    localStorage.setItem('cs_eq_config', JSON.stringify(eqConfig));
  } catch {
    // Ignorer
  }
}

function ensureOfflineEqGraph() {
  if (offlineAudioSourceAttached && offlineAudioCtx) {
    if (offlineAudioCtx.state === 'suspended') offlineAudioCtx.resume().catch(() => {});
    return true;
  }
  if (!dom.offlineAudio) return false;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    offlineAudioCtx = new AudioCtx();
    const src = offlineAudioCtx.createMediaElementSource(dom.offlineAudio);
    offlineEqPreamp = offlineAudioCtx.createGain();
    offlineEqFilters = Array.from({ length: 5 }, () => offlineAudioCtx.createBiquadFilter());

    let node = src;
    node.connect(offlineEqPreamp);
    node = offlineEqPreamp;
    for (const f of offlineEqFilters) {
      node.connect(f);
      node = f;
    }
    node.connect(offlineAudioCtx.destination);
    offlineAudioSourceAttached = true;
    return true;
  } catch {
    return false;
  }
}

function applyEqToPlayers() {
  dom.btnPbEq.classList.toggle('active', Boolean(eqConfig.enabled));

  // 1. Audio local hors ligne
  if ((eqConfig.enabled || offlineAudioSourceAttached) && ensureOfflineEqGraph()) {
    const preampDb = eqConfig.enabled ? Number(eqConfig.preampDb) || 0 : 0;
    offlineEqPreamp.gain.value = Math.pow(10, preampDb / 20);
    offlineEqFilters.forEach((filter, idx) => {
      const b = eqConfig.bands[idx];
      if (!b) return;
      filter.type = b.type || 'peaking';
      filter.frequency.value = Math.max(20, Math.min(20000, Number(b.freq) || 1000));
      filter.Q.value = Math.max(0.2, Math.min(12, Number(b.q) || 1));
      filter.gain.value = eqConfig.enabled ? Math.max(-15, Math.min(15, Number(b.gain) || 0)) : 0;
    });
  }

  // 2. Iframe YouTube (via adblock-youtube.js)
  if (playerState.mode === 'youtube' && currentItem) {
    sendYTCommand('eq', eqConfig);
  }
}

// État Humeurs & Styles (uniquement page d'accueil YouTube)
const moodFilters = {
  ambiance: null,
  energy: null,
  voice: null,
  genres: new Set(),
  keywords: '',
};

const savedVolStr = localStorage.getItem('cs_volume');
const savedVolRaw = savedVolStr !== null && savedVolStr !== '' ? Number(savedVolStr) : NaN;
const initialVolume = Number.isFinite(savedVolRaw) ? Math.max(0, Math.min(100, savedVolRaw)) : 80;

const playerState = {
  mode: 'youtube', // 'youtube' | 'offline'
  playing: false,
  loading: false,
  loadingReason: '',
  buffering: false,
  currentTime: 0,
  duration: 0,
  muted: initialVolume === 0,
  volume: initialVolume,
  isSeeking: false,
  activeTrackIndex: -1,
  appliedInitialVolume: false,
  endedHandled: false,
};

// ========================================================
// RÉFÉRENCES DOM
// ========================================================
const dom = {
  navItems: document.querySelectorAll('.nav-item'),
  navNowPlaying: document.getElementById('nav-now-playing'),
  brandLogo: document.getElementById('nav-brand'),
  recsBadge: document.getElementById('recs-badge'),
  subsBadge: document.getElementById('subs-badge'),
  historyBadge: document.getElementById('history-badge'),
  moodsBadge: document.getElementById('moods-badge'),
  favBadge: document.getElementById('fav-badge'),
  offlineBadge: document.getElementById('offline-badge'),
  btnSidebarNewPlaylist: document.getElementById('btn-sidebar-new-playlist'),
  sidebarPlaylistsList: document.getElementById('sidebar-playlists-list'),
  authBtn: document.getElementById('btn-youtube-auth'),
  authLabel: document.getElementById('auth-label'),
  btnImportCookies: document.getElementById('btn-import-cookies'),
  watchtimePill: document.getElementById('watchtime-pill'),
  watchtimeLabel: document.getElementById('watchtime-label'),

  globalSearch: document.getElementById('global-search'),
  btnClearGlobalSearch: document.getElementById('btn-clear-global-search'),
  btnSearchYouTube: document.getElementById('btn-search-youtube'),
  btnRefreshFeed: document.getElementById('btn-refresh-feed'),
  btnRandomMix: document.getElementById('btn-random-mix'),
  appMain: document.getElementById('app-main'),

  views: {
    recs: document.getElementById('screen-recs'),
    subscriptions: document.getElementById('screen-subscriptions'),
    history: document.getElementById('screen-history'),
    channel: document.getElementById('screen-channel'),
    moods: document.getElementById('screen-moods'),
    playlists: document.getElementById('screen-playlists'),
    nowPlaying: document.getElementById('screen-now-playing'),
    offline: document.getElementById('screen-offline'),
  },

  // Pour vous
  authGateCard: document.getElementById('auth-gate-card'),
  authExpiredNotice: document.getElementById('auth-expired-notice'),
  syncTokenDisplay: document.getElementById('sync-token-display'),
  btnCopySyncToken: document.getElementById('btn-copy-sync-token'),
  btnOpenFirefoxExtFolder: document.getElementById('btn-open-firefox-ext-folder'),
  btnOpenExtFolder: document.getElementById('btn-open-ext-folder'),
  extDetectBanner: document.getElementById('ext-detect-banner'),
  extDetectDot: document.getElementById('ext-detect-dot'),
  extDetectTitle: document.getElementById('ext-detect-title'),
  extDetectSub: document.getElementById('ext-detect-sub'),
  btnToggleSyncTuto: document.getElementById('btn-toggle-sync-tuto'),
  syncTutoPanel: document.getElementById('sync-tuto-panel'),
  tutoBrowserBtns: document.querySelectorAll('[data-tuto-browser]'),
  tutoStepsFirefox: document.getElementById('tuto-steps-firefox'),
  tutoStepsChrome: document.getElementById('tuto-steps-chrome'),
  btnGateOffline: document.getElementById('btn-gate-offline'),
  btnGateLogin: document.getElementById('btn-gate-login'),
  btnGateImport: document.getElementById('btn-gate-import'),
  feedContent: document.getElementById('feed-content'),
  ytSearchBanner: document.getElementById('yt-search-banner'),
  ytSearchBannerText: document.getElementById('yt-search-banner-text'),
  btnExitYtSearch: document.getElementById('btn-exit-yt-search'),
  feedStatsText: document.getElementById('feed-stats-text'),
  feedSort: document.getElementById('feed-sort'),
  feedKindFilters: document.getElementById('feed-kind-filters'),
  btnUnhideAll: document.getElementById('btn-unhide-all'),
  feedLoading: document.getElementById('feed-loading'),
  feedErrorBox: document.getElementById('feed-error-box'),
  feedErrorMsg: document.getElementById('feed-error-msg'),
  btnRetryFeed: document.getElementById('btn-retry-feed'),
  feedGrid: document.getElementById('feed-grid'),
  feedLoadMoreWrap: document.getElementById('feed-load-more-wrap'),
  btnLoadMore: document.getElementById('btn-load-more'),

  // Humeurs
  moodKeywords: document.getElementById('mood-keywords'),
  btnClearMoodKeywords: document.getElementById('btn-clear-mood-keywords'),
  moodGroupGenres: document.getElementById('mood-group-genres'),
  moodGroupAmbiance: document.getElementById('mood-group-ambiance'),
  moodGroupEnergy: document.getElementById('mood-group-energy'),
  moodGroupVoice: document.getElementById('mood-group-voice'),
  moodChipsAmbiance: document.getElementById('mood-chips-ambiance'),
  moodChipsEnergy: document.getElementById('mood-chips-energy'),
  moodChipsVoice: document.getElementById('mood-chips-voice'),
  moodChipsGenres: document.getElementById('mood-chips-genres'),
  moodMatchInfo: document.getElementById('mood-match-info'),
  moodSort: document.getElementById('mood-sort'),
  btnMoodAnalyze: document.getElementById('btn-mood-analyze'),
  btnMoodReset: document.getElementById('btn-mood-reset'),
  moodGrid: document.getElementById('mood-grid'),

  // Mes Playlists
  playlistsTabsBar: document.getElementById('playlists-tabs-bar'),
  btnCreatePlaylist: document.getElementById('btn-create-playlist'),
  btnImportPlaylists: document.getElementById('btn-import-playlists'),
  btnExportPlaylists: document.getElementById('btn-export-playlists'),
  plActiveTitle: document.getElementById('pl-active-title'),
  plActiveDesc: document.getElementById('pl-active-desc'),
  btnPlPlayAll: document.getElementById('btn-pl-play-all'),
  btnPlShuffle: document.getElementById('btn-pl-shuffle'),
  btnPlAddUrl: document.getElementById('btn-pl-add-url'),
  btnPlRename: document.getElementById('btn-pl-rename'),
  btnPlDelete: document.getElementById('btn-pl-delete'),
  playlistsItemsGrid: document.getElementById('playlists-items-grid'),

  // En cours
  npAmbientBg: document.getElementById('np-ambient-bg'),
  npEmptyState: document.getElementById('np-empty-state'),
  btnNpEmptyRandom: document.getElementById('btn-np-empty-random'),
  btnNpEmptyBrowse: document.getElementById('btn-np-empty-browse'),
  npActiveContent: document.getElementById('np-active-content'),
  npArtworkStage: document.getElementById('np-artwork-stage'),
  npCoverImg: document.getElementById('np-cover-img'),
  npLoadingOverlay: document.getElementById('np-loading-overlay'),
  npLoadingLabel: document.getElementById('np-loading-label'),
  npArtworkStateLabel: document.getElementById('np-artwork-state-label'),
  npBadgeKind: document.getElementById('np-badge-kind'),
  npBadgeDuration: document.getElementById('np-badge-duration'),
  npBadgeViews: document.getElementById('np-badge-views'),
  npChannelRow: document.getElementById('np-channel-row'),
  npChannelCard: document.getElementById('np-channel-card'),
  npChannelAvatar: document.getElementById('np-channel-avatar'),
  npChannelFallback: document.getElementById('np-channel-fallback'),
  npChannelName: document.getElementById('np-channel-name'),
  npChannelSubs: document.getElementById('np-channel-subs'),
  npBadgeWatchtime: document.getElementById('np-badge-watchtime'),
  npTitle: document.getElementById('np-title'),
  npMoodTags: document.getElementById('np-mood-tags'),
  npEditAmbiance: document.getElementById('np-edit-ambiance'),
  npEditEnergie: document.getElementById('np-edit-energie'),
  npEditVoix: document.getElementById('np-edit-voix'),
  npEmbedError: document.getElementById('np-embed-error'),
  npEmbedErrorReason: document.getElementById('np-embed-error-reason'),
  btnNpWatchFallback: document.getElementById('btn-np-watch-fallback'),
  btnNpPlay: document.getElementById('btn-np-play'),
  btnNpFav: document.getElementById('btn-np-fav'),
  btnNpSubscribe: document.getElementById('btn-np-subscribe'),
  npSubscribeLabel: document.getElementById('np-subscribe-label'),
  btnNpAutoplayMood: document.getElementById('btn-np-autoplay-mood'),
  npAutoplayMoodLabel: document.getElementById('np-autoplay-mood-label'),
  btnNpPlaylist: document.getElementById('btn-np-playlist'),
  btnNpDownload: document.getElementById('btn-np-download'),
  npDownloadLabel: document.getElementById('np-download-label'),
  btnNpToggleVideo: document.getElementById('btn-np-toggle-video'),
  npToggleVideoLabel: document.getElementById('np-toggle-video-label'),
  btnNpOpenExternal: document.getElementById('btn-np-open-external'),
  playerTrackCount: document.getElementById('player-track-count'),
  playerTracklistList: document.getElementById('player-tracklist-list'),
  playerYtDescription: document.getElementById('player-yt-description'),
  playerCommentsCount: document.getElementById('player-comments-count'),
  playerCommentsList: document.getElementById('player-comments-list'),
  detailsTabBtns: document.querySelectorAll('.details-tab-btn'),
  detailsTabContents: document.querySelectorAll('.details-tab-content'),

  // Hors ligne
  offlineYtdlpTitle: document.getElementById('offline-ytdlp-title'),
  offlineYtdlpDesc: document.getElementById('offline-ytdlp-desc'),
  btnInstallYtDlp: document.getElementById('btn-install-ytdlp'),
  btnOfflineAddUrl: document.getElementById('btn-offline-add-url'),
  btnOfflinePlayAll: document.getElementById('btn-offline-play-all'),
  btnOfflineOpenFolder: document.getElementById('btn-offline-open-folder'),
  offlineActiveSection: document.getElementById('offline-active-section'),
  offlineActiveList: document.getElementById('offline-active-list'),
  offlineSearch: document.getElementById('offline-search'),
  offlineSort: document.getElementById('offline-sort'),
  offlineGrid: document.getElementById('offline-grid'),

  // Abonnements
  subsSubtitle: document.getElementById('subs-subtitle'),
  subsSearch: document.getElementById('subs-search'),
  subsFilterBtns: document.querySelectorAll('[data-subs-filter]'),
  btnRefreshSubs: document.getElementById('btn-refresh-subs'),
  subsChannelsSection: document.getElementById('subs-channels-section'),
  subsChannelsCount: document.getElementById('subs-channels-count'),
  subsChannelsStrip: document.getElementById('subs-channels-strip'),
  subsEmpty: document.getElementById('subs-empty'),
  subsEmptyTitle: document.getElementById('subs-empty-title'),
  subsEmptyDesc: document.getElementById('subs-empty-desc'),
  subsGrid: document.getElementById('subs-grid'),
  subsLoadMoreWrap: document.getElementById('subs-load-more-wrap'),
  btnSubsLoadMore: document.getElementById('btn-subs-load-more'),

  // Page Chaîne
  btnChannelBack: document.getElementById('btn-channel-back'),
  channelFilterBtns: document.querySelectorAll('[data-channel-filter]'),
  btnChannelOpenYt: document.getElementById('btn-channel-open-yt'),
  channelBanner: document.getElementById('channel-banner'),
  channelAvatar: document.getElementById('channel-avatar'),
  channelTitle: document.getElementById('channel-title'),
  channelMeta: document.getElementById('channel-meta'),
  channelDesc: document.getElementById('channel-desc'),
  btnChannelSubscribe: document.getElementById('btn-channel-subscribe'),
  channelSubscribeLabel: document.getElementById('channel-subscribe-label'),
  channelLoading: document.getElementById('channel-loading'),
  channelVideosGrid: document.getElementById('channel-videos-grid'),
  channelLoadMoreWrap: document.getElementById('channel-load-more-wrap'),
  btnChannelLoadMore: document.getElementById('btn-channel-load-more'),

  // Historique
  historySubtitle: document.getElementById('history-subtitle'),
  historySearch: document.getElementById('history-search'),
  historyFilterBtns: document.querySelectorAll('[data-history-filter]'),
  btnRefreshHistory: document.getElementById('btn-refresh-history'),
  btnHistoryOpenYt: document.getElementById('btn-history-open-yt'),
  historyEmpty: document.getElementById('history-empty'),
  historyEmptyTitle: document.getElementById('history-empty-title'),
  historyEmptyDesc: document.getElementById('history-empty-desc'),
  historySections: document.getElementById('history-sections'),
  historyLoadMoreWrap: document.getElementById('history-load-more-wrap'),
  btnHistoryLoadMore: document.getElementById('btn-history-load-more'),

  // Audio local + Dock YouTube
  offlineAudio: document.getElementById('offline-audio'),
  persistentYtDock: document.getElementById('persistent-yt-dock'),
  ytDockTitle: document.getElementById('yt-dock-title'),
  btnYtDockClose: document.getElementById('btn-yt-dock-close'),
  playerLoading: document.getElementById('player-loading'),
  playerIframe: document.getElementById('youtube-iframe'),

  // Barre de lecture
  playerBar: document.getElementById('player-bar'),
  pbThumbWrap: document.getElementById('pb-thumb-wrap'),
  pbThumb: document.getElementById('pb-thumb'),
  pbInfoClick: document.getElementById('pb-info-click'),
  pbTitle: document.getElementById('pb-title'),
  pbTrack: document.getElementById('pb-track'),
  btnPbFav: document.getElementById('btn-pb-fav'),
  btnPbPrev: document.getElementById('btn-pb-prev'),
  btnPbPlay: document.getElementById('btn-pb-play'),
  btnPbNext: document.getElementById('btn-pb-next'),
  pbTimeCurrent: document.getElementById('pb-time-current'),
  pbSeek: document.getElementById('pb-seek'),
  pbTimeTotal: document.getElementById('pb-time-total'),
  btnPbMute: document.getElementById('btn-pb-mute'),
  pbVolume: document.getElementById('pb-volume'),
  btnPbEq: document.getElementById('btn-pb-eq'),
  btnPbVideo: document.getElementById('btn-pb-video'),
  btnPbOpenYt: document.getElementById('btn-pb-open-yt'),
  btnPbExpand: document.getElementById('btn-pb-expand'),

  // Modale universelle + Modale Égaliseur
  modalBackdrop: document.getElementById('cs-modal-backdrop'),
  modalTitle: document.getElementById('cs-modal-title'),
  modalBody: document.getElementById('cs-modal-body'),
  btnModalClose: document.getElementById('btn-cs-modal-close'),

  eqModalBackdrop: document.getElementById('eq-modal-backdrop'),
  btnEqClose: document.getElementById('btn-eq-close'),
  eqEnabled: document.getElementById('eq-enabled'),
  eqPresets: document.getElementById('eq-presets'),
  btnEqReset: document.getElementById('btn-eq-reset'),
  eqPreamp: document.getElementById('eq-preamp'),
  eqPreampVal: document.getElementById('eq-preamp-val'),
  eqBandsGrid: document.getElementById('eq-bands-grid'),
};

// ========================================================
// UTILITAIRES & CONSTANTES
// ========================================================
const SVG_HEART =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
const SVG_PLUS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
const SVG_DOWNLOAD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const SVG_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const SVG_HIDE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const SVG_PLAY =
  '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>';
const SVG_PAUSE =
  '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

const KIND_LABELS = {
  'playlist-video': 'Playlist / Mix',
  album: 'Album',
  ost: 'OST',
  'yt-playlist': 'Playlist YT',
  track: 'Morceau',
};

const MOOD_TAG_SYNONYMS = {
  calme: ['calme', 'calm', 'chill', 'doux', 'douce', 'relax', 'lofi', 'bossa', 'ambient'],
  energique: ['energique', 'energetic', 'intense', 'rapide', 'dnb', 'breakcore', 'techno', 'house', 'upbeat', 'workout'],
  melancolique: ['melancolique', 'melancholic', 'sad', 'triste', 'nostalgie', 'nostalgic', 'pluie', 'rain'],
  planant: ['planant', 'dreamy', 'ambient', 'ethereal', 'space', 'nuit', 'night', 'synthwave', 'vaporwave', 'shoegaze'],
  sombre: ['sombre', 'dark', 'noir', 'gothic', 'mysterious', 'villain', 'post-punk', 'darksynth'],
  joyeux: ['joyeux', 'happy', 'sunny', 'summer', 'groovy', 'city pop', 'funk', 'bossa', 'shibuya-kei'],
  ost: ['ost', 'soundtrack', 'anime', 'bgm', 'film', 'game', 'jeu'],
  dnb: ['dnb', 'drum and bass', 'jungle', 'breakcore'],
  bossa: ['bossa', 'bossa nova', 'samba'],
  pluie: ['pluie', 'rain', 'rainy'],
  nuit: ['nuit', 'night', 'midnight', 'minuit', 'nocturne'],
  etude: ['etude', 'study', 'focus', 'work', 'travailler'],
};

function escapeHtml(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function sanitizeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getOfflineThumbUrl(offItem) {
  if (!offItem || !offItem.thumbFile) return '';
  return `/offline/${encodeURIComponent(sanitizeId(offItem.id))}/${encodeURIComponent(offItem.thumbFile)}`;
}

function getOfflineAudioUrl(offItem) {
  if (!offItem || !offItem.audioFile) return '';
  return `/offline/${encodeURIComponent(sanitizeId(offItem.id))}/${encodeURIComponent(offItem.audioFile)}`;
}

function getThumbUrl(item) {
  if (!item) return '';
  const off = offlineById.get(item.id);
  if (off && off.thumbFile && (!navigator.onLine || playerState.mode === 'offline' || item.thumbFile)) {
    return getOfflineThumbUrl(off);
  }
  if (item.thumbnail) return item.thumbnail;
  const vid = item.seedVideoId || (item.type !== 'playlist' ? item.id : '');
  return vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : '';
}

function formatViews(num) {
  if (!num || num === 0) return '';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '0 Mo';
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} Go`;
  return `${(b / (1024 * 1024)).toFixed(1)} Mo`;
}

function formatDurationBadge(item) {
  if (!item) return '';
  if (item.duree_secondes && item.duree_secondes > 0) {
    return formatTime(item.duree_secondes);
  }
  return item.durationText || '';
}

function formatTime(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const sec = Math.floor(totalSeconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function setSliderProgress(el, percent) {
  if (!el) return;
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  el.style.setProperty('--progress', `${p}%`);
}

function getYouTubeExternalUrl(item) {
  if (!item) return 'https://www.youtube.com/';
  if (item.type === 'playlist' || /^(PL|RD|OLAK5uy_)/.test(item.id || '')) {
    if (item.seedVideoId) {
      return `https://www.youtube.com/watch?v=${item.seedVideoId}&list=${item.id}`;
    }
    return `https://www.youtube.com/playlist?list=${item.id}`;
  }
  return `https://www.youtube.com/watch?v=${item.id}`;
}

function isSameItem(a, b) {
  return Boolean(a && b && a.id === b.id);
}

function isPlaylistItem(item) {
  return Boolean(item && (item.type === 'playlist' || /^(PL|RD|OLAK5uy_)/.test(item.id || '')));
}

// ========================================================
// NAVIGATION & DOCK VIDÉO PERSISTANT
// ========================================================
let previousViewId = 'screen-recs';
let autoPlaySameMood = localStorage.getItem('cs_auto_mood') !== '0';
const recentlyPlayedIds = [];
const subscribedChannelIds = new Set();

const subscriptionsState = {
  items: [],
  channels: [],
  filterMusic: true,
  searchQuery: '',
  hasMore: false,
  loading: false,
  loadedOnce: false,
};

const historyState = {
  items: [],
  filterMusic: false,
  searchQuery: '',
  hasMore: false,
  loading: false,
  loadedOnce: false,
};

const channelViewState = {
  channelId: '',
  channel: null,
  items: [],
  filterMusic: false,
  nextToken: null,
  hasMore: false,
  loading: false,
};

function showView(viewId) {
  if (viewId === 'screen-channel' && activeViewId && activeViewId !== 'screen-channel') {
    previousViewId = activeViewId;
  }
  activeViewId = viewId;
  Object.values(dom.views).forEach((v) => v && v.classList.remove('active'));
  const target = document.getElementById(viewId);
  if (target) target.classList.add('active');

  dom.navItems.forEach((item) => {
    item.classList.toggle('active', item.dataset.target === viewId);
  });

  if (dom.appMain) dom.appMain.scrollTop = 0;
  requestAnimationFrame(updateVideoDockLayout);
}

function updateVideoDockLayout() {
  const dock = dom.persistentYtDock;
  if (!dock) return;

  const resetPositionStyles = () => {
    dock.style.top = '';
    dock.style.left = '';
    dock.style.width = '';
    dock.style.height = '';
  };

  if (!currentItem || !isVideoVisible || playerState.mode === 'offline') {
    dock.classList.remove('mode-stage', 'mode-pip');
    dock.classList.add('mode-hidden');
    resetPositionStyles();
    return;
  }

  if (activeViewId === 'screen-now-playing' && dom.npArtworkStage) {
    const rect = dom.npArtworkStage.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      dock.classList.remove('mode-hidden', 'mode-pip');
      dock.classList.add('mode-stage');
      dock.style.top = `${Math.round(rect.top)}px`;
      dock.style.left = `${Math.round(rect.left)}px`;
      dock.style.width = `${Math.round(rect.width)}px`;
      dock.style.height = `${Math.round(rect.height)}px`;
      return;
    }
  }

  dock.classList.remove('mode-hidden', 'mode-stage');
  dock.classList.add('mode-pip');
  resetPositionStyles();
}

function setVideoVisible(visible) {
  if (playerState.mode === 'offline') {
    isVideoVisible = false;
  } else {
    isVideoVisible = Boolean(visible);
  }
  dom.btnPbVideo.classList.toggle('active', isVideoVisible);
  dom.btnNpToggleVideo.classList.toggle('active', isVideoVisible);
  dom.npToggleVideoLabel.textContent = isVideoVisible ? 'Masquer vidéo' : 'Vidéo';
  updateVideoDockLayout();
}

// ========================================================
// LECTEUR HYBRIDE (YOUTUBE EMBED <-> AUDIO HORS LIGNE)
// ========================================================
function sendYTCommand(action, value) {
  if (!dom.playerIframe || !dom.playerIframe.contentWindow) return;

  dom.playerIframe.contentWindow.postMessage(
    { source: 'cs-yt-cmd', action, value },
    '*'
  );

  if (action === 'seek' && typeof value === 'number' && isFinite(value)) {
    try {
      dom.playerIframe.contentWindow.postMessage(
        JSON.stringify({ event: 'command', func: 'seekTo', args: [value, true] }),
        '*'
      );
    } catch {
      // Ignorer
    }
  }
}

function stopOfflineAudio() {
  if (!dom.offlineAudio) return;
  dom.offlineAudio.pause();
  dom.offlineAudio.removeAttribute('src');
  dom.offlineAudio.load();
}

function stopYouTubeEmbed() {
  if (!dom.playerIframe) return;
  dom.playerIframe.src = 'about:blank';
}

function loadVideoInIframe(item, startSeconds = 0) {
  let embedUrl = '';
  if (isPlaylistItem(item)) {
    if (item.seedVideoId) {
      embedUrl = `https://www.youtube.com/embed/${item.seedVideoId}?list=${item.id}&autoplay=1&enablejsapi=1`;
    } else {
      embedUrl = `https://www.youtube.com/embed/videoseries?list=${item.id}&autoplay=1&enablejsapi=1`;
    }
  } else {
    embedUrl = `https://www.youtube.com/embed/${item.id}?autoplay=1&rel=0&enablejsapi=1`;
    if (startSeconds > 0) {
      embedUrl += `&start=${Math.floor(startSeconds)}`;
    }
  }

  dom.playerLoading.classList.remove('hidden');
  if (ytIframeInitTimer) {
    clearTimeout(ytIframeInitTimer);
    ytIframeInitTimer = null;
  }
  dom.playerIframe.src = embedUrl;
  dom.playerIframe.onload = () => {
    dom.playerLoading.classList.add('hidden');
    if (ytIframeInitTimer) clearTimeout(ytIframeInitTimer);
    ytIframeInitTimer = setTimeout(() => {
      ytIframeInitTimer = null;
      sendYTCommand('volume', playerState.volume);
      if (playerState.muted) sendYTCommand('mute');
      if (eqConfig.enabled) sendYTCommand('eq', eqConfig);
    }, 300);
  };
}

function computeActiveTrackIndex(tracks, currentSec) {
  if (!tracks || tracks.length === 0) return -1;
  let active = 0;
  for (let i = 0; i < tracks.length; i++) {
    if (typeof tracks[i].seconds === 'number' && tracks[i].videoId === undefined) {
      if (currentSec + 0.4 >= tracks[i].seconds) {
        active = i;
      } else {
        break;
      }
    }
  }
  return active;
}

function mergeDetailsIntoEverywhere(id, patch) {
  const applyPatch = (obj) => {
    if (!obj || obj.id !== id) return;
    Object.assign(obj, patch);
  };
  recommendations.forEach(applyPatch);
  (ytSearchState.items || []).forEach(applyPatch);
  (subscriptionsState.items || []).forEach(applyPatch);
  (channelViewState.items || []).forEach(applyPatch);
  (historyState.items || []).forEach(applyPatch);
  (offlineItems || []).forEach(applyPatch);
  playlists.forEach((pl) => (pl.items || []).forEach(applyPatch));
  if (currentItem && currentItem.id === id) applyPatch(currentItem);
}

async function hydrateItemDetails(item) {
  if (!item || playerState.mode === 'offline') return;

  if (isPlaylistItem(item)) {
    if (!item._playlistLoaded) {
      const res = await window.csAPI.getPlaylistItems(item.id);
      if (res && res.ok && Array.isArray(res.tracks) && res.tracks.length > 0) {
        item.sommaire = res.tracks;
        item._playlistLoaded = true;
        if (isSameItem(currentItem, item)) {
          renderTracklist(item.sommaire);
          updateActiveTrackUI();
        }
      }
    }
    return;
  }

  if (!item._detailsLoaded) {
    const res = await window.csAPI.getVideoDetails(item.id);
    if (res && res.ok && res.details) {
      const d = res.details;
      const patch = {
        _detailsLoaded: true,
        description: d.description || item.description || '',
        keywords: d.keywords || item.keywords || [],
        sommaire:
          Array.isArray(d.sommaire) && d.sommaire.length > 0 ? d.sommaire : item.sommaire || [],
        duree_secondes: item.duree_secondes || d.durationSeconds || 0,
        vues: item.vues || d.views || 0,
        channelId: item.channelId || d.channelId || '',
        channelAvatar: item.channelAvatar || d.channelAvatar || '',
        subscriberCountText: item.subscriberCountText || d.subscriberCountText || '',
        isSubscribed:
          typeof d.isSubscribed === 'boolean'
            ? d.isSubscribed
            : typeof item.isSubscribed === 'boolean'
            ? item.isSubscribed
            : null,
      };
      mergeDetailsIntoEverywhere(item.id, patch);

      if (isSameItem(currentItem, item)) {
        updateNowPlayingMetadataOnly();
        updateNowPlayingSubscribeBtn();
        renderTracklist(currentItem.sommaire || []);
        updateActiveTrackUI();
      }
    }
  }

  if (!item._commentsLoaded) {
    loadCommentsForItem(item);
  }
}

async function loadCommentsForItem(item) {
  if (!item || isPlaylistItem(item) || playerState.mode === 'offline') return;
  if (Array.isArray(item._comments)) {
    renderCommentsList(item._comments);
    return;
  }

  dom.playerCommentsCount.textContent = '…';
  dom.playerCommentsList.innerHTML =
    '<div class="comments-empty">Chargement des commentaires YouTube...</div>';

  try {
    const res = await window.csAPI.getVideoComments(item.id);
    const comments = res && res.ok && Array.isArray(res.comments) ? res.comments : [];
    item._comments = comments;
    item._commentsLoaded = true;
    if (isSameItem(currentItem, item)) {
      renderCommentsList(comments);
    }
  } catch {
    if (isSameItem(currentItem, item)) {
      renderCommentsList([]);
    }
  }
}

function renderCommentsList(comments) {
  const list = Array.isArray(comments) ? comments : [];
  dom.playerCommentsCount.textContent = list.length;
  dom.playerCommentsList.innerHTML = '';

  if (list.length === 0) {
    dom.playerCommentsList.innerHTML =
      '<div class="comments-empty">Aucun commentaire disponible pour cette vidéo.</div>';
    return;
  }

  list.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'comment-card';
    const badges = [];
    if (c.isPinned) badges.push('<span class="comment-badge">Épinglé</span>');
    if (c.isOwner) badges.push('<span class="comment-badge">Auteur</span>');

    card.innerHTML = `
      ${
        c.avatar
          ? `<img class="comment-avatar" src="${escapeHtml(c.avatar)}" alt="" loading="lazy">`
          : '<div class="comment-avatar"></div>'
      }
      <div class="comment-body">
        <div class="comment-header">
          <span class="comment-author${c.isOwner ? ' is-owner' : ''}">${escapeHtml(c.author)}</span>
          ${badges.join('')}
          ${c.publishedTime ? `<span class="comment-time">${escapeHtml(c.publishedTime)}</span>` : ''}
        </div>
        <div class="comment-text">${escapeHtml(c.text)}</div>
        ${c.likes && c.likes !== '0' ? `<div class="comment-meta">👍 ${escapeHtml(c.likes)}</div>` : ''}
      </div>
    `;
    dom.playerCommentsList.appendChild(card);
  });
}

function playItem(item, options = {}) {
  if (!item) return;
  const {
    openNowPlaying = true,
    startSeconds = 0,
    forceOffline = false,
    toggleIfSame = false,
    queue = null,
  } = options;

  if (Array.isArray(queue)) {
    playQueue = [...queue];
  }

  const offlineEntry = offlineById.get(item.id);
  // Privilégier la version téléchargée sur disque lorsqu'elle existe
  const useOffline = Boolean(offlineEntry) || Boolean(forceOffline && offlineEntry);
  const targetMode = useOffline ? 'offline' : 'youtube';
  const activeData = useOffline ? { ...item, ...offlineEntry } : item;

  const same = isSameItem(currentItem, activeData) && playerState.mode === targetMode;
  currentItem = activeData;
  if (activeData && activeData.id) {
    const existingIdx = recentlyPlayedIds.indexOf(activeData.id);
    if (existingIdx !== -1) recentlyPlayedIds.splice(existingIdx, 1);
    recentlyPlayedIds.push(activeData.id);
    if (recentlyPlayedIds.length > 20) recentlyPlayedIds.shift();
  }
  playerState.mode = targetMode;
  playerState.endedHandled = false;

  if (!same || startSeconds > 0) {
    playerState.currentTime = startSeconds;
    playerState.duration = activeData.duree_secondes || 0;
    playerState.activeTrackIndex = computeActiveTrackIndex(activeData.sommaire || [], startSeconds);
    playerState.playing = false;
    playerState.loading = true;
    playerState.loadingReason = useOffline
      ? 'Chargement de la piste locale...'
      : 'Chargement du flux audio...';
    playerState.buffering = true;
    playerState.appliedInitialVolume = false;
    dom.npEmbedError.classList.add('hidden');

    if (useOffline) {
      stopYouTubeEmbed();
      setVideoVisible(false);
      const targetStart = Math.max(0, Number(startSeconds) || 0);
      dom.offlineAudio.src = getOfflineAudioUrl(offlineEntry);
      if (targetStart > 0) {
        if (dom.offlineAudio.readyState >= 1) {
          dom.offlineAudio.currentTime = targetStart;
        } else {
          dom.offlineAudio.addEventListener(
            'loadedmetadata',
            () => {
              dom.offlineAudio.currentTime = targetStart;
            },
            { once: true }
          );
        }
      } else {
        dom.offlineAudio.currentTime = 0;
      }
      dom.offlineAudio.volume = playerState.muted ? 0 : playerState.volume / 100;
      dom.offlineAudio.muted = playerState.muted;
      dom.offlineAudio.play().catch(() => {
        playerState.loading = false;
        updatePlayPauseUI();
      });
      if (eqConfig.enabled || offlineAudioCtx) {
        applyEqToPlayers();
      }
    } else {
      stopOfflineAudio();
      loadVideoInIframe(activeData, startSeconds);
      hydrateItemDetails(activeData);
    }
  } else if (toggleIfSame || activeViewId === 'screen-now-playing') {
    toggleCurrentPlayback();
  }

  dom.playerBar.classList.remove('idle');
  updateNowPlayingView();
  updatePlayerBarMetadata();
  updateActiveTrackUI();
  updatePlayPauseUI();
  updateFavButtonsUI();
  updatePlayingHighlights();

  if (openNowPlaying) {
    showView('screen-now-playing');
  } else {
    updateVideoDockLayout();
  }
}

function toggleCurrentPlayback() {
  if (!currentItem) return;
  if (playerState.mode === 'offline') {
    if (dom.offlineAudio.paused) {
      dom.offlineAudio.play().catch(() => {});
    } else {
      dom.offlineAudio.pause();
    }
    return;
  }
  sendYTCommand('toggle');
}

function getPlayablePool() {
  if (playQueue.length > 0) return playQueue;
  const filteredFeed = getFilteredFeedItems();
  if (filteredFeed.length > 0) return filteredFeed;
  if (recommendations.length > 0) return recommendations;
  const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
  if (favPl && favPl.items.length > 0) return favPl.items;
  return offlineItems;
}

function playRandomItem(excludeItem = null) {
  const all = navigator.onLine ? getPlayablePool() : offlineItems;
  const pool = all.filter((it) => !isSameItem(it, excludeItem));
  const candidates = pool.length > 0 ? pool : all;
  if (candidates.length === 0) return null;
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  playItem(chosen, {
    openNowPlaying: true,
    forceOffline: !navigator.onLine && offlineById.has(chosen.id),
  });
  return chosen;
}

async function playNextInQueue(fromNaturalEnd = false) {
  // À la fin naturelle d'une musique (hors playlist interne explicite avec suite),
  // actualiser en fond les recommandations YouTube et enchaîner sur une autre musique du même mood.
  const hasExplicitQueueNext = (() => {
    if (!currentItem || playQueue.length === 0) return false;
    const idx = playQueue.findIndex((it) => isSameItem(it, currentItem));
    return idx >= 0 && idx + 1 < playQueue.length;
  })();

  if (
    fromNaturalEnd &&
    autoPlaySameMood &&
    currentItem &&
    !hasExplicitQueueNext &&
    navigator.onLine &&
    isYouTubeLoggedIn &&
    window.csAPI.getNextSameMoodTrack
  ) {
    try {
      const res = await window.csAPI.getNextSameMoodTrack({
        currentItem,
        recentIds: recentlyPlayedIds,
      });
      if (res && Array.isArray(res.recommendations) && res.recommendations.length > 0) {
        recommendations = res.recommendations;
        feedHasMore = Boolean(res.hasMore);
        dom.recsBadge.textContent = recommendations.length;
        if (dom.moodsBadge) dom.moodsBadge.textContent = recommendations.length;
        if (!ytSearchState.active) renderFeedGrid();
      }
      if (res && res.ok && res.nextItem) {
        playItem(res.nextItem, {
          openNowPlaying: activeViewId === 'screen-now-playing',
          queue: [],
        });
        return;
      }
    } catch (err) {
      console.warn('[AutoPlay] Échec sélection même mood:', err);
    }
  }

  const pool = getPlayablePool();
  if (pool.length === 0) return;
  if (!currentItem) {
    playItem(pool[0], { openNowPlaying: false, forceOffline: playerState.mode === 'offline' });
    return;
  }
  const idx = pool.findIndex((it) => isSameItem(it, currentItem));
  const nextIdx = idx >= 0 && idx + 1 < pool.length ? idx + 1 : 0;
  playItem(pool[nextIdx], {
    openNowPlaying: activeViewId === 'screen-now-playing',
    forceOffline: playerState.mode === 'offline' && offlineById.has(pool[nextIdx].id),
  });
}

function jumpToTrack(track, idx) {
  if (!currentItem || !track) return;

  if (track.videoId && isPlaylistItem(currentItem) && playerState.mode === 'youtube') {
    playerState.activeTrackIndex = idx;
    playerState.loading = true;
    sendYTCommand('playAt', idx);
    sendYTCommand('play');
    updateActiveTrackUI();
    updatePlayPauseUI();
    return;
  }

  const target = Math.max(0, Number(track.seconds) || 0);
  playerState.currentTime = target;
  playerState.activeTrackIndex = computeActiveTrackIndex(currentItem.sommaire || [], target);

  if (playerState.mode === 'offline') {
    dom.offlineAudio.currentTime = target;
    if (dom.offlineAudio.paused) dom.offlineAudio.play().catch(() => {});
  } else {
    sendYTCommand('seek', target);
    sendYTCommand('play');
  }

  updateActiveTrackUI();
  updatePlayerBarProgress();
}

function prevTrack() {
  if (!currentItem) return;
  const tracks = currentItem.sommaire || [];
  if (tracks.length > 0) {
    if (isPlaylistItem(currentItem) && playerState.mode === 'youtube') {
      sendYTCommand('prevVideo');
      return;
    }
    const idx = computeActiveTrackIndex(tracks, playerState.currentTime);
    const currentTrackStart = tracks[idx] ? tracks[idx].seconds || 0 : 0;
    if (playerState.currentTime - currentTrackStart > 4) {
      jumpToTrack(tracks[idx], idx);
    } else if (idx > 0) {
      jumpToTrack(tracks[idx - 1], idx - 1);
    } else {
      jumpToTrack(tracks[0], 0);
    }
    return;
  }

  if (playerState.currentTime > 10) {
    const target = Math.max(0, playerState.currentTime - 15);
    playerState.currentTime = target;
    if (playerState.mode === 'offline') {
      dom.offlineAudio.currentTime = target;
    } else {
      sendYTCommand('seek', target);
    }
  } else {
    const pool = getPlayablePool();
    if (pool.length > 0) {
      const idx = pool.findIndex((it) => isSameItem(it, currentItem));
      const prevIdx = idx > 0 ? idx - 1 : pool.length - 1;
      playItem(pool[prevIdx], {
        openNowPlaying: activeViewId === 'screen-now-playing',
        forceOffline: playerState.mode === 'offline' && offlineById.has(pool[prevIdx].id),
      });
    } else {
      playRandomItem(currentItem);
    }
  }
}

function nextTrack() {
  if (!currentItem) return;
  const tracks = currentItem.sommaire || [];
  if (tracks.length > 0) {
    if (isPlaylistItem(currentItem) && playerState.mode === 'youtube') {
      sendYTCommand('nextVideo');
      return;
    }
    const idx = computeActiveTrackIndex(tracks, playerState.currentTime);
    if (idx + 1 < tracks.length) {
      jumpToTrack(tracks[idx + 1], idx + 1);
      return;
    }
  }
  playNextInQueue();
}

// ========================================================
// MISES À JOUR UI LECTEUR & EN COURS
// ========================================================
function updatePlayerBarMetadata() {
  if (!currentItem) return;
  const thumb = getThumbUrl(currentItem);
  if (thumb) {
    dom.pbThumb.src = thumb;
    dom.pbThumbWrap.classList.add('has-img');
  } else {
    dom.pbThumbWrap.classList.remove('has-img');
  }
  dom.pbTitle.textContent = currentItem.titre || 'Sans titre';
  dom.ytDockTitle.textContent = currentItem.titre || 'Vidéo YouTube';
  updateActiveTrackSubtitle();
}

function updateActiveTrackSubtitle() {
  if (!currentItem) return;
  if (playerState.loading) {
    dom.pbTrack.textContent = playerState.loadingReason || 'Chargement du flux audio...';
    return;
  }
  const tracks = currentItem.sommaire || [];
  const activeIdx = playerState.activeTrackIndex;
  if (tracks.length > 0 && activeIdx >= 0 && tracks[activeIdx]) {
    dom.pbTrack.textContent = tracks[activeIdx].title;
  } else if (playerState.mode === 'offline') {
    dom.pbTrack.textContent = `${currentItem.channel || 'Local'} · Mode hors ligne`;
  } else {
    const kind = KIND_LABELS[currentItem.contentKind] || 'Musique';
    dom.pbTrack.textContent = currentItem.channel ? `${currentItem.channel} · ${kind}` : kind;
  }
}

function updatePlayerBarProgress() {
  if (playerState.isSeeking || document.hidden) return;
  const dur = playerState.duration || currentItem?.duree_secondes || 0;
  const cur = playerState.currentTime || 0;
  dom.pbTimeCurrent.textContent = formatTime(cur);
  dom.pbTimeTotal.textContent = dur > 0 ? formatTime(dur) : '--:--';
  const ratio = dur > 0 ? Math.max(0, Math.min(1000, Math.round((cur / dur) * 1000))) : 0;
  dom.pbSeek.value = String(ratio);
  setSliderProgress(dom.pbSeek, ratio / 10);
}

function updatePlayPauseUI() {
  const iconPlay = dom.btnPbPlay.querySelector('.icon-play');
  const iconPause = dom.btnPbPlay.querySelector('.icon-pause');
  const isPlaying = Boolean(currentItem && playerState.playing);
  const isLoading = Boolean(currentItem && playerState.loading);

  dom.btnPbPlay.classList.toggle('is-loading', isLoading);
  if (iconPlay && iconPause) {
    iconPlay.classList.toggle('hidden', isLoading || isPlaying);
    iconPause.classList.toggle('hidden', isLoading || !isPlaying);
  }

  dom.npLoadingOverlay.classList.toggle('hidden', !isLoading);
  dom.npLoadingLabel.textContent = playerState.loadingReason || 'Chargement du flux audio...';

  dom.btnNpPlay.innerHTML = isLoading
    ? '<span class="spinner" style="width:14px;height:14px;border-width:2px;"></span><span>Chargement...</span>'
    : isPlaying
    ? `${SVG_PAUSE}<span>Pause</span>`
    : `${SVG_PLAY}<span>Lire</span>`;

  dom.npArtworkStateLabel.textContent = isLoading
    ? playerState.loadingReason || 'Chargement...'
    : isPlaying
    ? 'En lecture · Cliquer pour pause'
    : 'En pause · Cliquer pour lire';

  dom.navNowPlaying.classList.toggle('is-live', Boolean(currentItem));
  dom.navNowPlaying.classList.toggle('is-playing', isPlaying && !isLoading);

  dom.playerTracklistList.querySelectorAll('.track-item.active').forEach((el) => {
    el.classList.toggle('paused', !isPlaying);
  });

  updateActiveTrackSubtitle();
  updatePlayingHighlights();
}

function updateVolumeIconUI() {
  const isMuted = playerState.muted || playerState.volume === 0;
  const onIcon = dom.btnPbMute.querySelector('.icon-vol-on');
  const offIcon = dom.btnPbMute.querySelector('.icon-vol-off');
  if (onIcon && offIcon) {
    onIcon.classList.toggle('hidden', isMuted);
    offIcon.classList.toggle('hidden', !isMuted);
  }
  const displayedVol = isMuted ? 0 : playerState.volume;
  dom.pbVolume.value = String(displayedVol);
  setSliderProgress(dom.pbVolume, displayedVol);
}

function updateActiveTrackUI() {
  const tracks = currentItem ? currentItem.sommaire || [] : [];
  if (!isPlaylistItem(currentItem) || playerState.mode === 'offline') {
    playerState.activeTrackIndex = computeActiveTrackIndex(tracks, playerState.currentTime);
  }
  const nextIdx = playerState.activeTrackIndex;

  dom.playerTracklistList.querySelectorAll('.track-item').forEach((item, index) => {
    const isActive = index === nextIdx;
    item.classList.toggle('active', isActive);
    item.classList.toggle('paused', isActive && !playerState.playing);
  });

  updateActiveTrackSubtitle();
}

function updateWatchtimeUI() {
  const offline = Boolean(currentItem && playerState.mode === 'offline');
  const suffix = offline ? ' (hors ligne)' : '';
  if (watchtimeState.verified === true) {
    dom.watchtimePill.className = 'watchtime-pill verified';
    dom.watchtimeLabel.textContent = 'Historique YT : ajouté ✓';
    dom.npBadgeWatchtime.className = 'badge badge-watchtime verified';
    dom.npBadgeWatchtime.textContent = `Ajouté à l'historique YouTube ✓${suffix}`;
  } else if (watchtimeState.verified === false) {
    dom.watchtimePill.className = 'watchtime-pill unverified';
    dom.watchtimeLabel.textContent =
      watchtimeState.state === 'not-logged' ? 'Historique YT : non connecté' : 'Historique YT : échec';
    dom.npBadgeWatchtime.className = 'badge badge-watchtime unverified';
    dom.npBadgeWatchtime.textContent =
      watchtimeState.state === 'not-logged'
        ? 'Historique YT : non connecté'
        : `Historique YT : échec${watchtimeState.message ? ' — ' + watchtimeState.message : ''}`;
  } else {
    dom.watchtimePill.className = 'watchtime-pill';
    dom.watchtimeLabel.textContent = 'Historique YT : en attente';
    dom.npBadgeWatchtime.className = 'badge badge-watchtime';
    dom.npBadgeWatchtime.textContent = `Historique YT : en attente (5 s d'écoute)${suffix}`;
  }
}

// Transmet la progression d'écoute au processus principal, qui inscrit la vidéo
// dans l'historique YouTube (pings videostats identiques à youtube.com/watch).
let lastHistoryReport = { videoId: '', playing: null, at: 0 };

function resolveHistoryVideoId(data) {
  if (!currentItem) return '';
  if (data && typeof data.videoId === 'string' && data.videoId) return data.videoId;
  if (isPlaylistItem(currentItem)) {
    const track = (currentItem.sommaire || [])[playerState.activeTrackIndex];
    return (track && track.videoId) || '';
  }
  return currentItem.id || '';
}

function reportHistoryProgress(videoId, force = false) {
  if (!videoId || !window.csAPI.reportHistoryProgress) return;
  const now = Date.now();
  const playing = Boolean(playerState.playing && !playerState.buffering);
  const changed = videoId !== lastHistoryReport.videoId || playing !== lastHistoryReport.playing;
  if (!force && !changed && now - lastHistoryReport.at < 4000) return;

  if (videoId !== lastHistoryReport.videoId) {
    watchtimeState = { verified: null, docid: videoId };
    updateWatchtimeUI();
  }
  lastHistoryReport = { videoId, playing, at: now };
  window.csAPI.reportHistoryProgress({
    videoId,
    currentTime: playerState.currentTime || 0,
    duration: playerState.duration || 0,
    playing,
    volume: playerState.volume,
    muted: playerState.muted,
  });
}

function updateNowPlayingOfflineBtn() {
  if (!currentItem) return;
  const isPl = isPlaylistItem(currentItem);
  dom.btnNpDownload.classList.toggle('hidden', isPl);
  dom.btnNpToggleVideo.classList.toggle('hidden', playerState.mode === 'offline');
  if (dom.btnPbVideo) dom.btnPbVideo.classList.toggle('hidden', playerState.mode === 'offline');

  if (offlineById.has(currentItem.id)) {
    dom.btnNpDownload.classList.add('active');
    dom.npDownloadLabel.textContent =
      playerState.mode === 'offline' ? 'Hors ligne ✓' : 'Écouter en local';
  } else if (activeDownloads.has(currentItem.id)) {
    const dl = activeDownloads.get(currentItem.id);
    dom.btnNpDownload.classList.add('active');
    dom.npDownloadLabel.textContent = `${Math.round(dl.percent || 0)}%`;
  } else {
    dom.btnNpDownload.classList.remove('active');
    dom.npDownloadLabel.textContent = 'Hors ligne';
  }
}

function updateAutoplayMoodBtn() {
  if (!dom.btnNpAutoplayMood) return;
  dom.btnNpAutoplayMood.classList.toggle('active', autoPlaySameMood);
  if (dom.npAutoplayMoodLabel) {
    dom.npAutoplayMoodLabel.textContent = autoPlaySameMood ? 'Auto-mood : ON' : 'Auto-mood : OFF';
  }
}

function updateNowPlayingSubscribeBtn() {
  if (!dom.btnNpSubscribe) return;
  if (!currentItem || !isYouTubeLoggedIn || playerState.mode === 'offline' || isPlaylistItem(currentItem)) {
    dom.btnNpSubscribe.classList.add('hidden');
    return;
  }
  const hasChannel = Boolean(currentItem.channelId);
  dom.btnNpSubscribe.classList.toggle('hidden', !hasChannel);
  if (!hasChannel) return;

  const sub =
    typeof currentItem.isSubscribed === 'boolean'
      ? currentItem.isSubscribed
      : subscribedChannelIds.has(currentItem.channelId);
  dom.btnNpSubscribe.classList.toggle('subscribed', sub);
  dom.npSubscribeLabel.textContent = sub ? 'Abonné ✓' : "S'abonner";
  dom.btnNpSubscribe.title = sub
    ? 'Se désabonner de cette chaîne YouTube'
    : "S'abonner à cette chaîne YouTube";
}

function updateNowPlayingMetadataOnly() {
  if (!currentItem) return;
  dom.npBadgeKind.textContent =
    playerState.mode === 'offline'
      ? `Hors ligne (${(currentItem.audioCodec || 'AUDIO').toUpperCase()})`
      : KIND_LABELS[currentItem.contentKind] || 'Musique';
  dom.npBadgeDuration.textContent = formatDurationBadge(currentItem) || 'Flux YouTube';
  const v = formatViews(currentItem.vues);
  dom.npBadgeViews.textContent = v ? `${v} vues` : 'YouTube';

  const chName = currentItem.channel || 'Chaîne YouTube';
  if (dom.npChannelName) dom.npChannelName.textContent = chName;
  if (dom.npChannelSubs) {
    dom.npChannelSubs.textContent = currentItem.subscriberCountText
      ? `${currentItem.subscriberCountText} · Voir la chaîne ›`
      : 'Voir la chaîne ›';
  }
  if (dom.npChannelAvatar && dom.npChannelFallback) {
    if (currentItem.channelAvatar) {
      dom.npChannelAvatar.src = currentItem.channelAvatar;
      dom.npChannelAvatar.classList.remove('hidden');
      dom.npChannelFallback.classList.add('hidden');
    } else {
      dom.npChannelAvatar.classList.add('hidden');
      dom.npChannelFallback.classList.remove('hidden');
      dom.npChannelFallback.textContent = (chName.trim()[0] || 'Y').toUpperCase();
    }
  }
  updateNowPlayingSubscribeBtn();
  updateAutoplayMoodBtn();
  dom.playerYtDescription.textContent =
    currentItem.description && currentItem.description.trim()
      ? currentItem.description
      : 'Aucune description renseignée sur cette vidéo.';

  const tags = Array.isArray(currentItem.mots_cles) ? currentItem.mots_cles : [];
  dom.npMoodTags.innerHTML = tags
    .map((t, idx) => `<span class="tag-badge${idx === 0 ? ' tag-badge-keyword' : ''}">${escapeHtml(t)}</span>`)
    .join('');

  if (currentItem.ambiance) dom.npEditAmbiance.value = currentItem.ambiance;
  if (currentItem.energie) dom.npEditEnergie.value = currentItem.energie;
  if (currentItem.voix) dom.npEditVoix.value = currentItem.voix;

  updateNowPlayingOfflineBtn();
}

function updateNowPlayingView() {
  if (!currentItem) {
    dom.npEmptyState.classList.remove('hidden');
    dom.npActiveContent.classList.add('hidden');
    dom.npAmbientBg.style.backgroundImage = 'none';
    return;
  }

  dom.npEmptyState.classList.add('hidden');
  dom.npActiveContent.classList.remove('hidden');

  const thumb = getThumbUrl(currentItem);
  dom.npCoverImg.src = thumb;
  dom.npAmbientBg.style.backgroundImage = thumb ? `url("${thumb}")` : 'none';
  dom.npTitle.textContent = currentItem.titre || '';

  updateNowPlayingMetadataOnly();
  updateWatchtimeUI();
  renderTracklist(currentItem.sommaire || []);
  if (Array.isArray(currentItem._comments)) {
    renderCommentsList(currentItem._comments);
  } else if (playerState.mode === 'offline') {
    dom.playerCommentsCount.textContent = '0';
    dom.playerCommentsList.innerHTML =
      '<div class="comments-empty">Commentaires non disponibles en lecture locale hors ligne.</div>';
  } else if (isPlaylistItem(currentItem)) {
    dom.playerCommentsCount.textContent = '0';
    dom.playerCommentsList.innerHTML =
      '<div class="comments-empty">Les commentaires ne sont disponibles que sur les vidéos.</div>';
  }
}

function renderTracklist(tracks) {
  dom.playerTracklistList.innerHTML = '';
  dom.playerTrackCount.textContent = tracks.length;

  if (!tracks || tracks.length === 0) {
    dom.playerTracklistList.innerHTML = `
      <div style="padding: 36px 16px; text-align: center; color: var(--text-muted); font-size: 13.5px;">
        ${
          currentItem &&
          playerState.mode === 'youtube' &&
          !currentItem._detailsLoaded &&
          !currentItem._playlistLoaded
            ? 'Recherche des chapitres et de la tracklist...'
            : 'Aucun chapitre ni tracklist détecté dans la description.'
        }
      </div>
    `;
    return;
  }

  tracks.forEach((track, idx) => {
    const item = document.createElement('div');
    const isActive = idx === playerState.activeTrackIndex;
    item.className = `track-item${isActive ? ' active' : ''}${isActive && !playerState.playing ? ' paused' : ''}`;
    item.innerHTML = `
      <span class="track-index">
        <span class="track-num">${idx + 1}</span>
        <span class="track-eq" aria-hidden="true"><span></span><span></span><span></span></span>
      </span>
      <span class="track-name">${escapeHtml(track.title || 'Piste sans titre')}</span>
      <span class="track-time">${escapeHtml(track.time || '')}</span>
    `;
    item.addEventListener('click', () => jumpToTrack(track, idx));
    dom.playerTracklistList.appendChild(item);
  });
}

function updatePlayingHighlights() {
  const currentId = currentItem ? currentItem.id : '';
  document.querySelectorAll('.card-item').forEach((card) => {
    const isCurrent = card.dataset.id === currentId;
    const isLoadingCard = isCurrent && playerState.loading;
    card.classList.toggle('is-playing', isCurrent);
    card.classList.toggle('is-loading', isLoadingCard);
    const btn = card.querySelector('.card-play-btn');
    if (btn) {
      if (isLoadingCard) {
        btn.innerHTML = '<span class="card-play-spinner"></span>';
        btn.title = 'Chargement...';
      } else {
        btn.innerHTML = isCurrent && playerState.playing ? SVG_PAUSE : SVG_PLAY;
        btn.title = isCurrent && playerState.playing ? 'Mettre en pause' : 'Écouter';
      }
    }
  });
}

// ========================================================
// ÉVÉNEMENTS LECTEUR IFRAME & AUDIO LOCAL
// ========================================================
window.addEventListener('message', (event) => {
  if (dom.playerIframe && event.source !== dom.playerIframe.contentWindow) return;
  const data = event.data;
  if (!data || !currentItem || playerState.mode !== 'youtube') return;

  if (data.source === 'cs-yt-error') {
    playerState.loading = false;
    playerState.playing = false;
    dom.npEmbedError.classList.remove('hidden');
    dom.npEmbedErrorReason.textContent =
      data.reason || "Cette vidéo n'autorise pas l'intégration hors de YouTube.";
    updatePlayPauseUI();
    return;
  }

  if (data.source !== 'cs-yt-state') return;

  if (data.isAd) {
    if (!playerState.loading || playerState.loadingReason !== 'Passage de la publicité...') {
      playerState.loading = true;
      playerState.loadingReason = 'Passage de la publicité...';
      updatePlayPauseUI();
    }
    return;
  }

  if (!playerState.appliedInitialVolume) {
    playerState.appliedInitialVolume = true;
    sendYTCommand('volume', playerState.volume);
    if (playerState.muted) sendYTCommand('mute');
  }

  const dur = Number(data.duration) || 0;
  const cur = Number(data.currentTime) || 0;
  const prevTrackIdx = playerState.activeTrackIndex;
  const wasPlaying = playerState.playing;
  const wasLoading = playerState.loading;

  if (dur > 0) playerState.duration = dur;
  if (!playerState.isSeeking) {
    playerState.currentTime = cur;
  }
  playerState.buffering = Boolean(data.buffering);
  playerState.playing = !data.paused;

  if (playerState.loading && !data.buffering && (!data.paused || cur > 0.2)) {
    playerState.loading = false;
    playerState.loadingReason = '';
  }

  if (typeof data.muted === 'boolean') {
    if (playerState.muted !== data.muted) {
      playerState.muted = data.muted;
      updateVolumeIconUI();
    }
  }

  if (
    isPlaylistItem(currentItem) &&
    typeof data.playlistIndex === 'number' &&
    data.playlistIndex >= 0
  ) {
    playerState.activeTrackIndex = data.playlistIndex;
  }

  reportHistoryProgress(resolveHistoryVideoId(data), Boolean(data.ended));

  if (!document.hidden) {
    updatePlayerBarProgress();
    const nextTrackIdx = isPlaylistItem(currentItem)
      ? playerState.activeTrackIndex
      : computeActiveTrackIndex(currentItem.sommaire || [], playerState.currentTime);
    if (nextTrackIdx !== prevTrackIdx) {
      updateActiveTrackUI();
    }
    if (wasPlaying !== playerState.playing || wasLoading !== playerState.loading) {
      updatePlayPauseUI();
    }
  }

  if (data.ended && !playerState.endedHandled) {
    playerState.endedHandled = true;
    playNextInQueue(true);
  }
});

// Événements du lecteur HTML5 <audio> pour le mode hors ligne
dom.offlineAudio.addEventListener('loadedmetadata', () => {
  if (playerState.mode !== 'offline') return;
  if (isFinite(dom.offlineAudio.duration) && dom.offlineAudio.duration > 0) {
    playerState.duration = dom.offlineAudio.duration;
  }
  updatePlayerBarProgress();
});

dom.offlineAudio.addEventListener('playing', () => {
  if (playerState.mode !== 'offline') return;
  playerState.loading = false;
  playerState.loadingReason = '';
  playerState.buffering = false;
  playerState.playing = true;
  updatePlayPauseUI();
});

dom.offlineAudio.addEventListener('pause', () => {
  if (playerState.mode !== 'offline') return;
  playerState.playing = false;
  playerState.loading = false;
  updatePlayPauseUI();
  reportHistoryProgress(resolveHistoryVideoId(null), true);
});

dom.offlineAudio.addEventListener('waiting', () => {
  if (playerState.mode !== 'offline') return;
  playerState.loading = true;
  playerState.loadingReason = 'Mise en mémoire...';
  updatePlayPauseUI();
});

dom.offlineAudio.addEventListener('timeupdate', () => {
  if (playerState.mode !== 'offline' || playerState.isSeeking) return;
  playerState.currentTime = dom.offlineAudio.currentTime || 0;
  if (isFinite(dom.offlineAudio.duration) && dom.offlineAudio.duration > 0) {
    playerState.duration = dom.offlineAudio.duration;
  }
  if (!document.hidden) {
    updatePlayerBarProgress();
    const prevIdx = playerState.activeTrackIndex;
    const nextIdx = computeActiveTrackIndex(currentItem?.sommaire || [], playerState.currentTime);
    if (nextIdx !== prevIdx) updateActiveTrackUI();
  }
  reportHistoryProgress(resolveHistoryVideoId(null));
});

dom.offlineAudio.addEventListener('ended', () => {
  if (playerState.mode !== 'offline' || playerState.endedHandled) return;
  playerState.endedHandled = true;
  playNextInQueue(true);
});

dom.offlineAudio.addEventListener('error', () => {
  if (playerState.mode !== 'offline') return;
  playerState.loading = false;
  playerState.playing = false;
  updatePlayPauseUI();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentItem) {
    updatePlayerBarProgress();
    updateActiveTrackUI();
    updatePlayPauseUI();
  }
});

// ========================================================
// CARTES MÉDIA UNIVERSELLES
// ========================================================
function createMediaCard(item, options = {}) {
  const {
    allowHide = true,
    showMoodTags = false,
    playlistContext = null,
    isOfflineView = false,
  } = options;

  const card = document.createElement('article');
  const isCurrent = isSameItem(item, currentItem);
  const isLoadingCard = isCurrent && playerState.loading;
  card.className = `card-item${isCurrent ? ' is-playing' : ''}${isLoadingCard ? ' is-loading' : ''}`;
  card.dataset.id = item.id;

  const durationLabel = formatDurationBadge(item);
  const durationHtml = durationLabel ? `<span class="thumb-duration">${escapeHtml(durationLabel)}</span>` : '';

  let kindLabel = KIND_LABELS[item.contentKind] || 'Musique';
  let kindClass = `kind-${item.contentKind || 'track'}`;
  if (isOfflineView) {
    kindLabel = `${(item.audioCodec || 'AUDIO').toUpperCase()} · ${formatBytes(item.fileSize)}`;
    kindClass = 'kind-offline';
  }

  const metaParts = [];
  if (isOfflineView) {
    if (Array.isArray(item.sommaire) && item.sommaire.length > 0) {
      metaParts.push(`${item.sommaire.length} chapitres`);
    }
    if (item.ambiance) metaParts.push(item.ambiance);
  } else {
    const viewsStr = formatViews(item.vues);
    if (viewsStr) metaParts.push(`${viewsStr} vues`);
    if (item.publishedText) metaParts.push(item.publishedText);
  }

  const tagsHtml = showMoodTags
    ? `<div class="card-tags-row">${(item.mots_cles || [])
        .slice(0, 4)
        .map((t, idx) => `<span class="tag-badge${idx === 0 ? ' tag-badge-keyword' : ''}">${escapeHtml(t)}</span>`)
        .join('')}</div>`
    : '';

  const isFav = favoriteIdSet.has(item.id);
  const isDownloaded = offlineById.has(item.id);
  const dlProgress = activeDownloads.get(item.id);
  const canDownload = !isPlaylistItem(item);

  let downloadBtnHtml = '';
  if (canDownload && !isOfflineView) {
    if (isDownloaded) {
      downloadBtnHtml = `<button class="card-action-btn is-downloaded" title="Disponible hors ligne">${SVG_CHECK}</button>`;
    } else if (dlProgress) {
      downloadBtnHtml = `<button class="card-action-btn is-downloading" title="Téléchargement en cours">${Math.round(
        dlProgress.percent || 0
      )}%</button>`;
    } else {
      downloadBtnHtml = `<button class="card-action-btn download-btn" title="Télécharger hors ligne">${SVG_DOWNLOAD}</button>`;
    }
  }

  const playBtnInner = isLoadingCard
    ? '<span class="card-play-spinner"></span>'
    : isCurrent && playerState.playing
    ? SVG_PAUSE
    : SVG_PLAY;

  card.innerHTML = `
    <div class="card-thumb-wrapper">
      <img src="${escapeHtml(getThumbUrl(item))}" alt="${escapeHtml(item.titre)}" class="card-thumb" loading="lazy">
      <span class="card-kind-badge ${kindClass}">${escapeHtml(kindLabel)}</span>
      ${durationHtml}
      <div class="card-thumb-actions">
        ${downloadBtnHtml}
        <button class="card-action-btn add-playlist-btn" title="Ajouter à une playlist">${SVG_PLUS}</button>
        ${
          allowHide
            ? `<button class="hide-btn" data-id="${escapeHtml(item.id)}" title="Masquer (pas de la musique)">${SVG_HIDE}</button>`
            : ''
        }
        <button class="favorite-btn ${isFav ? 'active' : ''}" data-id="${escapeHtml(item.id)}" title="${
    isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'
  }">${SVG_HEART}</button>
      </div>
      <button class="card-play-btn" title="${isCurrent && playerState.playing ? 'Mettre en pause' : 'Écouter'}">${playBtnInner}</button>
    </div>
    <div class="card-content">
      <div>
        <h3 class="card-title" title="${escapeHtml(item.titre)}">${escapeHtml(item.titre)}</h3>
        <div class="card-subtitle truncate card-channel-link" title="Voir la chaîne : ${escapeHtml(item.channel || '')}">${escapeHtml(
    item.channel || 'YouTube'
  )}</div>
      </div>
      ${tagsHtml}
      ${metaParts.length ? `<div class="card-meta-foot">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
      ${
        playlistContext
          ? `<div class="card-pl-controls">
              <div class="card-pl-order">
                <button class="btn-mini-ctrl pl-move-up" title="Monter">↑</button>
                <button class="btn-mini-ctrl pl-move-down" title="Descendre">↓</button>
              </div>
              <button class="btn-mini-ctrl danger pl-remove-btn" title="Retirer de la playlist">Retirer</button>
            </div>`
          : isOfflineView
          ? `<div class="card-pl-controls">
              <span class="offline-dl-meta">${escapeHtml(formatBytes(item.fileSize))}</span>
              <button class="btn-mini-ctrl danger off-delete-btn" title="Supprimer du disque">Supprimer</button>
            </div>`
          : ''
      }
    </div>
  `;

  card.querySelector('.favorite-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    handleToggleFavorite(item);
  });

  const channelLink = card.querySelector('.card-channel-link');
  if (channelLink && !isOfflineView) {
    channelLink.addEventListener('click', (e) => {
      e.stopPropagation();
      openChannelPageFromItem(item);
    });
  }

  card.querySelector('.add-playlist-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    openAddToPlaylistModal(item);
  });

  const dlBtn = card.querySelector('.download-btn');
  if (dlBtn) {
    dlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startOfflineDownload(item);
    });
  }

  const downloadedBadge = card.querySelector('.is-downloaded, .is-downloading');
  if (downloadedBadge) {
    downloadedBadge.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  const hideBtn = card.querySelector('.hide-btn');
  if (hideBtn) {
    hideBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleHideItem(item.id);
    });
  }

  if (playlistContext) {
    card.querySelector('.pl-move-up').addEventListener('click', async (e) => {
      e.stopPropagation();
      await movePlaylistItem(playlistContext.playlistId, item.id, -1);
    });
    card.querySelector('.pl-move-down').addEventListener('click', async (e) => {
      e.stopPropagation();
      await movePlaylistItem(playlistContext.playlistId, item.id, 1);
    });
    card.querySelector('.pl-remove-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      await removeItemFromPlaylist(playlistContext.playlistId, item.id);
    });
  }

  if (isOfflineView) {
    card.querySelector('.off-delete-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`Supprimer « ${item.titre} » du stockage hors ligne ?`)) {
        await deleteOfflineItem(item.id);
      }
    });
  }

  card.querySelector('.card-play-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (isSameItem(currentItem, item) && (!isOfflineView || playerState.mode === 'offline')) {
      toggleCurrentPlayback();
    } else {
      playItem(item, {
        openNowPlaying: false,
        forceOffline: isOfflineView,
        queue: options.queue || null,
      });
    }
  });

  card.addEventListener('click', () => {
    playItem(item, {
      openNowPlaying: true,
      forceOffline: isOfflineView,
      queue: options.queue || null,
    });
  });

  return card;
}

// ========================================================
// VUE 1 : POUR VOUS
// ========================================================
function sortItems(list, sortOrder) {
  const arr = [...list];
  switch (sortOrder) {
    case 'duration':
      return arr.sort((a, b) => (b.duree_secondes || 0) - (a.duree_secondes || 0));
    case 'views':
      return arr.sort((a, b) => (b.vues || 0) - (a.vues || 0));
    case 'alpha-asc':
      return arr.sort((a, b) => (a.titre || '').localeCompare(b.titre || ''));
    case 'recent':
      return arr.sort((a, b) => (b.addedAt || b.downloadedAt || 0) - (a.addedAt || a.downloadedAt || 0));
    case 'default':
    default:
      return arr;
  }
}

function getFilteredFeedItems() {
  const sourceList = ytSearchState.active ? ytSearchState.items : recommendations;
  const q = ytSearchState.active ? '' : normalizeText(searchQuery.trim());
  const filtered = sourceList.filter((item) => {
    if (activeKindFilter !== 'all' && item.contentKind !== activeKindFilter) {
      return false;
    }
    if (q) {
      const blob = normalizeText(
        `${item.titre} ${item.channel} ${item.ambiance || ''} ${(item.genres || []).join(' ')} ${item.description || ''}`
      );
      if (!blob.includes(q)) return false;
    }
    return true;
  });

  return sortItems(filtered, dom.feedSort.value || 'default');
}

function renderFeedGrid() {
  const filtered = getFilteredFeedItems();
  dom.recsBadge.textContent = recommendations.length;
  dom.feedGrid.innerHTML = '';

  dom.ytSearchBanner.classList.toggle('hidden', !ytSearchState.active);
  if (ytSearchState.active) {
    dom.ytSearchBannerText.textContent = `Recherche YouTube « ${ytSearchState.query} » : ${ytSearchState.items.length} contenus musicaux retenus sur ${ytSearchState.stats.totalFetched} résultats (hors shorts, podcasts et musique IA)`;
    dom.feedStatsText.textContent = `${filtered.length} résultat${filtered.length > 1 ? 's' : ''} affiché${filtered.length > 1 ? 's' : ''}`;
  } else {
    const totalText =
      feedStats.totalFetched > 0
        ? `${recommendations.length} contenus musicaux retenus sur ${feedStats.totalFetched} recommandations YouTube (hors IA)`
        : `${recommendations.length} contenus musicaux`;
    const sourceLabel = feedFromCache ? ' · cache local' : ' · direct YouTube';
    dom.feedStatsText.textContent = `${totalText}${feedUpdatedAt ? sourceLabel : ''}`;
  }

  dom.feedLoadMoreWrap.classList.toggle(
    'hidden',
    ytSearchState.active || !feedHasMore || recommendations.length === 0
  );

  if (!isLoadingFeed && filtered.length === 0) {
    dom.feedGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 60px 20px; color: var(--text-muted);">
        <p style="font-size: 18px; color: var(--text-main); margin-bottom: 8px;">Aucun contenu musical affiché</p>
        <p style="font-size: 14px;">${
          ytSearchState.active
            ? 'Essayez avec d’autres mots-clés ou revenez à vos recommandations.'
            : 'Appuyez sur Entrée dans la barre de recherche (ou cliquez sur « Chercher YT ») pour chercher sur tout YouTube.'
        }</p>
      </div>
    `;
    return;
  }

  filtered.forEach((item) =>
    dom.feedGrid.appendChild(createMediaCard(item, { allowHide: !ytSearchState.active, queue: filtered }))
  );
}

function updateGateVisibility(sessionExpired = false) {
  const showFeed = isYouTubeLoggedIn || ytSearchState.active;
  dom.authGateCard.classList.toggle('hidden', showFeed);
  dom.feedContent.classList.toggle('hidden', !showFeed);
  dom.authExpiredNotice.classList.toggle('hidden', !sessionExpired);
}

let searchRequestSeq = 0;

async function runYouTubeSearch(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) {
    exitYouTubeSearch();
    return;
  }

  const reqId = ++searchRequestSeq;
  ytSearchState.active = true;
  ytSearchState.query = q;
  showView('screen-recs');
  updateGateVisibility(false);

  isLoadingFeed = true;
  dom.feedErrorBox.classList.add('hidden');
  dom.feedLoading.classList.remove('hidden');
  dom.feedGrid.innerHTML = '';

  try {
    const res = await window.csAPI.searchYouTube(q);
    if (reqId !== searchRequestSeq || !ytSearchState.active) return;
    if (!res || !res.ok) {
      dom.feedErrorBox.classList.remove('hidden');
      dom.feedErrorMsg.textContent = (res && res.error) || 'Erreur lors de la recherche YouTube.';
      ytSearchState.items = [];
    } else {
      ytSearchState.items = Array.isArray(res.items) ? res.items : [];
      ytSearchState.stats = res.stats || {
        totalFetched: ytSearchState.items.length,
        kept: ytSearchState.items.length,
        excluded: 0,
      };
    }
    renderFeedGrid();
    renderMoodGrid(false);
  } catch (err) {
    if (reqId !== searchRequestSeq || !ytSearchState.active) return;
    dom.feedErrorBox.classList.remove('hidden');
    dom.feedErrorMsg.textContent = err.message || 'Erreur inattendue.';
  } finally {
    if (reqId === searchRequestSeq) {
      isLoadingFeed = false;
      dom.feedLoading.classList.add('hidden');
    }
  }
}

function exitYouTubeSearch() {
  ytSearchState.active = false;
  ytSearchState.query = '';
  ytSearchState.items = [];
  updateGateVisibility(false);
  renderFeedGrid();
}

async function loadRecommendations({ forceRefresh = false, loadMore = false } = {}) {
  if (!isYouTubeLoggedIn || isLoadingFeed) return;
  isLoadingFeed = true;
  dom.feedErrorBox.classList.add('hidden');
  dom.btnRefreshFeed.disabled = true;
  dom.btnLoadMore.disabled = true;

  if (!loadMore) {
    dom.feedLoading.classList.remove('hidden');
  } else {
    dom.btnLoadMore.textContent = 'Chargement...';
  }

  try {
    const res = await window.csAPI.getRecommendations({ forceRefresh, loadMore });
    if (!res.loggedIn) {
      isYouTubeLoggedIn = false;
      updateAuthUI();
      updateGateVisibility(Boolean(res.sessionExpired));
      return;
    }

    if (!res.ok) {
      dom.feedErrorBox.classList.remove('hidden');
      dom.feedErrorMsg.textContent = res.error || 'Erreur lors de la récupération YouTube.';
      return;
    }

    recommendations = Array.isArray(res.items) ? res.items : [];
    feedStats = res.stats || { totalFetched: recommendations.length, kept: recommendations.length, excluded: 0 };
    feedUpdatedAt = res.updatedAt || Date.now();
    feedFromCache = Boolean(res.fromCache);
    feedHasMore = Boolean(res.hasMore);
    if (dom.btnUnhideAll && typeof res.hiddenCount === 'number') {
      dom.btnUnhideAll.classList.toggle('hidden', res.hiddenCount <= 0);
    }

    renderFeedGrid();
    renderMoodGrid(true);
  } catch (err) {
    dom.feedErrorBox.classList.remove('hidden');
    dom.feedErrorMsg.textContent = err.message || 'Erreur inattendue.';
  } finally {
    isLoadingFeed = false;
    dom.feedLoading.classList.add('hidden');
    dom.btnRefreshFeed.disabled = false;
    dom.btnLoadMore.disabled = false;
    dom.btnLoadMore.textContent = 'Charger plus de recommandations';
  }
}

async function handleHideItem(itemId) {
  if (!itemId) return;
  try {
    const res = await window.csAPI.hideItem(itemId);
    if (!res || !res.success) return;

    recommendations = recommendations.filter((it) => it.id !== itemId);
    subscriptionsState.items = subscriptionsState.items.filter((it) => it.id !== itemId);
    dom.btnUnhideAll.classList.remove('hidden');
    renderFeedGrid();
    renderMoodGrid();
    if (activeViewId === 'screen-subscriptions') renderSubscriptionsView();
  } catch (err) {
    console.warn('[UI] Erreur masquage item:', err);
  }
}

// ========================================================
// VUE 2 : HUMEURS & STYLES (UNIQUEMENT PAGE D'ACCUEIL YOUTUBE)
// ========================================================
function getAllMoodPool() {
  return [...recommendations];
}

function renderMoodFilterChips() {
  const pool = getAllMoodPool();
  const genreCounts = new Map();
  const ambianceCounts = new Map();
  const energyCounts = new Map();
  const voiceCounts = new Map();

  for (const item of pool) {
    for (const g of item.genres || []) {
      if (g) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const itemMoods = Array.isArray(item.moods) && item.moods.length > 0
      ? item.moods
      : [item.ambiance].filter(Boolean);
    const seenMoods = new Set();
    for (const m of itemMoods) {
      if (m && !seenMoods.has(m)) {
        seenMoods.add(m);
        ambianceCounts.set(m, (ambianceCounts.get(m) || 0) + 1);
      }
    }
    if (item.energie) {
      energyCounts.set(item.energie, (energyCounts.get(item.energie) || 0) + 1);
    }
    if (item.voix && item.voix !== 'Mixte') {
      voiceCounts.set(item.voix, (voiceCounts.get(item.voix) || 0) + 1);
    }
  }

  // Nettoyer les filtres qui ne sont plus disponibles sur la page d'accueil
  for (const g of Array.from(moodFilters.genres)) {
    if (!genreCounts.has(g)) moodFilters.genres.delete(g);
  }
  if (moodFilters.ambiance && !ambianceCounts.has(moodFilters.ambiance)) {
    moodFilters.ambiance = null;
  }
  if (moodFilters.energy && !energyCounts.has(moodFilters.energy)) {
    moodFilters.energy = null;
  }
  if (moodFilters.voice && !voiceCounts.has(moodFilters.voice)) {
    moodFilters.voice = null;
  }

  // Styles musicaux (triés par fréquence décroissante)
  dom.moodChipsGenres.innerHTML = '';
  const sortedGenres = Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1]);
  dom.moodGroupGenres.classList.toggle('hidden', sortedGenres.length === 0);
  for (const [genre, count] of sortedGenres) {
    const btn = document.createElement('button');
    btn.className = `chip-mini${moodFilters.genres.has(genre) ? ' active' : ''}`;
    btn.textContent = `${genre} (${count})`;
    btn.addEventListener('click', () => {
      if (moodFilters.genres.has(genre)) {
        moodFilters.genres.delete(genre);
      } else {
        moodFilters.genres.add(genre);
      }
      renderMoodGrid();
    });
    dom.moodChipsGenres.appendChild(btn);
  }

  const renderSingleGroup = (container, groupEl, countsMap, filterKey) => {
    container.innerHTML = '';
    const entries = Array.from(countsMap.entries()).sort((a, b) => b[1] - a[1]);
    groupEl.classList.toggle('hidden', entries.length === 0);
    for (const [val, count] of entries) {
      const btn = document.createElement('button');
      btn.className = `chip-mini${moodFilters[filterKey] === val ? ' active' : ''}`;
      btn.textContent = `${val} (${count})`;
      btn.addEventListener('click', () => {
        moodFilters[filterKey] = moodFilters[filterKey] === val ? null : val;
        renderMoodGrid();
      });
      container.appendChild(btn);
    }
  };

  renderSingleGroup(dom.moodChipsAmbiance, dom.moodGroupAmbiance, ambianceCounts, 'ambiance');
  renderSingleGroup(dom.moodChipsEnergy, dom.moodGroupEnergy, energyCounts, 'energy');
  renderSingleGroup(dom.moodChipsVoice, dom.moodGroupVoice, voiceCounts, 'voice');
}

function getMoodMatches() {
  const pool = getAllMoodPool();
  dom.moodsBadge.textContent = pool.length;

  const typedTerms = normalizeText(moodFilters.keywords)
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const selectedGenres = Array.from(moodFilters.genres);
  const scored = [];

  for (const item of pool) {
    let score = 0;

    if (moodFilters.ambiance) {
      const target = normalizeText(moodFilters.ambiance);
      const itemMoods = Array.isArray(item.moods) ? item.moods : [item.ambiance].filter(Boolean);
      const primary = normalizeText(item.ambiance || '') === target;
      const secondary = itemMoods.some((m) => normalizeText(m) === target);
      if (!primary && !secondary) continue;
      score += primary ? 50 : 28;
    }

    if (moodFilters.energy) {
      if (normalizeText(item.energie || '') !== normalizeText(moodFilters.energy)) continue;
      score += 20;
    }

    if (moodFilters.voice) {
      if (normalizeText(item.voix || '') !== normalizeText(moodFilters.voice)) continue;
      score += 18;
    }

    const blob = normalizeText(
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

    if (selectedGenres.length > 0) {
      const itemGenres = (item.genres || []).map(normalizeText);
      let ok = true;
      for (const g of selectedGenres) {
        const ng = normalizeText(g);
        if (itemGenres.includes(ng) || blob.includes(ng)) {
          score += 22;
        } else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }

    if (typedTerms.length > 0) {
      let ok = true;
      for (const term of typedTerms) {
        const variants = MOOD_TAG_SYNONYMS[term] || [term];
        if (variants.some((v) => blob.includes(v))) {
          score += 15;
        } else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }

    if (item.contentKind === 'playlist-video') score += 5;
    scored.push({ item, score });
  }

  const relevanceList = scored.sort((a, b) => b.score - a.score).map((s) => s.item);
  const moodSortOrder = (dom.moodSort && dom.moodSort.value) || 'relevance';
  if (moodSortOrder === 'relevance') return relevanceList;
  return sortItems(relevanceList, moodSortOrder);
}

function renderMoodGrid() {
  renderMoodFilterChips();
  dom.moodGrid.innerHTML = '';
  const pool = getAllMoodPool();
  const matches = getMoodMatches();

  if (pool.length === 0) {
    dom.moodMatchInfo.textContent =
      "Connectez votre compte YouTube et chargez votre page d'accueil pour voir les styles et moods disponibles.";
    dom.moodGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 56px 20px; color: var(--text-muted);">
        <p style="font-size: 18px; color: var(--text-main); margin-bottom: 8px;">Aucune musique sur la page d'accueil</p>
        <p style="font-size: 14px;">Connectez votre compte YouTube dans « Pour vous » pour trier vos recommandations par style et mood.</p>
      </div>
    `;
    return;
  }

  if (matches.length === 0) {
    dom.moodMatchInfo.textContent = 'Aucun contenu musical de la page d’accueil ne correspond à cette combinaison.';
    dom.moodGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 56px 20px; color: var(--text-muted);">
        <p style="font-size: 18px; color: var(--text-main); margin-bottom: 8px;">Aucun résultat pour ces critères</p>
        <p style="font-size: 14px;">Cliquez sur « Effacer » ou réduisez les filtres actifs.</p>
      </div>
    `;
    return;
  }

  dom.moodMatchInfo.textContent = `${matches.length} musique${matches.length > 1 ? 's' : ''} de votre page d'accueil`;

  matches.forEach((item) =>
    dom.moodGrid.appendChild(
      createMediaCard(item, { allowHide: false, showMoodTags: true, queue: matches })
    )
  );
}

function resetMoodFilters() {
  moodFilters.ambiance = null;
  moodFilters.energy = null;
  moodFilters.voice = null;
  moodFilters.genres.clear();
  moodFilters.keywords = '';
  dom.moodKeywords.value = '';
  dom.btnClearMoodKeywords.classList.remove('show');
  renderMoodGrid();
}

// ========================================================
// VUE 3 : PLAYLISTS INTERNES (ÉTAPE 3)
// ========================================================
async function refreshPlaylists() {
  try {
    const list = await window.csAPI.getPlaylists();
    playlists = Array.isArray(list) ? list : [];
    const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
    favoriteIdSet = new Set((favPl ? favPl.items : []).map((it) => it.id));
    if (!playlists.some((p) => p.id === activePlaylistId) && playlists.length > 0) {
      activePlaylistId = playlists[0].id;
    }
    updateFavButtonsUI();
    renderSidebarPlaylists();
    renderPlaylistsView();
  } catch (err) {
    console.error('[Playlists] Erreur chargement:', err);
  }
}

function updateFavButtonsUI() {
  const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
  dom.favBadge.textContent = favPl ? favPl.items.length : favoriteIdSet.size;

  document.querySelectorAll('.favorite-btn').forEach((btn) => {
    const isFav = favoriteIdSet.has(btn.dataset.id);
    btn.classList.toggle('active', isFav);
    btn.title = isFav ? 'Retirer des favoris' : 'Ajouter aux favoris';
  });

  const currentIsFav = Boolean(currentItem && favoriteIdSet.has(currentItem.id));
  dom.btnPbFav.classList.toggle('active', currentIsFav);
  dom.btnNpFav.classList.toggle('active', currentIsFav);
}

function renderSidebarPlaylists() {
  dom.sidebarPlaylistsList.innerHTML = '';
  if (playlists.length === 0) {
    dom.sidebarPlaylistsList.innerHTML =
      '<p class="sidebar-favs-empty">Aucune playlist interne.</p>';
    return;
  }

  playlists.forEach((pl) => {
    const btn = document.createElement('button');
    btn.className = `sidebar-fav-item${
      activeViewId === 'screen-playlists' && activePlaylistId === pl.id ? ' is-playing' : ''
    }`;
    btn.title = pl.name;
    btn.innerHTML = `
      <span class="sidebar-fav-title truncate">${escapeHtml(pl.name)}</span>
      <span class="sidebar-pl-count">${(pl.items || []).length}</span>
    `;
    btn.addEventListener('click', () => {
      activePlaylistId = pl.id;
      showView('screen-playlists');
      renderSidebarPlaylists();
      renderPlaylistsView();
    });
    dom.sidebarPlaylistsList.appendChild(btn);
  });
}

function renderPlaylistsView() {
  dom.playlistsTabsBar.innerHTML = '';
  playlists.forEach((pl) => {
    const chip = document.createElement('button');
    chip.className = `chip${pl.id === activePlaylistId ? ' active' : ''}`;
    chip.textContent = `${pl.name} (${(pl.items || []).length})`;
    chip.addEventListener('click', () => {
      activePlaylistId = pl.id;
      renderSidebarPlaylists();
      renderPlaylistsView();
    });
    dom.playlistsTabsBar.appendChild(chip);
  });

  const activePl = playlists.find((p) => p.id === activePlaylistId) || playlists[0];
  if (!activePl) return;

  dom.plActiveTitle.textContent = activePl.name;
  dom.plActiveDesc.textContent = activePl.description
    ? `${activePl.description} · ${activePl.items.length} élément${activePl.items.length > 1 ? 's' : ''}`
    : `${activePl.items.length} élément${activePl.items.length > 1 ? 's' : ''}`;

  const isSystem = Boolean(activePl.isSystem);
  dom.btnPlRename.classList.toggle('hidden', isSystem);
  dom.btnPlDelete.classList.toggle('hidden', isSystem);
  dom.btnPlPlayAll.disabled = activePl.items.length === 0;
  dom.btnPlShuffle.disabled = activePl.items.length === 0;

  dom.playlistsItemsGrid.innerHTML = '';
  if (activePl.items.length === 0) {
    dom.playlistsItemsGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 64px 20px; color: var(--text-muted);">
        <p style="font-size: 18px; color: var(--text-main); margin-bottom: 8px;">Cette playlist est vide</p>
        <p style="font-size: 14px;">Cliquez sur « + » sur n'importe quelle carte ou sur « + URL YouTube » ci-dessus pour ajouter des playlists ou morceaux.</p>
      </div>
    `;
    return;
  }

  activePl.items.forEach((item) => {
    dom.playlistsItemsGrid.appendChild(
      createMediaCard(item, {
        allowHide: false,
        showMoodTags: true,
        playlistContext: { playlistId: activePl.id },
        queue: activePl.items,
      })
    );
  });
}

async function handleToggleFavorite(item) {
  if (!item || !item.id) return;
  const result = await window.csAPI.toggleFavorite(item);
  if (!result || !result.success) return;

  if (Array.isArray(result.playlists)) {
    playlists = result.playlists;
  }
  const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
  favoriteIdSet = new Set((favPl ? favPl.items : result.favorites || []).map((f) => f.id));

  updateFavButtonsUI();
  renderSidebarPlaylists();
  if (activeViewId === 'screen-playlists') {
    renderPlaylistsView();
  }
}

async function movePlaylistItem(playlistId, itemId, direction) {
  const res = await window.csAPI.movePlaylistItem(playlistId, itemId, direction);
  if (res && res.ok && Array.isArray(res.playlists)) {
    playlists = res.playlists;
    renderPlaylistsView();
  }
}

async function removeItemFromPlaylist(playlistId, itemId) {
  const res = await window.csAPI.removeFromPlaylist(playlistId, itemId);
  if (res && res.ok && Array.isArray(res.playlists)) {
    playlists = res.playlists;
    const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
    favoriteIdSet = new Set((favPl ? favPl.items : []).map((it) => it.id));
    updateFavButtonsUI();
    renderSidebarPlaylists();
    renderPlaylistsView();
  }
}

// ========================================================
// MODALES (AJOUT PLAYLIST / CRÉATION / IMPORT URL)
// ========================================================
function openModal(title, renderBodyFn) {
  dom.modalTitle.textContent = title;
  dom.modalBody.innerHTML = '';
  renderBodyFn(dom.modalBody);
  dom.modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  dom.modalBackdrop.classList.add('hidden');
  dom.modalBody.innerHTML = '';
}

function openCreatePlaylistModal(onCreated = null) {
  openModal('Nouvelle playlist interne', (body) => {
    body.innerHTML = `
      <div class="cs-field">
        <label for="modal-pl-name">Nom de la playlist</label>
        <input id="modal-pl-name" class="cs-input" type="text" placeholder="Ex : Nuit pluvieuse, OST Favorites, Jazz japonais...">
      </div>
      <div class="cs-field">
        <label for="modal-pl-desc">Description (optionnel)</label>
        <input id="modal-pl-desc" class="cs-input" type="text" placeholder="Ex : Mixes calmes pour travailler la nuit">
      </div>
      <div id="modal-pl-err" class="cs-modal-error hidden"></div>
      <div class="cs-modal-actions">
        <button id="modal-pl-cancel" class="btn btn-ghost">Annuler</button>
        <button id="modal-pl-submit" class="btn btn-primary">Créer</button>
      </div>
    `;

    const nameInput = body.querySelector('#modal-pl-name');
    const descInput = body.querySelector('#modal-pl-desc');
    const errEl = body.querySelector('#modal-pl-err');
    nameInput.focus();

    body.querySelector('#modal-pl-cancel').addEventListener('click', closeModal);
    body.querySelector('#modal-pl-submit').addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) {
        errEl.textContent = 'Veuillez saisir un nom.';
        errEl.classList.remove('hidden');
        return;
      }
      const res = await window.csAPI.createPlaylist({ name, description: descInput.value.trim() });
      if (!res || !res.ok) {
        errEl.textContent = (res && res.error) || 'Erreur lors de la création.';
        errEl.classList.remove('hidden');
        return;
      }
      playlists = res.playlists;
      activePlaylistId = res.playlist.id;
      renderSidebarPlaylists();
      renderPlaylistsView();
      closeModal();
      if (typeof onCreated === 'function') onCreated(res.playlist);
    });
  });
}

function openRenamePlaylistModal(pl) {
  openModal(`Renommer « ${pl.name} »`, (body) => {
    body.innerHTML = `
      <div class="cs-field">
        <label for="modal-pl-name">Nouveau nom</label>
        <input id="modal-pl-name" class="cs-input" type="text" value="${escapeHtml(pl.name)}">
      </div>
      <div class="cs-field">
        <label for="modal-pl-desc">Description</label>
        <input id="modal-pl-desc" class="cs-input" type="text" value="${escapeHtml(pl.description || '')}">
      </div>
      <div class="cs-modal-actions">
        <button id="modal-pl-cancel" class="btn btn-ghost">Annuler</button>
        <button id="modal-pl-submit" class="btn btn-primary">Enregistrer</button>
      </div>
    `;

    const nameInput = body.querySelector('#modal-pl-name');
    const descInput = body.querySelector('#modal-pl-desc');
    nameInput.focus();

    body.querySelector('#modal-pl-cancel').addEventListener('click', closeModal);
    body.querySelector('#modal-pl-submit').addEventListener('click', async () => {
      const cleanName = nameInput.value.trim();
      if (!cleanName) {
        nameInput.focus();
        return;
      }
      try {
        const res = await window.csAPI.renamePlaylist(pl.id, {
          name: cleanName,
          description: descInput.value.trim(),
        });
        if (res && res.ok) {
          playlists = res.playlists;
          renderSidebarPlaylists();
          renderPlaylistsView();
        }
        closeModal();
      } catch (err) {
        console.warn('[Playlist] Erreur renommage:', err);
      }
    });
  });
}

function openAddToPlaylistModal(item) {
  openModal('Enregistrer dans une playlist', (body) => {
    const buildListHtml = () =>
      playlists
        .map((pl) => {
          const checked = (pl.items || []).some((it) => it.id === item.id);
          return `
            <label class="cs-modal-check-row">
              <span class="cs-modal-check-left">
                <input type="checkbox" data-pl-id="${escapeHtml(pl.id)}" ${checked ? 'checked' : ''}>
                <span>${escapeHtml(pl.name)}</span>
              </span>
              <span class="sidebar-pl-count">${(pl.items || []).length}</span>
            </label>
          `;
        })
        .join('');

    body.innerHTML = `
      <div style="font-size: 13px; color: var(--text-secondary);">
        <strong style="color: var(--text-main);">${escapeHtml(item.titre)}</strong>
      </div>
      <div id="modal-pl-checklist" class="cs-modal-checklist">${buildListHtml()}</div>
      <div class="sync-token-row">
        <input id="modal-quick-pl-name" class="cs-input" type="text" placeholder="Créer et ajouter à une nouvelle playlist...">
        <button id="modal-quick-pl-btn" class="btn btn-primary">Créer</button>
      </div>
      <div class="cs-modal-actions">
        <button id="modal-pl-done" class="btn btn-tonal">Fermer</button>
      </div>
    `;

    const bindCheckboxes = () => {
      body.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          const plId = cb.dataset.plId;
          const res = cb.checked
            ? await window.csAPI.addToPlaylist(plId, item)
            : await window.csAPI.removeFromPlaylist(plId, item.id);
          if (res && res.ok) {
            playlists = res.playlists;
            const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
            favoriteIdSet = new Set((favPl ? favPl.items : []).map((it) => it.id));
            updateFavButtonsUI();
            renderSidebarPlaylists();
            if (activeViewId === 'screen-playlists') renderPlaylistsView();
          }
        });
      });
    };

    bindCheckboxes();
    body.querySelector('#modal-pl-done').addEventListener('click', closeModal);
    body.querySelector('#modal-quick-pl-btn').addEventListener('click', async () => {
      const input = body.querySelector('#modal-quick-pl-name');
      const name = input.value.trim();
      if (!name) return;
      const created = await window.csAPI.createPlaylist({ name });
      if (created && created.ok) {
        const added = await window.csAPI.addToPlaylist(created.playlist.id, item);
        playlists = added.ok ? added.playlists : created.playlists;
        input.value = '';
        body.querySelector('#modal-pl-checklist').innerHTML = buildListHtml();
        bindCheckboxes();
        renderSidebarPlaylists();
        if (activeViewId === 'screen-playlists') renderPlaylistsView();
      }
    });
  });
}

function openImportUrlModal(targetPlaylistId) {
  openModal('Ajouter une vidéo ou playlist YouTube', (body) => {
    body.innerHTML = `
      <div class="cs-field">
        <label for="modal-yt-url">Lien YouTube (vidéo, playlist ou ID)</label>
        <input id="modal-yt-url" class="cs-input" type="text" placeholder="https://www.youtube.com/watch?v=... ou /playlist?list=...">
      </div>
      <div id="modal-url-err" class="cs-modal-error hidden"></div>
      <div class="cs-modal-actions">
        <button id="modal-url-cancel" class="btn btn-ghost">Annuler</button>
        <button id="modal-url-submit" class="btn btn-primary">Ajouter</button>
      </div>
    `;

    const input = body.querySelector('#modal-yt-url');
    const errEl = body.querySelector('#modal-url-err');
    const submitBtn = body.querySelector('#modal-url-submit');
    input.focus();

    body.querySelector('#modal-url-cancel').addEventListener('click', closeModal);
    submitBtn.addEventListener('click', async () => {
      const url = input.value.trim();
      if (!url) return;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Récupération...';
      errEl.classList.add('hidden');

      try {
        const res = await window.csAPI.importYouTubeUrl(targetPlaylistId, url);
        if (!res || !res.ok) {
          errEl.textContent = (res && res.error) || 'Impossible de récupérer ce lien.';
          errEl.classList.remove('hidden');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Ajouter';
          return;
        }

        playlists = res.playlists;
        const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
        favoriteIdSet = new Set((favPl ? favPl.items : []).map((it) => it.id));
        updateFavButtonsUI();
        renderSidebarPlaylists();
        renderPlaylistsView();
        closeModal();
      } catch (err) {
        errEl.textContent = (err && err.message) || 'Erreur réseau lors de l’import.';
        errEl.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Ajouter';
      }
    });
  });
}

function openOfflineDownloadUrlModal() {
  if (!ytdlpStatus.installed || !ffmpegStatus.installed) {
    alert("yt-dlp et ffmpeg sont requis pour le MP3. Cliquez d'abord sur « Installer outils MP3 (yt-dlp + ffmpeg) ».");
    return;
  }
  openModal('Télécharger une musique YouTube (sans compte requis)', (body) => {
    body.innerHTML = `
      <div class="cs-field">
        <label for="modal-off-url">Lien vidéo YouTube</label>
        <input id="modal-off-url" class="cs-input" type="text" placeholder="https://www.youtube.com/watch?v=...">
      </div>
      <div id="modal-off-err" class="cs-modal-error hidden"></div>
      <div class="cs-modal-actions">
        <button id="modal-off-cancel" class="btn btn-ghost">Annuler</button>
        <button id="modal-off-submit" class="btn btn-primary">Télécharger en audio</button>
      </div>
    `;

    const input = body.querySelector('#modal-off-url');
    const errEl = body.querySelector('#modal-off-err');
    const submitBtn = body.querySelector('#modal-off-submit');
    input.focus();

    body.querySelector('#modal-off-cancel').addEventListener('click', closeModal);
    submitBtn.addEventListener('click', async () => {
      const url = input.value.trim();
      if (!url) return;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Lancement...';
      errEl.classList.add('hidden');

      try {
        const res = await window.csAPI.downloadOfflineUrl(url);
        if (!res || !res.ok) {
          errEl.textContent = (res && res.error) || 'URL invalide ou impossible à télécharger.';
          errEl.classList.remove('hidden');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Télécharger en audio';
          return;
        }
        closeModal();
      } catch (err) {
        errEl.textContent = (err && err.message) || 'Erreur lors du lancement du téléchargement.';
        errEl.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Télécharger en audio';
      }
    });
  });
}

function renderEqBandsUI() {
  dom.eqEnabled.checked = Boolean(eqConfig.enabled);
  dom.eqPreamp.value = String(eqConfig.preampDb || 0);
  setSliderProgress(dom.eqPreamp, ((Number(eqConfig.preampDb) + 12) / 24) * 100);
  dom.eqPreampVal.textContent = `${Number(eqConfig.preampDb) > 0 ? '+' : ''}${Number(
    eqConfig.preampDb || 0
  ).toFixed(1)} dB`;

  dom.eqBandsGrid.innerHTML = '';
  eqConfig.bands.forEach((band, idx) => {
    const col = document.createElement('div');
    col.className = 'eq-band-col';
    const gainNum = Number(band.gain) || 0;
    const freqNum = Number(band.freq) || 1000;
    const qNum = Number(band.q) || 1.0;

    col.innerHTML = `
      <span class="eq-band-title">${escapeHtml(band.label || `Bande ${idx + 1}`)}</span>
      <span class="eq-band-gain-val" data-gain-label>${gainNum > 0 ? '+' : ''}${gainNum.toFixed(1)} dB</span>
      <input type="range" class="pb-slider eq-gain-slider" min="-12" max="12" step="0.5" value="${gainNum}">
      <div class="eq-band-param">
        <label><span>Type</span></label>
        <select class="eq-band-type">
          <option value="lowshelf" ${band.type === 'lowshelf' ? 'selected' : ''}>Low Shelf</option>
          <option value="peaking" ${band.type === 'peaking' ? 'selected' : ''}>Peak</option>
          <option value="highshelf" ${band.type === 'highshelf' ? 'selected' : ''}>High Shelf</option>
        </select>
      </div>
      <div class="eq-band-param">
        <label><span>Fréq (Hz)</span></label>
        <input type="number" class="eq-band-freq" min="20" max="18000" step="10" value="${freqNum}">
      </div>
      <div class="eq-band-param">
        <label><span>Facteur Q</span></label>
        <input type="number" class="eq-band-q" min="0.3" max="10" step="0.1" value="${qNum}">
      </div>
    `;

    const gainSlider = col.querySelector('.eq-gain-slider');
    const gainLabel = col.querySelector('[data-gain-label]');
    const typeSelect = col.querySelector('.eq-band-type');
    const freqInput = col.querySelector('.eq-band-freq');
    const qInput = col.querySelector('.eq-band-q');

    setSliderProgress(gainSlider, ((gainNum + 12) / 24) * 100);

    gainSlider.addEventListener('input', () => {
      const g = Number(gainSlider.value) || 0;
      eqConfig.bands[idx].gain = g;
      gainLabel.textContent = `${g > 0 ? '+' : ''}${g.toFixed(1)} dB`;
      setSliderProgress(gainSlider, ((g + 12) / 24) * 100);
      saveEqConfig();
      applyEqToPlayers();
    });

    typeSelect.addEventListener('change', () => {
      eqConfig.bands[idx].type = typeSelect.value;
      saveEqConfig();
      applyEqToPlayers();
    });

    freqInput.addEventListener('change', () => {
      const f = Math.max(20, Math.min(18000, Number(freqInput.value) || 1000));
      freqInput.value = String(f);
      eqConfig.bands[idx].freq = f;
      saveEqConfig();
      applyEqToPlayers();
    });

    qInput.addEventListener('change', () => {
      const q = Math.max(0.3, Math.min(10, Number(qInput.value) || 1));
      qInput.value = String(q);
      eqConfig.bands[idx].q = q;
      saveEqConfig();
      applyEqToPlayers();
    });

    dom.eqBandsGrid.appendChild(col);
  });
}

function openEqModal() {
  renderEqBandsUI();
  dom.eqModalBackdrop.classList.remove('hidden');
}

function closeEqModal() {
  dom.eqModalBackdrop.classList.add('hidden');
}

// ========================================================
// VUE 5 : MODE HORS LIGNE (ÉTAPE 4)
// ========================================================
async function refreshOfflineStatus() {
  try {
    const res = await window.csAPI.getOfflineStatus();
    ytdlpStatus = res.ytdlp || { installed: false, version: null };
    ffmpegStatus = res.ffmpeg || { installed: false, version: null };
    offlineItems = Array.isArray(res.items) ? res.items : [];
    offlineStats = res.stats || { count: offlineItems.length, totalBytes: 0 };
    offlineById = new Map(offlineItems.map((it) => [it.id, it]));

    activeDownloads.clear();
    for (const dl of res.activeDownloads || []) {
      activeDownloads.set(dl.id, dl);
    }

    renderOfflineView();
    updateNowPlayingOfflineBtn();
  } catch (err) {
    console.error('[Offline] Erreur statut:', err);
  }
}

function renderOfflineActiveDownloads() {
  const list = Array.from(activeDownloads.values());
  dom.offlineActiveSection.classList.toggle('hidden', list.length === 0);
  dom.offlineActiveList.innerHTML = '';

  list.forEach((dl) => {
    const pct = Math.max(0, Math.min(100, Math.round(dl.percent || 0)));
    const row = document.createElement('div');
    row.className = 'offline-dl-row';
    row.innerHTML = `
      <div class="offline-dl-info">
        <div class="offline-dl-title truncate">${escapeHtml(dl.titre || dl.id)}</div>
        <div class="offline-progress-track">
          <div class="offline-progress-fill" style="width: ${pct}%;"></div>
        </div>
        <div class="offline-dl-meta">${
          dl.status === 'queued'
            ? 'En file d’attente...'
            : dl.status === 'finalizing'
            ? 'Enregistrement des chapitres & miniature...'
            : `${pct}%${dl.sizeText ? ' · ' + escapeHtml(dl.sizeText) : ''}${
                dl.speedText ? ' · ' + escapeHtml(dl.speedText) : ''
              }${dl.etaText ? ' · ETA ' + escapeHtml(dl.etaText) : ''}`
        }</div>
      </div>
      <button class="btn btn-ghost btn-danger-ghost" data-cancel-id="${escapeHtml(dl.id)}">Annuler</button>
    `;
    row.querySelector('[data-cancel-id]').addEventListener('click', async () => {
      await window.csAPI.cancelOfflineDownload(dl.id);
    });
    dom.offlineActiveList.appendChild(row);
  });
}

function renderOfflineView() {
  dom.offlineBadge.textContent = offlineItems.length;
  dom.btnOfflinePlayAll.disabled = offlineItems.length === 0;

  const toolsReady = Boolean(ytdlpStatus.installed && ffmpegStatus.installed);
  if (toolsReady) {
    dom.offlineYtdlpTitle.textContent = `Bibliothèque hors ligne (${offlineItems.length})`;
    dom.offlineYtdlpDesc.textContent = `MP3 haute qualité + métadonnées prêts (${ytdlpStatus.version || 'OK'} + ffmpeg) · ${formatBytes(
      offlineStats.totalBytes
    )} utilisés · Fichiers dans data/Musiques_Hors_Ligne`;
    dom.btnInstallYtDlp.classList.add('hidden');
  } else {
    dom.offlineYtdlpTitle.textContent = `Bibliothèque hors ligne (${offlineItems.length})`;
    dom.offlineYtdlpDesc.textContent =
      'yt-dlp et ffmpeg sont requis pour télécharger en MP3 haute qualité avec pochette, chapitres et métadonnées.';
    dom.btnInstallYtDlp.textContent = 'Installer outils MP3 (yt-dlp + ffmpeg)';
    dom.btnInstallYtDlp.classList.remove('hidden');
  }

  renderOfflineActiveDownloads();

  const q = normalizeText((dom.offlineSearch.value || '').trim());
  let list = offlineItems.filter((it) => {
    if (!q) return true;
    const blob = normalizeText(`${it.titre} ${it.channel} ${(it.genres || []).join(' ')}`);
    return blob.includes(q);
  });

  list = sortItems(list, dom.offlineSort.value || 'recent');
  dom.offlineGrid.innerHTML = '';

  if (list.length === 0) {
    dom.offlineGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 64px 20px; color: var(--text-muted);">
        <p style="font-size: 18px; color: var(--text-main); margin-bottom: 8px;">Aucun contenu hors ligne</p>
        <p style="font-size: 14px;">Cliquez sur l'icône de téléchargement sur une carte dans « Pour vous », « Humeurs » ou « Mes Playlists » pour l'écouter sans internet.</p>
      </div>
    `;
    return;
  }

  list.forEach((item) =>
    dom.offlineGrid.appendChild(
      createMediaCard(item, { allowHide: false, isOfflineView: true, queue: list })
    )
  );
}

async function startOfflineDownload(item) {
  if (!item || !item.id) return;
  if (!ytdlpStatus.installed || !ffmpegStatus.installed) {
    showView('screen-offline');
    alert("yt-dlp et ffmpeg sont requis pour le MP3. Cliquez sur « Installer outils MP3 (yt-dlp + ffmpeg) ».");
    return;
  }
  const res = await window.csAPI.downloadOffline(item);
  if (!res || !res.ok) {
    alert((res && res.error) || 'Impossible de lancer le téléchargement.');
  }
}

async function deleteOfflineItem(itemId) {
  try {
    if (currentItem && currentItem.id === itemId && playerState.mode === 'offline') {
      stopOfflineAudio();
      playerState.playing = false;
      playerState.mode = 'youtube';
      updatePlayPauseUI();
    }
    const res = await window.csAPI.deleteOfflineItem(itemId);
    if (res && res.ok) {
      offlineItems = res.items || [];
      offlineStats = res.stats || { count: offlineItems.length, totalBytes: 0 };
      offlineById = new Map(offlineItems.map((it) => [it.id, it]));
      renderOfflineView();
      if (activeViewId === 'screen-recs') renderFeedGrid();
      updateNowPlayingOfflineBtn();
    }
  } catch (err) {
    console.warn('[Offline] Erreur suppression:', err);
  }
}

// ========================================================
// AUTHENTIFICATION YOUTUBE
// ========================================================
function updateAuthUI() {
  if (isYouTubeLoggedIn) {
    dom.authBtn.classList.add('logged-in');
    const label =
      accountInfo && (accountInfo.accountName || accountInfo.channelHandle)
        ? accountInfo.accountName || accountInfo.channelHandle
        : 'Connecté à YouTube';
    dom.authLabel.textContent = label;
    dom.authBtn.title = 'Compte YouTube actif (cliquer pour se déconnecter)';
  } else {
    dom.authBtn.classList.remove('logged-in');
    dom.authLabel.textContent = 'Se connecter à YouTube';
    dom.authBtn.title = 'Connexion à YouTube pour récupérer vos recommandations et synchroniser votre historique';
  }
}

async function refreshAuthAndAccount() {
  try {
    isYouTubeLoggedIn = await window.csAPI.checkYouTubeLogin();
    if (isYouTubeLoggedIn) {
      accountInfo = await window.csAPI.getAccountInfo();
    } else {
      accountInfo = null;
    }
    updateAuthUI();
    updateGateVisibility(false);
  } catch (err) {
    console.error('[Auth] Erreur vérification:', err);
  }
}

async function handleImportCookies() {
  const result = await window.csAPI.importCookies();
  if (result.success) {
    isYouTubeLoggedIn = Boolean(result.loggedIn);
    await refreshAuthAndAccount();
    if (isYouTubeLoggedIn) {
      loadRecommendations({ forceRefresh: true });
    }
  } else if (result.message && result.message !== 'Aucun fichier sélectionné') {
    alert("Échec de l'import : " + result.message);
  }
}

// ========================================================
// ABONNEMENTS YOUTUBE & PAGE CHAÎNE
// ========================================================
function applySubscribedChannelsList(channels) {
  subscribedChannelIds.clear();
  for (const ch of channels || []) {
    if (ch && ch.channelId) subscribedChannelIds.add(ch.channelId);
  }
  subscriptionsState.channels = Array.isArray(channels) ? channels : [];
  if (dom.subsBadge && !subscriptionsState.loadedOnce) {
    dom.subsBadge.textContent = subscriptionsState.channels.length;
  }
  updateNowPlayingSubscribeBtn();
  updateChannelSubscribeBtn();
}

async function syncSubscribedChannelsBackground() {
  if (!isYouTubeLoggedIn || !window.csAPI.getSubscribedChannels) return;
  try {
    const res = await window.csAPI.getSubscribedChannels();
    if (res && res.ok && Array.isArray(res.channels)) {
      applySubscribedChannelsList(res.channels);
      if (activeViewId === 'screen-subscriptions') {
        renderSubscribedChannelsStrip();
      }
    }
  } catch {
    // Ignorer en tâche de fond
  }
}

function renderSubscribedChannelsStrip() {
  if (!dom.subsChannelsStrip) return;
  const list = subscriptionsState.channels || [];
  dom.subsChannelsCount.textContent = list.length;
  dom.subsChannelsStrip.innerHTML = '';

  if (list.length === 0) {
    dom.subsChannelsSection.classList.add('hidden');
    return;
  }

  dom.subsChannelsSection.classList.remove('hidden');
  list.forEach((ch) => {
    const btn = document.createElement('button');
    btn.className = 'subs-channel-chip';
    btn.title = ch.subscriberCountText ? `${ch.title} (${ch.subscriberCountText})` : ch.title;
    const initial = ((ch.title || 'Y').trim()[0] || 'Y').toUpperCase();
    btn.innerHTML = `
      ${
        ch.avatar
          ? `<img src="${escapeHtml(ch.avatar)}" alt="" loading="lazy">`
          : `<span class="subs-channel-initial">${escapeHtml(initial)}</span>`
      }
      <span class="subs-channel-meta">
        <span class="subs-channel-name truncate">${escapeHtml(ch.title)}</span>
        ${ch.subscriberCountText ? `<span class="subs-channel-count truncate">${escapeHtml(ch.subscriberCountText)}</span>` : ''}
      </span>
    `;
    btn.addEventListener('click', () => openChannelPage(ch.channelId, ch.title, { ...ch, isSubscribed: true }));
    dom.subsChannelsStrip.appendChild(btn);
  });
}

function renderSubscriptionsView() {
  if (!dom.subsGrid) return;
  dom.subsGrid.innerHTML = '';

  if (!isYouTubeLoggedIn || subscriptionsState.sessionExpired) {
    dom.subsChannelsSection.classList.add('hidden');
    dom.subsEmpty.classList.remove('hidden');
    dom.subsEmptyTitle.textContent = subscriptionsState.sessionExpired
      ? 'Session YouTube expirée'
      : 'Connectez-vous à YouTube';
    dom.subsEmptyDesc.textContent = subscriptionsState.sessionExpired
      ? "Tes cookies YouTube ont expiré : clique sur l'extension Firefox/Chrome (Synchroniser maintenant) ou importe tes cookies pour retrouver tes abonnements."
      : 'Connectez votre compte YouTube pour voir les sorties musicales de vos abonnements.';
    dom.subsLoadMoreWrap.classList.add('hidden');
    return;
  }

  renderSubscribedChannelsStrip();

  const allItems = subscriptionsState.items || [];
  const q = (subscriptionsState.searchQuery || '').trim().toLowerCase();
  const items = q
    ? allItems.filter(
        (it) =>
          (it.titre || '').toLowerCase().includes(q) ||
          (it.channel || '').toLowerCase().includes(q)
      )
    : allItems;

  if (dom.subsBadge) dom.subsBadge.textContent = allItems.length;
  dom.subsSubtitle.textContent = subscriptionsState.loading
    ? 'Chargement de vos abonnements YouTube...'
    : subscriptionsState.filterMusic
    ? `${items.length} musiques récentes dans vos abonnements`
    : `${items.length} vidéos récentes dans vos abonnements`;

  if (!subscriptionsState.loading && items.length === 0) {
    dom.subsEmpty.classList.remove('hidden');
    dom.subsEmptyTitle.textContent = 'Aucune vidéo trouvée';
    dom.subsEmptyDesc.textContent = subscriptionsState.filterMusic
      ? 'Aucune sortie musicale récente détectée. Essayez « Toutes les vidéos » ou « Charger plus ».'
      : 'Aucune vidéo récente dans vos abonnements.';
  } else {
    dom.subsEmpty.classList.add('hidden');
    items.forEach((item) => {
      dom.subsGrid.appendChild(createMediaCard(item, { allowHide: true, showMoodTags: false, queue: items }));
    });
  }

  dom.subsLoadMoreWrap.classList.toggle('hidden', !subscriptionsState.hasMore);
}

async function loadSubscriptions({ forceRefresh = false, loadMore = false } = {}) {
  if (!isYouTubeLoggedIn) {
    renderSubscriptionsView();
    return;
  }
  if (subscriptionsState.loading) return;
  subscriptionsState.loading = true;
  if (!loadMore) renderSubscriptionsView();

  try {
    const tasks = [
      window.csAPI.getSubscriptionsFeed({
        forceRefresh,
        loadMore,
        filterMusic: subscriptionsState.filterMusic,
      }),
    ];
    if (!loadMore && (forceRefresh || subscriptionsState.channels.length === 0)) {
      tasks.push(window.csAPI.getSubscribedChannels());
    }

    const [feedRes, channelsRes] = await Promise.all(tasks);
    if (feedRes && feedRes.sessionExpired) {
      subscriptionsState.sessionExpired = true;
      subscriptionsState.items = [];
      subscriptionsState.hasMore = false;
    } else if (feedRes && feedRes.ok) {
      subscriptionsState.sessionExpired = false;
      subscriptionsState.items = feedRes.items || [];
      subscriptionsState.hasMore = Boolean(feedRes.hasMore);
      subscriptionsState.loadedOnce = true;
    }
    if (channelsRes && channelsRes.ok && Array.isArray(channelsRes.channels)) {
      applySubscribedChannelsList(channelsRes.channels);
    }
  } catch (err) {
    console.error('[Abonnements] Erreur chargement:', err);
  } finally {
    subscriptionsState.loading = false;
    renderSubscriptionsView();
  }
}

function updateChannelSubscribeBtn() {
  if (!dom.btnChannelSubscribe) return;
  const ch = channelViewState.channel;
  if (!isYouTubeLoggedIn || !channelViewState.channelId) {
    dom.btnChannelSubscribe.classList.add('hidden');
    return;
  }
  dom.btnChannelSubscribe.classList.remove('hidden');
  const sub =
    ch && typeof ch.isSubscribed === 'boolean'
      ? ch.isSubscribed
      : subscribedChannelIds.has(channelViewState.channelId);
  dom.btnChannelSubscribe.classList.toggle('subscribed', sub);
  dom.channelSubscribeLabel.textContent = sub ? 'Abonné ✓' : "S'abonner";
}

function renderChannelView() {
  const ch = channelViewState.channel || {};
  dom.channelTitle.textContent = ch.title || 'Chaîne YouTube';
  const metaBits = [];
  if (ch.handle) metaBits.push(ch.handle);
  if (ch.subscriberCountText) metaBits.push(ch.subscriberCountText);
  dom.channelMeta.textContent = metaBits.join(' · ');
  dom.channelDesc.textContent = ch.description || '';

  if (ch.avatar) {
    dom.channelAvatar.src = ch.avatar;
    dom.channelAvatar.classList.remove('hidden');
  } else {
    dom.channelAvatar.classList.add('hidden');
  }

  dom.channelBanner.style.backgroundImage = ch.banner ? `url("${ch.banner}")` : '';
  updateChannelSubscribeBtn();

  dom.channelLoading.classList.toggle('hidden', !channelViewState.loading || channelViewState.items.length > 0);
  dom.channelVideosGrid.innerHTML = '';
  (channelViewState.items || []).forEach((item) => {
    dom.channelVideosGrid.appendChild(
      createMediaCard(item, { allowHide: false, showMoodTags: false, queue: channelViewState.items })
    );
  });
  dom.channelLoadMoreWrap.classList.toggle('hidden', !channelViewState.hasMore);
}

let channelRequestSeq = 0;

async function openChannelPage(channelId, fallbackTitle = '', prefill = null) {
  if (!channelId) return;
  const reqId = ++channelRequestSeq;
  channelViewState.channelId = channelId;
  channelViewState.channel = prefill
    ? { ...prefill, channelId }
    : { channelId, title: fallbackTitle || 'Chaîne YouTube' };
  channelViewState.items = [];
  channelViewState.nextToken = null;
  channelViewState.hasMore = false;
  channelViewState.loading = true;

  showView('screen-channel');
  renderChannelView();

  try {
    const res = await window.csAPI.getChannelPage(channelId, {
      channelTitle: fallbackTitle,
      filterMusic: channelViewState.filterMusic,
    });
    if (reqId !== channelRequestSeq || channelViewState.channelId !== channelId) return;
    if (res && res.ok) {
      if (res.channel) channelViewState.channel = res.channel;
      channelViewState.items = res.items || [];
      channelViewState.nextToken = res.nextToken || null;
      channelViewState.hasMore = Boolean(res.hasMore);
    }
  } catch (err) {
    console.error('[Chaîne] Erreur chargement:', err);
  } finally {
    if (reqId === channelRequestSeq) {
      channelViewState.loading = false;
      renderChannelView();
    }
  }
}

async function openChannelPageFromItem(item) {
  if (!item) return;
  let channelId = item.channelId || '';
  if (!channelId && item.id && !isPlaylistItem(item)) {
    try {
      const res = await window.csAPI.getVideoDetails(item.id);
      if (res && res.ok && res.details && res.details.channelId) {
        channelId = res.details.channelId;
        mergeDetailsIntoEverywhere(item.id, { channelId });
      }
    } catch {
      // Ignorer
    }
  }
  if (!channelId) return;
  openChannelPage(channelId, item.channel || '');
}

async function loadMoreChannelVideos() {
  if (channelViewState.loading || !channelViewState.nextToken || !channelViewState.channelId) return;
  channelViewState.loading = true;
  dom.btnChannelLoadMore.disabled = true;
  try {
    const res = await window.csAPI.getChannelPage(channelViewState.channelId, {
      continuationToken: channelViewState.nextToken,
      channelTitle: channelViewState.channel?.title || '',
      filterMusic: channelViewState.filterMusic,
    });
    if (res && res.ok) {
      const seen = new Set(channelViewState.items.map((x) => x.id));
      for (const it of res.items || []) {
        if (!seen.has(it.id)) {
          seen.add(it.id);
          channelViewState.items.push(it);
        }
      }
      channelViewState.nextToken = res.nextToken || null;
      channelViewState.hasMore = Boolean(res.hasMore);
    }
  } finally {
    channelViewState.loading = false;
    dom.btnChannelLoadMore.disabled = false;
    renderChannelView();
  }
}

async function handleToggleSubscription(channelId, currentlySubscribed) {
  if (!channelId || !isYouTubeLoggedIn) return;
  const target = !currentlySubscribed;
  const res = await window.csAPI.setChannelSubscription(channelId, target);
  if (!res || !res.ok) {
    if (res && res.error) alert(res.error);
    return;
  }

  // Synchroniser l'état partout (En cours, Page Chaîne, listes, Set global)
  if (target) subscribedChannelIds.add(channelId);
  else subscribedChannelIds.delete(channelId);

  if (currentItem && currentItem.channelId === channelId) {
    currentItem.isSubscribed = target;
    updateNowPlayingSubscribeBtn();
  }
  if (channelViewState.channel && channelViewState.channelId === channelId) {
    channelViewState.channel.isSubscribed = target;
    updateChannelSubscribeBtn();
  }
  recommendations.forEach((it) => {
    if (it && it.channelId === channelId) it.isSubscribed = target;
  });
  subscriptionsState.loadedOnce = false;
  syncSubscribedChannelsBackground();
}

// ========================================================
// HISTORIQUE D'ÉCOUTE YOUTUBE
// ========================================================
function renderHistoryView() {
  if (!dom.historySections) return;
  dom.historySections.innerHTML = '';

  if (!isYouTubeLoggedIn || historyState.sessionExpired) {
    dom.historyEmpty.classList.remove('hidden');
    dom.historyEmptyTitle.textContent = historyState.sessionExpired
      ? 'Session YouTube expirée'
      : 'Connectez-vous à YouTube';
    dom.historyEmptyDesc.textContent = historyState.sessionExpired
      ? "Tes cookies YouTube ont expiré : clique sur l'extension Firefox/Chrome (Synchroniser maintenant) ou importe tes cookies pour retrouver ton historique."
      : 'Connectez votre compte YouTube pour retrouver votre historique de visionnage.';
    dom.historyLoadMoreWrap.classList.add('hidden');
    return;
  }

  const allItems = historyState.items || [];
  const q = (historyState.searchQuery || '').trim().toLowerCase();
  const items = q
    ? allItems.filter(
        (it) =>
          (it.titre || '').toLowerCase().includes(q) ||
          (it.channel || '').toLowerCase().includes(q)
      )
    : allItems;

  if (dom.historyBadge) dom.historyBadge.textContent = allItems.length;
  dom.historySubtitle.textContent = historyState.loading
    ? 'Chargement de votre historique YouTube...'
    : historyState.filterMusic
    ? `${items.length} musiques dans votre historique`
    : `${items.length} vidéos dans votre historique YouTube`;

  if (!historyState.loading && items.length === 0) {
    dom.historyEmpty.classList.remove('hidden');
    dom.historyEmptyTitle.textContent = q ? 'Aucun résultat' : 'Historique vide';
    dom.historyEmptyDesc.textContent = q
      ? `Aucune vidéo trouvée pour « ${historyState.searchQuery} ».`
      : historyState.filterMusic
      ? 'Aucune musique trouvée dans les entrées récentes. Essayez « Tout (YouTube) » ou « Charger plus ».'
      : 'Aucune vidéo trouvée dans votre historique YouTube.';
  } else {
    dom.historyEmpty.classList.add('hidden');

    // Grouper par date (Aujourd'hui, Hier, ...) exactement comme sur youtube.com/feed/history
    const groups = [];
    const byTitle = new Map();
    for (const it of items) {
      const secTitle = it.historySection || 'Récemment regardées';
      if (!byTitle.has(secTitle)) {
        const g = { title: secTitle, items: [] };
        byTitle.set(secTitle, g);
        groups.push(g);
      }
      byTitle.get(secTitle).items.push(it);
    }

    groups.forEach((group) => {
      const sectionEl = document.createElement('div');
      sectionEl.className = 'history-section-group';
      if (group.title) {
        const h2 = document.createElement('h2');
        h2.className = 'history-section-title';
        const countLabel = group.items.length > 1 ? `${group.items.length} vidéos` : '1 vidéo';
        h2.innerHTML = `<span>${escapeHtml(group.title)}</span><span class="history-section-count">${countLabel}</span>`;
        sectionEl.appendChild(h2);
      }
      const grid = document.createElement('div');
      grid.className = 'grid-mosaic';
      group.items.forEach((item) => {
        grid.appendChild(createMediaCard(item, { allowHide: false, showMoodTags: false, queue: items }));
      });
      sectionEl.appendChild(grid);
      dom.historySections.appendChild(sectionEl);
    });
  }

  dom.historyLoadMoreWrap.classList.toggle('hidden', !historyState.hasMore);
}

async function loadWatchHistory({ forceRefresh = false, loadMore = false } = {}) {
  if (!isYouTubeLoggedIn) {
    renderHistoryView();
    return;
  }
  if (historyState.loading) return;
  historyState.loading = true;
  if (!loadMore) renderHistoryView();

  try {
    const res = await window.csAPI.getWatchHistory({
      forceRefresh,
      loadMore,
      filterMusic: historyState.filterMusic,
    });
    if (res && res.sessionExpired) {
      historyState.sessionExpired = true;
      historyState.items = [];
      historyState.hasMore = false;
    } else if (res && res.ok) {
      historyState.sessionExpired = false;
      historyState.items = res.items || [];
      historyState.hasMore = Boolean(res.hasMore);
      historyState.loadedOnce = true;
    }
  } catch (err) {
    console.error('[Historique] Erreur chargement:', err);
  } finally {
    historyState.loading = false;
    renderHistoryView();
  }
}

// ========================================================
// INITIALISATION & ÉVÉNEMENTS
// ========================================================
window.addEventListener('DOMContentLoaded', async () => {
  updateVolumeIconUI();
  updatePlayPauseUI();
  updateWatchtimeUI();
  setSliderProgress(dom.pbSeek, 0);

  // Playlists internes + Hors ligne en parallèle
  await Promise.all([refreshPlaylists(), refreshOfflineStatus()]);

  // Auth YouTube + recommandations + synchro abonnements en tâche de fond
  await refreshAuthAndAccount();
  if (isYouTubeLoggedIn) {
    loadRecommendations({ forceRefresh: false });
    syncSubscribedChannelsBackground();
  } else {
    renderMoodGrid(true);
  }

  window.csAPI.onYouTubeLoginChanged(async (status) => {
    const wasLogged = isYouTubeLoggedIn;
    isYouTubeLoggedIn = Boolean(status);
    if (isYouTubeLoggedIn) {
      accountInfo = await window.csAPI.getAccountInfo();
      subscriptionsState.sessionExpired = false;
      subscriptionsState.loadedOnce = false;
      historyState.sessionExpired = false;
      historyState.loadedOnce = false;
      syncSubscribedChannelsBackground();
      if (activeViewId === 'screen-subscriptions') loadSubscriptions({ forceRefresh: true });
      if (activeViewId === 'screen-history') loadWatchHistory({ forceRefresh: true });
    } else {
      accountInfo = null;
      recommendations = [];
      subscribedChannelIds.clear();
      subscriptionsState = {
        items: [],
        channels: [],
        loadedOnce: false,
        loading: false,
        hasMore: false,
        filterMusic: true,
        search: '',
        sessionExpired: false,
      };
      historyState = {
        items: [],
        loadedOnce: false,
        loading: false,
        hasMore: false,
        filterMusic: false,
        search: '',
        sessionExpired: false,
      };
      channelViewState = {
        channelId: '',
        channel: null,
        items: [],
        continuationToken: null,
        hasMore: false,
        loading: false,
        filterMusic: false,
        returnView: 'screen-recs',
      };
      renderFeedGrid();
      renderMoodGrid();
      if (activeViewId === 'screen-subscriptions') renderSubscriptionsView();
      if (activeViewId === 'screen-history') renderHistoryView();
      if (currentItem) updateNowPlayingSubscribeBtn();
    }
    updateAuthUI();
    updateGateVisibility(false);
    if (isYouTubeLoggedIn && !wasLogged) {
      loadRecommendations({ forceRefresh: true });
    }
  });

  window.csAPI.onHistoryStatus((status) => {
    if (!status) return;
    if (status.videoId && lastHistoryReport.videoId && status.videoId !== lastHistoryReport.videoId) {
      return; // statut d'une piste précédente
    }
    watchtimeState = {
      verified:
        status.state === 'recorded' ? true : status.state === 'pending' ? null : false,
      state: status.state,
      message: status.message || '',
      docid: status.videoId || '',
    };
    updateWatchtimeUI();
  });

  const refreshActiveGridAfterOfflineChange = () => {
    if (activeViewId === 'screen-recs') renderFeedGrid();
    else if (activeViewId === 'screen-moods') renderMoodGrid();
    else if (activeViewId === 'screen-playlists') renderPlaylistsView();
    else if (activeViewId === 'screen-subscriptions') renderSubscriptionsView();
    else if (activeViewId === 'screen-channel') renderChannelView();
    else if (activeViewId === 'screen-history') renderHistoryView();
  };

  window.csAPI.onOfflineProgress((prog) => {
    if (!prog || !prog.id) return;
    if (prog.status === 'done') {
      activeDownloads.delete(prog.id);
      refreshOfflineStatus().then(() => {
        refreshActiveGridAfterOfflineChange();
      });
    } else if (prog.status === 'error' || prog.status === 'cancelled') {
      activeDownloads.delete(prog.id);
      renderOfflineActiveDownloads();
      if (prog.status === 'error' && prog.error) {
        alert(`Téléchargement échoué : ${prog.error}`);
      }
      refreshActiveGridAfterOfflineChange();
      updateNowPlayingOfflineBtn();
    } else {
      activeDownloads.set(prog.id, prog);
      if (activeViewId === 'screen-offline') {
        renderOfflineActiveDownloads();
      }
      updateNowPlayingOfflineBtn();
    }
  });

  window.csAPI.onYtDlpInstallProgress((prog) => {
    if (!prog) return;
    const toolName = prog.tool || 'outils';
    const pct = prog.percent != null ? `${prog.percent}%` : `${formatBytes(prog.receivedBytes)}`;
    dom.btnInstallYtDlp.textContent = `Installation ${toolName}... ${pct}`;
  });

  // Auth & Cookies & Sync extension
  dom.authBtn.addEventListener('click', async () => {
    if (isYouTubeLoggedIn) {
      if (confirm('Voulez-vous vous déconnecter de votre compte YouTube ?')) {
        await window.csAPI.logoutYouTube();
      }
    } else {
      window.csAPI.loginYouTube();
    }
  });

  dom.btnImportCookies.addEventListener('click', handleImportCookies);
  if (dom.btnGateOffline) {
    dom.btnGateOffline.addEventListener('click', () => {
      refreshOfflineStatus();
      showView('screen-offline');
    });
  }
  dom.btnGateLogin.addEventListener('click', () => window.csAPI.loginYouTube());
  dom.btnGateImport.addEventListener('click', handleImportCookies);

  let syncTutoManuallyToggled = false;
  let syncTutoOpen = true;

  function setSyncTutoOpen(open) {
    syncTutoOpen = Boolean(open);
    if (dom.syncTutoPanel) dom.syncTutoPanel.classList.toggle('hidden', !syncTutoOpen);
    if (dom.btnToggleSyncTuto) {
      dom.btnToggleSyncTuto.textContent = syncTutoOpen ? 'Masquer le tutoriel' : 'Afficher le tutoriel';
    }
  }

  function updateExtensionDetectionUI(detected, browserName = '') {
    if (!dom.extDetectBanner) return;
    dom.extDetectBanner.classList.toggle('detected', Boolean(detected));
    if (dom.extDetectDot) {
      dom.extDetectDot.className = `sync-detect-dot ${detected ? 'ok' : 'waiting'}`;
    }
    if (detected) {
      const label =
        browserName === 'firefox'
          ? 'Firefox'
          : browserName === 'chrome'
          ? 'Chrome / Edge'
          : 'navigateur';
      dom.extDetectTitle.textContent = `Extension détectée (${label})`;
      dom.extDetectSub.textContent =
        "Connectez-vous sur youtube.com ou cliquez sur « Synchroniser maintenant » dans l'extension.";
      if (!syncTutoManuallyToggled) setSyncTutoOpen(false);
    } else {
      dom.extDetectTitle.textContent = 'Aucune extension détectée sur votre navigateur';
      dom.extDetectSub.textContent =
        "Suivez le guide ci-dessous pour installer l'extension en 1 minute et synchroniser vos cookies automatiquement.";
      if (!syncTutoManuallyToggled) setSyncTutoOpen(true);
    }
  }

  if (dom.btnToggleSyncTuto) {
    dom.btnToggleSyncTuto.addEventListener('click', () => {
      syncTutoManuallyToggled = true;
      setSyncTutoOpen(!syncTutoOpen);
    });
  }

  dom.tutoBrowserBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tutoBrowser;
      dom.tutoBrowserBtns.forEach((b) => b.classList.toggle('active', b === btn));
      if (dom.tutoStepsFirefox) dom.tutoStepsFirefox.classList.toggle('hidden', target !== 'firefox');
      if (dom.tutoStepsChrome) dom.tutoStepsChrome.classList.toggle('hidden', target !== 'chrome');
    });
  });

  document.querySelectorAll('.btn-copy-url').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copyText || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copié ✓';
        setTimeout(() => {
          btn.textContent = orig;
        }, 1600);
      } catch {
        // Ignorer
      }
    });
  });

  document.querySelectorAll('.btn-tuto-open-folder').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.csAPI.openExtensionFolder(btn.dataset.browser || 'firefox');
    });
  });

  if (window.csAPI.onExtensionStatusChanged) {
    window.csAPI.onExtensionStatusChanged((st) => {
      if (st && st.detected) {
        updateExtensionDetectionUI(true, st.browser || '');
      }
    });
  }

  try {
    const syncInfo = await window.csAPI.getSyncInfo();
    updateExtensionDetectionUI(
      Boolean(syncInfo && syncInfo.extensionDetected),
      (syncInfo && syncInfo.extensionBrowser) || ''
    );
    if (syncInfo && syncInfo.token && dom.syncTokenDisplay) {
      dom.syncTokenDisplay.textContent = syncInfo.token;
      dom.btnCopySyncToken.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(syncInfo.token);
          const orig = dom.btnCopySyncToken.textContent;
          dom.btnCopySyncToken.textContent = 'Copié ✓';
          setTimeout(() => {
            dom.btnCopySyncToken.textContent = orig;
          }, 1800);
        } catch {
          // Ignorer
        }
      });
    }
  } catch (e) {
    console.warn('[Sync] Jeton indisponible:', e);
  }

  if (dom.btnOpenFirefoxExtFolder) {
    dom.btnOpenFirefoxExtFolder.addEventListener('click', () =>
      window.csAPI.openExtensionFolder('firefox')
    );
  }
  if (dom.btnOpenExtFolder) {
    dom.btnOpenExtFolder.addEventListener('click', () =>
      window.csAPI.openExtensionFolder('chrome')
    );
  }

  // Navigation Sidebar
  dom.navItems.forEach((item) => {
    item.addEventListener('click', () => {
      const target = item.dataset.target;
      if (target === 'screen-subscriptions') {
        if (!subscriptionsState.loadedOnce) loadSubscriptions();
        else renderSubscriptionsView();
      }
      if (target === 'screen-history') {
        loadWatchHistory({ forceRefresh: !historyState.loadedOnce });
      }
      if (target === 'screen-moods') renderMoodGrid();
      if (target === 'screen-playlists') renderPlaylistsView();
      if (target === 'screen-offline') refreshOfflineStatus();
      showView(target);
      renderSidebarPlaylists();
    });
  });

  // Abonnements & Page Chaîne
  if (dom.btnRefreshSubs) {
    dom.btnRefreshSubs.addEventListener('click', () => loadSubscriptions({ forceRefresh: true }));
  }
  if (dom.subsSearch) {
    dom.subsSearch.addEventListener('input', (e) => {
      subscriptionsState.searchQuery = e.target.value;
      renderSubscriptionsView();
    });
  }
  if (dom.btnRefreshHistory) {
    dom.btnRefreshHistory.addEventListener('click', () => loadWatchHistory({ forceRefresh: true }));
  }
  if (dom.historySearch) {
    dom.historySearch.addEventListener('input', (e) => {
      historyState.searchQuery = e.target.value;
      renderHistoryView();
    });
  }
  if (dom.btnHistoryOpenYt) {
    dom.btnHistoryOpenYt.addEventListener('click', () => {
      window.csAPI.openExternal('https://www.youtube.com/feed/history');
    });
  }
  if (dom.btnHistoryLoadMore) {
    dom.btnHistoryLoadMore.addEventListener('click', () => loadWatchHistory({ loadMore: true }));
  }
  dom.historyFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const wantMusic = btn.dataset.historyFilter === 'music';
      if (historyState.filterMusic === wantMusic) return;
      historyState.filterMusic = wantMusic;
      dom.historyFilterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      loadWatchHistory({ forceRefresh: false });
    });
  });
  if (dom.btnSubsLoadMore) {
    dom.btnSubsLoadMore.addEventListener('click', () => loadSubscriptions({ loadMore: true }));
  }
  dom.subsFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const wantMusic = btn.dataset.subsFilter === 'music';
      if (subscriptionsState.filterMusic === wantMusic) return;
      subscriptionsState.filterMusic = wantMusic;
      dom.subsFilterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      loadSubscriptions({ forceRefresh: false });
    });
  });

  if (dom.btnChannelBack) {
    dom.btnChannelBack.addEventListener('click', () => showView(previousViewId || 'screen-recs'));
  }
  if (dom.btnChannelOpenYt) {
    dom.btnChannelOpenYt.addEventListener('click', () => {
      if (channelViewState.channelId) {
        window.csAPI.openExternal(`https://www.youtube.com/channel/${channelViewState.channelId}`);
      }
    });
  }
  if (dom.btnChannelSubscribe) {
    dom.btnChannelSubscribe.addEventListener('click', () => {
      const ch = channelViewState.channel;
      const isSub =
        ch && typeof ch.isSubscribed === 'boolean'
          ? ch.isSubscribed
          : subscribedChannelIds.has(channelViewState.channelId);
      handleToggleSubscription(channelViewState.channelId, isSub);
    });
  }
  if (dom.btnChannelLoadMore) {
    dom.btnChannelLoadMore.addEventListener('click', () => loadMoreChannelVideos());
  }
  dom.channelFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const wantMusic = btn.dataset.channelFilter === 'music';
      if (channelViewState.filterMusic === wantMusic) return;
      channelViewState.filterMusic = wantMusic;
      dom.channelFilterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      if (channelViewState.channelId) {
        openChannelPage(channelViewState.channelId, channelViewState.channel?.title || '', channelViewState.channel);
      }
    });
  });

  if (dom.npChannelCard) {
    dom.npChannelCard.addEventListener('click', () => {
      if (currentItem) openChannelPageFromItem(currentItem);
    });
  }
  if (dom.btnNpSubscribe) {
    dom.btnNpSubscribe.addEventListener('click', () => {
      if (currentItem && currentItem.channelId) {
        const isSub =
          typeof currentItem.isSubscribed === 'boolean'
            ? currentItem.isSubscribed
            : subscribedChannelIds.has(currentItem.channelId);
        handleToggleSubscription(currentItem.channelId, isSub);
      }
    });
  }
  if (dom.btnNpAutoplayMood) {
    updateAutoplayMoodBtn();
    dom.btnNpAutoplayMood.addEventListener('click', () => {
      autoPlaySameMood = !autoPlaySameMood;
      try {
        localStorage.setItem('cs_auto_mood', autoPlaySameMood ? '1' : '0');
      } catch {
        // Ignorer
      }
      updateAutoplayMoodBtn();
    });
  }

  dom.brandLogo.addEventListener('click', () => showView('screen-recs'));
  dom.btnSidebarNewPlaylist.addEventListener('click', () => openCreatePlaylistModal());

  // Topbar & Pour vous & Recherche YouTube
  dom.globalSearch.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    dom.btnClearGlobalSearch.classList.toggle('show', Boolean(searchQuery));
    if (!searchQuery && ytSearchState.active) {
      exitYouTubeSearch();
      return;
    }
    if (!ytSearchState.active && isYouTubeLoggedIn) {
      if (activeViewId !== 'screen-recs') {
        showView('screen-recs');
      }
      renderFeedGrid();
    }
  });

  dom.globalSearch.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runYouTubeSearch(dom.globalSearch.value);
    }
  });

  if (dom.btnSearchYouTube) {
    dom.btnSearchYouTube.addEventListener('click', () => {
      runYouTubeSearch(dom.globalSearch.value);
    });
  }

  if (dom.btnExitYtSearch) {
    dom.btnExitYtSearch.addEventListener('click', () => {
      dom.globalSearch.value = '';
      searchQuery = '';
      dom.btnClearGlobalSearch.classList.remove('show');
      exitYouTubeSearch();
    });
  }

  dom.btnClearGlobalSearch.addEventListener('click', () => {
    dom.globalSearch.value = '';
    searchQuery = '';
    dom.btnClearGlobalSearch.classList.remove('show');
    if (ytSearchState.active) {
      exitYouTubeSearch();
    } else {
      renderFeedGrid();
    }
    dom.globalSearch.focus();
  });

  dom.btnRefreshFeed.addEventListener('click', () => {
    if (!isYouTubeLoggedIn) {
      window.csAPI.loginYouTube();
      return;
    }
    syncSubscribedChannelsBackground();
    if (activeViewId === 'screen-subscriptions') {
      loadSubscriptions({ forceRefresh: true });
    } else if (activeViewId === 'screen-history') {
      loadWatchHistory({ forceRefresh: true });
    } else if (activeViewId === 'screen-channel' && channelViewState.channelId) {
      openChannelPage(channelViewState.channelId, channelViewState.channel?.title || '');
    } else {
      if (ytSearchState.active) {
        ytSearchState.active = false;
        ytSearchState.query = '';
        ytSearchState.items = [];
        dom.globalSearch.value = '';
        searchQuery = '';
        dom.btnClearGlobalSearch.classList.remove('show');
      }
      showView('screen-recs');
      loadRecommendations({ forceRefresh: true });
    }
  });

  dom.btnRetryFeed.addEventListener('click', () => {
    if (ytSearchState.active && ytSearchState.query) {
      runYouTubeSearch(ytSearchState.query);
    } else {
      loadRecommendations({ forceRefresh: true });
    }
  });
  dom.btnLoadMore.addEventListener('click', () => loadRecommendations({ loadMore: true }));
  dom.btnRandomMix.addEventListener('click', () => playRandomItem(currentItem));

  dom.feedKindFilters.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      dom.feedKindFilters.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      btn.classList.add('active');
      activeKindFilter = btn.dataset.kind || 'all';
      renderFeedGrid();
    });
  });

  dom.feedSort.addEventListener('change', renderFeedGrid);
  dom.btnUnhideAll.addEventListener('click', async () => {
    await window.csAPI.unhideAllItems();
    dom.btnUnhideAll.classList.add('hidden');
    loadRecommendations({ forceRefresh: false });
  });

  // Humeurs & Styles (page d'accueil uniquement)
  dom.moodKeywords.addEventListener('input', (e) => {
    moodFilters.keywords = e.target.value;
    dom.btnClearMoodKeywords.classList.toggle('show', Boolean(moodFilters.keywords));
    renderMoodGrid();
  });

  dom.btnClearMoodKeywords.addEventListener('click', () => {
    dom.moodKeywords.value = '';
    moodFilters.keywords = '';
    dom.btnClearMoodKeywords.classList.remove('show');
    renderMoodGrid();
  });

  dom.btnMoodReset.addEventListener('click', resetMoodFilters);
  if (dom.moodSort) {
    dom.moodSort.addEventListener('change', () => renderMoodGrid());
  }

  dom.btnMoodAnalyze.addEventListener('click', async () => {
    const candidates = getAllMoodPool()
      .filter((it) => !isPlaylistItem(it) && !it._detailsLoaded)
      .slice(0, 8)
      .map((it) => it.id);
    if (candidates.length === 0) {
      dom.moodMatchInfo.textContent = 'Toutes les tracklists disponibles ont déjà été analysées.';
      return;
    }
    dom.btnMoodAnalyze.disabled = true;
    dom.btnMoodAnalyze.textContent = 'Analyse...';
    try {
      const res = await window.csAPI.enrichItemsBatch(candidates);
      if (res && res.ok && res.enriched) {
        for (const [id, data] of Object.entries(res.enriched)) {
          mergeDetailsIntoEverywhere(id, {
            _detailsLoaded: true,
            description: data.details.description || '',
            keywords: data.details.keywords || [],
            sommaire: data.details.sommaire || [],
            ...data.mood,
          });
        }
        renderMoodGrid(false);
      }
    } finally {
      dom.btnMoodAnalyze.disabled = false;
      dom.btnMoodAnalyze.textContent = 'Analyser les tracklists';
    }
  });

  // Playlists internes (Étape 3)
  dom.btnCreatePlaylist.addEventListener('click', () => openCreatePlaylistModal());

  dom.btnPlPlayAll.addEventListener('click', () => {
    const activePl = playlists.find((p) => p.id === activePlaylistId);
    if (!activePl || activePl.items.length === 0) return;
    playItem(activePl.items[0], { openNowPlaying: true, queue: activePl.items });
  });

  dom.btnPlShuffle.addEventListener('click', () => {
    const activePl = playlists.find((p) => p.id === activePlaylistId);
    if (!activePl || activePl.items.length === 0) return;
    const shuffled = [...activePl.items].sort(() => Math.random() - 0.5);
    playItem(shuffled[0], { openNowPlaying: true, queue: shuffled });
  });

  dom.btnPlAddUrl.addEventListener('click', () => openImportUrlModal(activePlaylistId));

  dom.btnPlRename.addEventListener('click', () => {
    const activePl = playlists.find((p) => p.id === activePlaylistId);
    if (activePl && !activePl.isSystem) openRenamePlaylistModal(activePl);
  });

  dom.btnPlDelete.addEventListener('click', async () => {
    const activePl = playlists.find((p) => p.id === activePlaylistId);
    if (!activePl || activePl.isSystem) return;
    if (confirm(`Supprimer définitivement la playlist « ${activePl.name} » ?`)) {
      const res = await window.csAPI.deletePlaylist(activePl.id);
      if (res && res.ok) {
        playlists = res.playlists;
        activePlaylistId = FAVORITES_PLAYLIST_ID;
        renderSidebarPlaylists();
        renderPlaylistsView();
      }
    }
  });

  dom.btnExportPlaylists.addEventListener('click', async () => {
    await window.csAPI.exportPlaylists();
  });

  dom.btnImportPlaylists.addEventListener('click', async () => {
    const res = await window.csAPI.importPlaylists();
    if (res && res.ok) {
      playlists = res.playlists;
      const favPl = playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
      favoriteIdSet = new Set((favPl ? favPl.items : []).map((it) => it.id));
      updateFavButtonsUI();
      renderSidebarPlaylists();
      renderPlaylistsView();
    } else if (res && res.error) {
      alert(`Erreur d'import : ${res.error}`);
    }
  });

  // Hors ligne (Étape 4)
  dom.btnInstallYtDlp.addEventListener('click', async () => {
    dom.btnInstallYtDlp.disabled = true;
    dom.btnInstallYtDlp.textContent = 'Téléchargement...';
    try {
      const res = await window.csAPI.installYtDlp();
      if (res && res.ok) {
        await refreshOfflineStatus();
      } else {
        alert(`Erreur installation outils : ${(res && res.error) || 'inconnue'}`);
      }
    } catch (err) {
      alert(`Erreur installation outils : ${(err && err.message) || 'inconnue'}`);
    } finally {
      dom.btnInstallYtDlp.disabled = false;
      dom.btnInstallYtDlp.textContent = 'Installer outils MP3 (yt-dlp + ffmpeg)';
    }
  });

  if (dom.btnOfflineAddUrl) {
    dom.btnOfflineAddUrl.addEventListener('click', openOfflineDownloadUrlModal);
  }
  dom.btnOfflineOpenFolder.addEventListener('click', () => window.csAPI.openOfflineFolder());
  dom.btnOfflinePlayAll.addEventListener('click', () => {
    if (offlineItems.length === 0) return;
    playItem(offlineItems[0], { openNowPlaying: true, forceOffline: true, queue: offlineItems });
  });
  dom.offlineSearch.addEventListener('input', renderOfflineView);
  dom.offlineSort.addEventListener('change', renderOfflineView);

  // Vue En cours
  dom.btnNpEmptyRandom.addEventListener('click', () => playRandomItem(null));
  dom.btnNpEmptyBrowse.addEventListener('click', () => showView('screen-recs'));

  dom.npArtworkStage.addEventListener('click', toggleCurrentPlayback);
  dom.btnNpPlay.addEventListener('click', toggleCurrentPlayback);
  dom.btnNpFav.addEventListener('click', () => {
    if (currentItem) handleToggleFavorite(currentItem);
  });
  dom.btnNpPlaylist.addEventListener('click', () => {
    if (currentItem) openAddToPlaylistModal(currentItem);
  });
  dom.btnNpDownload.addEventListener('click', () => {
    if (!currentItem) return;
    if (offlineById.has(currentItem.id)) {
      if (playerState.mode !== 'offline') {
        playItem(currentItem, {
          openNowPlaying: true,
          forceOffline: true,
          startSeconds: playerState.currentTime || 0,
        });
      }
    } else {
      startOfflineDownload(currentItem);
    }
  });

  const handleMoodOverrideChange = async () => {
    if (!currentItem) return;
    const override = {
      ambiance: dom.npEditAmbiance.value,
      energie: dom.npEditEnergie.value,
      voix: dom.npEditVoix.value,
    };
    const res = await window.csAPI.setMoodOverride(currentItem, override);
    if (res && res.ok && res.mood) {
      mergeDetailsIntoEverywhere(currentItem.id, res.mood);
      updateNowPlayingMetadataOnly();
      if (activeViewId === 'screen-moods') renderMoodGrid(false);
    }
  };

  dom.npEditAmbiance.addEventListener('change', handleMoodOverrideChange);
  dom.npEditEnergie.addEventListener('change', handleMoodOverrideChange);
  dom.npEditVoix.addEventListener('change', handleMoodOverrideChange);

  dom.btnNpToggleVideo.addEventListener('click', () => {
    if (currentItem) setVideoVisible(!isVideoVisible);
  });

  dom.btnNpOpenExternal.addEventListener('click', () => {
    if (currentItem) window.csAPI.openExternal(getYouTubeExternalUrl(currentItem));
  });

  dom.btnNpWatchFallback.addEventListener('click', () => {
    if (!currentItem) return;
    sendYTCommand('pause');
    window.csAPI.openWatchWindow(currentItem.id);
  });

  dom.detailsTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      dom.detailsTabBtns.forEach((b) => b.classList.remove('active'));
      dom.detailsTabContents.forEach((c) => c.classList.remove('active'));
      btn.classList.add('active');
      const tab = document.getElementById(btn.dataset.tab);
      if (tab) tab.classList.add('active');
    });
  });

  // Barre de lecture persistante
  const openNowPlayingView = () => showView('screen-now-playing');
  dom.pbThumbWrap.addEventListener('click', openNowPlayingView);
  dom.pbInfoClick.addEventListener('click', openNowPlayingView);
  dom.btnPbExpand.addEventListener('click', openNowPlayingView);

  dom.btnPbFav.addEventListener('click', () => {
    if (currentItem) handleToggleFavorite(currentItem);
  });
  dom.btnPbPlay.addEventListener('click', toggleCurrentPlayback);
  dom.btnPbPrev.addEventListener('click', prevTrack);
  dom.btnPbNext.addEventListener('click', nextTrack);
  dom.btnPbVideo.addEventListener('click', () => {
    if (currentItem) setVideoVisible(!isVideoVisible);
  });
  dom.btnYtDockClose.addEventListener('click', () => setVideoVisible(false));
  dom.btnPbOpenYt.addEventListener('click', () => {
    if (currentItem) window.csAPI.openExternal(getYouTubeExternalUrl(currentItem));
  });

  // Timeline Seek slider
  dom.pbSeek.addEventListener('pointerdown', () => {
    playerState.isSeeking = true;
  });

  dom.pbSeek.addEventListener('input', () => {
    playerState.isSeeking = true;
    const val = Number(dom.pbSeek.value) || 0;
    setSliderProgress(dom.pbSeek, val / 10);
    const dur = playerState.duration || currentItem?.duree_secondes || 0;
    if (dur > 0) {
      dom.pbTimeCurrent.textContent = formatTime((val / 1000) * dur);
    }
  });

  dom.pbSeek.addEventListener('change', () => {
    const val = Number(dom.pbSeek.value) || 0;
    const dur = playerState.duration || currentItem?.duree_secondes || 0;
    if (dur <= 0) {
      playerState.isSeeking = false;
      return;
    }
    const targetSec = (val / 1000) * dur;
    playerState.currentTime = targetSec;
    if (playerState.mode === 'offline') {
      dom.offlineAudio.currentTime = targetSec;
    } else {
      sendYTCommand('seek', targetSec);
    }
    playerState.isSeeking = false;
    updateActiveTrackUI();
  });

  window.addEventListener('pointerup', () => {
    if (playerState.isSeeking) {
      setTimeout(() => {
        playerState.isSeeking = false;
      }, 120);
    }
  });

  // Volume slider & Mute
  dom.pbVolume.addEventListener('input', () => {
    const vol = Math.max(0, Math.min(100, Number(dom.pbVolume.value) || 0));
    playerState.volume = vol;
    playerState.muted = vol === 0;
    localStorage.setItem('cs_volume', String(vol));
    setSliderProgress(dom.pbVolume, vol);
    if (playerState.mode === 'offline') {
      dom.offlineAudio.volume = vol / 100;
      dom.offlineAudio.muted = vol === 0;
    } else {
      sendYTCommand('volume', vol);
    }
    updateVolumeIconUI();
  });

  dom.btnPbMute.addEventListener('click', () => {
    if (playerState.muted || playerState.volume === 0) {
      if (playerState.volume === 0) {
        playerState.volume = 60;
        localStorage.setItem('cs_volume', '60');
      }
      playerState.muted = false;
      if (playerState.mode === 'offline') {
        dom.offlineAudio.muted = false;
        dom.offlineAudio.volume = playerState.volume / 100;
      } else {
        sendYTCommand('unmute');
        sendYTCommand('volume', playerState.volume);
      }
    } else {
      playerState.muted = true;
      if (playerState.mode === 'offline') {
        dom.offlineAudio.muted = true;
      } else {
        sendYTCommand('mute');
      }
    }
    updateVolumeIconUI();
  });

  // Modales & Égaliseur paramétrique
  dom.btnPbEq.classList.toggle('active', Boolean(eqConfig.enabled));
  dom.btnPbEq.addEventListener('click', openEqModal);
  dom.btnEqClose.addEventListener('click', closeEqModal);
  dom.eqModalBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.eqModalBackdrop) closeEqModal();
  });

  dom.eqEnabled.addEventListener('change', () => {
    eqConfig.enabled = dom.eqEnabled.checked;
    saveEqConfig();
    applyEqToPlayers();
  });

  dom.eqPreamp.addEventListener('input', () => {
    const val = Number(dom.eqPreamp.value) || 0;
    eqConfig.preampDb = val;
    setSliderProgress(dom.eqPreamp, ((val + 12) / 24) * 100);
    dom.eqPreampVal.textContent = `${val > 0 ? '+' : ''}${val.toFixed(1)} dB`;
    saveEqConfig();
    applyEqToPlayers();
  });

  dom.eqPresets.querySelectorAll('.chip-mini').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = EQ_PRESETS[btn.dataset.preset];
      if (!preset) return;
      eqConfig.enabled = true;
      eqConfig.preampDb = preset.preampDb;
      preset.gains.forEach((g, idx) => {
        if (eqConfig.bands[idx]) eqConfig.bands[idx].gain = g;
      });
      saveEqConfig();
      renderEqBandsUI();
      applyEqToPlayers();
    });
  });

  dom.btnEqReset.addEventListener('click', () => {
    eqConfig.preampDb = 0;
    eqConfig.bands = DEFAULT_EQ_BANDS.map((b) => ({ ...b }));
    saveEqConfig();
    renderEqBandsUI();
    applyEqToPlayers();
  });

  dom.btnModalClose.addEventListener('click', closeModal);
  dom.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.modalBackdrop) closeModal();
  });

  // Raccourcis clavier (Espace = Play/Pause, Échap = fermer modales)
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      if (!dom.eqModalBackdrop.classList.contains('hidden')) {
        closeEqModal();
        return;
      }
      if (!dom.modalBackdrop.classList.contains('hidden')) {
        closeModal();
        return;
      }
    }
    if (e.code !== 'Space') return;
    const tag = document.activeElement ? document.activeElement.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
    if (!currentItem) return;
    e.preventDefault();
    toggleCurrentPlayback();
  });

  // Repositionnement dock vidéo
  window.addEventListener('resize', updateVideoDockLayout);
  dom.appMain.addEventListener('scroll', () => {
    if (isVideoVisible && activeViewId === 'screen-now-playing') {
      updateVideoDockLayout();
    }
  });
  if (typeof ResizeObserver !== 'undefined' && dom.npArtworkStage) {
    new ResizeObserver(updateVideoDockLayout).observe(dom.npArtworkStage);
  }
});
