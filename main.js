const { app, BrowserWindow, ipcMain, shell, session, dialog, webFrameMain } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const { filterMusicItems } = require('./src/music-filter');
const youtubeService = require('./src/youtube-service');
const moodClassifier = require('./src/mood-classifier');
const playlistsStore = require('./src/playlists-store');
const offlineManager = require('./src/offline-manager');
const { createHistoryReporter } = require('./src/history-reporter');

// Verrou d'instance unique pour garder une seule app de fond légère
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow = null;
let loginWindow = null;
let watchWindow = null;
let localServer = null;
let localServerPort = 39282;
let pendingContinuations = [];
let sessionKeepAliveTimer = null;

const PORTABLE_BASE_DIR = app.isPackaged
  ? process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'))
  : __dirname;
const RESOURCES_BASE_DIR = app.isPackaged ? process.resourcesPath : __dirname;

function resolveWritableDataDir() {
  const preferred = path.join(PORTABLE_BASE_DIR, 'data');
  if (!app.isPackaged) return preferred;
  try {
    if (!fs.existsSync(preferred)) fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    return path.join(app.getPath('userData'), 'data');
  }
}

const DATA_DIR = resolveWritableDataDir();
const BIN_DIR = path.join(RESOURCES_BASE_DIR, 'bin');
const OFFLINE_DIR = path.join(DATA_DIR, 'offline');
const OFFLINE_MUSICS_DIR = path.join(DATA_DIR, 'Musiques_Hors_Ligne');
const EXTENSION_DIR = path.join(RESOURCES_BASE_DIR, 'browser-extension');
const FIREFOX_EXTENSION_DIR = path.join(RESOURCES_BASE_DIR, 'browser-extension-firefox');
const CACHE_PATH = path.join(DATA_DIR, 'recommendations-cache.json');
const DETAILS_CACHE_PATH = path.join(DATA_DIR, 'details-cache.json');
const FAVORITES_PATH = path.join(DATA_DIR, 'favorites.json');
const PLAYLISTS_PATH = path.join(DATA_DIR, 'playlists.json');
const MOOD_OVERRIDES_PATH = path.join(DATA_DIR, 'mood-overrides.json');
const HIDDEN_PATH = path.join(DATA_DIR, 'hidden-items.json');
const SYNC_TOKEN_PATH = path.join(DATA_DIR, 'sync-token.txt');
const CACHE_TTL_MS = 30 * 60 * 1000;
const KEEP_ALIVE_MS = 20 * 60 * 1000;

const offlineDownloader = offlineManager.createOfflineDownloader({
  offlineDir: OFFLINE_DIR,
  musicsDir: OFFLINE_MUSICS_DIR,
  binDir: BIN_DIR,
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('offline-download-progress', progress);
    }
  },
});

function enrichWithDetailsAndMood(items) {
  const detailsCache = readJsonFile(DETAILS_CACHE_PATH, {});
  const moodOverrides = readJsonFile(MOOD_OVERRIDES_PATH, {});
  const merged = (items || []).map((item) => {
    const cached = detailsCache[item.id];
    if (!cached) return item;
    return {
      ...item,
      description: item.description || cached.description || '',
      keywords: item.keywords || cached.keywords || [],
      sommaire:
        Array.isArray(item.sommaire) && item.sommaire.length > 0
          ? item.sommaire
          : cached.sommaire || [],
      duree_secondes: item.duree_secondes || cached.durationSeconds || 0,
      vues: Math.max(Number(item.vues) || 0, Number(cached.views) || 0),
      channelId: item.channelId || cached.channelId || '',
      channelAvatar: item.channelAvatar || cached.channelAvatar || '',
      subscriberCountText: item.subscriberCountText || cached.subscriberCountText || '',
      isSubscribed:
        typeof item.isSubscribed === 'boolean'
          ? item.isSubscribed
          : typeof cached.isSubscribed === 'boolean'
          ? cached.isSubscribed
          : null,
    };
  });
  return moodClassifier.enrichItemsWithMood(merged, moodOverrides);
}

function getOrCreateSyncToken() {
  ensureDataDir();
  try {
    if (fs.existsSync(SYNC_TOKEN_PATH)) {
      const existing = fs.readFileSync(SYNC_TOKEN_PATH, 'utf-8').trim();
      if (existing.length >= 24) return existing;
    }
  } catch {
    // Régénérer si illisible
  }
  const token = crypto.randomBytes(20).toString('hex');
  try {
    fs.writeFileSync(SYNC_TOKEN_PATH, token, 'utf-8');
  } catch (err) {
    console.error('[Sync] Erreur écriture sync-token.txt:', err.message);
  }
  return token;
}

let syncToken = null;
const appStartedAt = Date.now();
let lastExtensionPing = { at: 0, browser: '', version: '' };

function recordExtensionPing(browserName = '', version = '') {
  const prevDetected = Date.now() - lastExtensionPing.at < 3 * 60 * 1000;
  lastExtensionPing = {
    at: Date.now(),
    browser: browserName || lastExtensionPing.browser || 'navigateur',
    version: version || lastExtensionPing.version || '',
  };
  if (!prevDetected && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('extension-status-changed', {
      detected: true,
      browser: lastExtensionPing.browser,
      version: lastExtensionPing.version,
      at: lastExtensionPing.at,
    });
  }
}

// Autoriser les cookies YouTube/Google dans l'iframe embed (historique YouTube)
// et l'autoplay sans geste utilisateur (enchaînement fluide des pistes)
app.commandLine.appendSwitch(
  'disable-features',
  'ThirdPartyCookiePhaseout,TrackingProtection3pcd,SameSiteByDefaultCookies,CookiesWithoutSameSiteMustBeSecure'
);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const CHROME_USER_AGENT = youtubeService.CHROME_USER_AGENT;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  const tmpPath = `${filePath}.tmp`;
  try {
    ensureDataDir();
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignorer
    }
    console.error(`[Data] Erreur écriture ${path.basename(filePath)}:`, err.message);
    return false;
  }
}

function clearRecommendationsCache() {
  pendingContinuations = [];
  subsCache = { rawItems: [], continuationTokens: [], updatedAt: 0 };
  historyCache = { rawItems: [], continuationTokens: [], updatedAt: 0 };
  youtubeService.resetSessionContext();
  try {
    if (fs.existsSync(CACHE_PATH)) {
      fs.unlinkSync(CACHE_PATH);
    }
  } catch {
    // Ignorer
  }
}

function clearSubscriptionFlagsInDetailsCache() {
  try {
    const cache = readJsonFile(DETAILS_CACHE_PATH, {});
    let changed = false;
    for (const id of Object.keys(cache)) {
      if (cache[id] && typeof cache[id].isSubscribed === 'boolean') {
        delete cache[id].isSubscribed;
        changed = true;
      }
    }
    if (changed) writeJsonFile(DETAILS_CACHE_PATH, cache);
  } catch {
    // Ignorer
  }
}

async function getSessionAccountSignature() {
  try {
    const cookies = await session.defaultSession.cookies.get({ domain: 'youtube.com' });
    const sapisid = (cookies || []).find((c) => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID');
    const loginInfo = (cookies || []).find((c) => c.name === 'LOGIN_INFO');
    return `${sapisid ? sapisid.value : ''}|${loginInfo ? loginInfo.value : ''}`;
  } catch {
    return '';
  }
}

// ========================================================
// SERVEUR HTTP LOCAL (élimine l'origine file://)
// ========================================================
const ALLOWED_STATIC_FILES = new Set(['index.html', 'renderer.js', 'styles.css']);

function isReadableFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function startLocalServer() {
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
  };

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      let reqPath = '/';
      try {
        reqPath = decodeURIComponent(req.url.split('?')[0]);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Requête invalide');
        return;
      }

      // Endpoints API locaux pour l'extension compagnon (uniquement loopback 127.0.0.1)
      if (reqPath.startsWith('/api/')) {
        const corsHeaders = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-CompositeSound-Token',
          'Content-Type': 'application/json; charset=utf-8',
        };

        if (req.method === 'OPTIONS') {
          res.writeHead(204, corsHeaders);
          res.end();
          return;
        }

        if (reqPath === '/api/health' && req.method === 'GET') {
          try {
            const parsedUrl = new URL(req.url, 'http://127.0.0.1');
            const client = parsedUrl.searchParams.get('client') || '';
            const ver = parsedUrl.searchParams.get('v') || '';
            if (client) recordExtensionPing(client, ver);
          } catch {
            // Ignorer
          }
          const loggedIn = await checkLoginStatus();
          res.writeHead(200, corsHeaders);
          res.end(JSON.stringify({ ok: true, app: 'CompositeSound', loggedIn, startedAt: appStartedAt }));
          return;
        }

        if (reqPath === '/api/sync-cookies' && req.method === 'POST') {
          const providedToken = String(req.headers['x-compositesound-token'] || '').trim();
          if (!syncToken || providedToken !== syncToken) {
            res.writeHead(401, corsHeaders);
            res.end(JSON.stringify({ ok: false, error: 'Jeton de synchronisation invalide' }));
            return;
          }

          const chunks = [];
          let totalBytes = 0;
          let aborted = false;

          req.on('error', () => {
            if (aborted) return;
            aborted = true;
            if (!res.headersSent) {
              res.writeHead(400, corsHeaders);
              res.end(JSON.stringify({ ok: false, error: 'Erreur lecture requête' }));
            }
          });

          req.on('data', (chunk) => {
            if (aborted) return;
            totalBytes += chunk.length;
            if (totalBytes > 2 * 1024 * 1024) {
              aborted = true;
              req.destroy();
              if (!res.headersSent) {
                res.writeHead(413, corsHeaders);
                res.end(JSON.stringify({ ok: false, error: 'Payload trop volumineux' }));
              }
              return;
            }
            chunks.push(chunk);
          });

          req.on('end', async () => {
            if (aborted) return;
            try {
              const rawBody = Buffer.concat(chunks).toString('utf-8');
              const payload = JSON.parse(rawBody || '{}');
              const cookies = Array.isArray(payload.cookies) ? payload.cookies : [];
              if (cookies.length === 0) {
                res.writeHead(400, corsHeaders);
                res.end(JSON.stringify({ ok: false, error: 'Aucun cookie reçu' }));
                return;
              }

              const wasLogged = await checkLoginStatus();
              const prevSig = await getSessionAccountSignature();
              recordExtensionPing(lastExtensionPing.browser || 'navigateur', lastExtensionPing.version);
              const imported = await importCookiesList(cookies);
              const isLogged = await checkLoginStatus();
              const nextSig = await getSessionAccountSignature();

              if ((!wasLogged && isLogged) || (wasLogged && !isLogged) || (prevSig && nextSig && prevSig !== nextSig)) {
                clearRecommendationsCache();
                clearSubscriptionFlagsInDetailsCache();
              } else {
                youtubeService.resetSessionContext();
              }

              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('youtube-login-status-changed', isLogged);
              }

              console.log(`[Sync] ${imported} cookies YouTube synchronisés depuis le navigateur`);
              res.writeHead(200, corsHeaders);
              res.end(JSON.stringify({ ok: true, count: imported, loggedIn: isLogged }));
            } catch (err) {
              res.writeHead(400, corsHeaders);
              res.end(JSON.stringify({ ok: false, error: err.message }));
            }
          });
          return;
        }

        res.writeHead(404, corsHeaders);
        res.end(JSON.stringify({ ok: false, error: 'Endpoint inconnu' }));
        return;
      }

      // Route fichiers audio/miniatures hors ligne avec support HTTP Range (206 Partial Content)
      if (reqPath.startsWith('/offline/')) {
        const relPath = reqPath.slice('/offline/'.length);
        const resolvedOffline = path.resolve(path.join(OFFLINE_DIR, relPath));
        if (!resolvedOffline.startsWith(OFFLINE_DIR + path.sep)) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Accès refusé');
          return;
        }
        if (isReadableFile(resolvedOffline)) {
          offlineManager.serveRangeFile(req, res, resolvedOffline);
          return;
        }
        const fileName = path.basename(relPath);
        const resolvedMusic = path.resolve(path.join(OFFLINE_MUSICS_DIR, fileName));
        if (resolvedMusic.startsWith(OFFLINE_MUSICS_DIR + path.sep) && isReadableFile(resolvedMusic)) {
          offlineManager.serveRangeFile(req, res, resolvedMusic);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Fichier introuvable');
        return;
      }

      if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
      const normalizedRel = reqPath.replace(/^\/+/, '');
      if (!ALLOWED_STATIC_FILES.has(normalizedRel)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Accès refusé');
        return;
      }

      const resolved = path.resolve(path.join(__dirname, normalizedRel));
      if (!isReadableFile(resolved)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Fichier introuvable');
        return;
      }

      const ext = path.extname(resolved).toLowerCase();
      const contentType = mimeTypes[ext] || 'application/octet-stream';

      fs.readFile(resolved, (err, data) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Erreur serveur');
          return;
        }
        res.writeHead(200, {
          'Content-Type': contentType,
        });
        res.end(data);
      });
    });

    server.once('error', () => {
      server.once('error', (fallbackErr) => {
        reject(fallbackErr);
      });
      server.listen(0, '127.0.0.1', () => {
        localServerPort = server.address().port;
        console.log(`[CompositeSound] Serveur local de secours sur http://127.0.0.1:${localServerPort}`);
        localServer = server;
        resolve(localServerPort);
      });
    });

    server.listen(localServerPort, '127.0.0.1', () => {
      console.log(`[CompositeSound] Serveur local prêt sur http://127.0.0.1:${localServerPort}`);
      localServer = server;
      resolve(localServerPort);
    });
  });
}

// ========================================================
// INTERCEPTEURS RÉSEAU (Referer embed + Blocage pubs + Watchtime)
// ========================================================
function setupNetworkInterceptors() {
  // Referer Google uniquement sur /embed/ (corrige Erreur 152/153 sans casser InnerTube)
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube.com/embed/*', '*://*.youtube-nocookie.com/embed/*'] },
    (details, callback) => {
      details.requestHeaders['Referer'] = 'https://www.google.com/';
      details.requestHeaders['Origin'] = 'https://www.google.com';
      callback({ cancel: false, requestHeaders: details.requestHeaders });
    }
  );

  // Surrogate uBlock Origin : renvoie immédiatement google_ad_status=1 sans requête réseau
  // (évite les délais anti-adblock de 15-25 s sur /embed/)
  session.defaultSession.webRequest.onBeforeRequest(
    {
      urls: [
        '*://static.doubleclick.net/instream/ad_status.js*',
        '*://*.youtube.com/youtubei/v1/player/ad_break*',
        '*://*.youtube.com/api/stats/ads*',
        '*://*.youtube.com/pcs/activeview*',
        '*://*.youtube.com/get_midroll_info*',
        '*://*.youtube.com/pagead/interaction/*',
      ],
    },
    (details, callback) => {
      if (details.url.includes('ad_status.js')) {
        callback({ redirectURL: 'data:application/javascript,window.google_ad_status=1;' });
        return;
      }
      callback({ cancel: true });
    }
  );

  // NB : l'ancien indicateur basé sur les pings watchtime de l'embed a été retiré :
  // il ne vérifiait que la présence de cookies, alors que YouTube n'inscrit PAS les
  // lectures /embed/ dans l'historique. C'est désormais historyReporter qui s'en charge.
}

// ========================================================
// HISTORIQUE YOUTUBE — reproduit les pings de la page /watch
// ========================================================
const historyReporter = createHistoryReporter({
  fetchTracking: (videoId) => youtubeService.fetchPlaybackTracking(session.defaultSession, videoId),
  sendPing: (url, videoId, tracking) =>
    youtubeService.sendStatsPing(session.defaultSession, url, videoId, tracking || {}),
  isLoggedIn: () => checkLoginStatus(),
  onStatus: (status) => {
    if (status && status.state === 'recorded') {
      historyCache.updatedAt = 0;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('history-status', { ...status, timestamp: Date.now() });
    }
  },
});

ipcMain.on('history-progress', (event, payload) => {
  historyReporter.progress(payload || {});
});

ipcMain.on('history-stop', () => {
  historyReporter.stop();
});

// ========================================================
// SCRIPT ADBLOCK YOUTUBE (injecté dans l'iframe /embed/)
// ========================================================
let cachedYouTubeAdblockScript = null;

function getYouTubeAdblockScript() {
  if (cachedYouTubeAdblockScript === null) {
    try {
      cachedYouTubeAdblockScript = fs.readFileSync(
        path.join(__dirname, 'adblock-youtube.js'),
        'utf-8'
      );
    } catch (err) {
      console.error('[Adblock] Erreur lecture adblock-youtube.js:', err);
      cachedYouTubeAdblockScript = '';
    }
  }
  return cachedYouTubeAdblockScript;
}

ipcMain.on('get-adblock-script', (event) => {
  event.returnValue = getYouTubeAdblockScript();
});

function injectAdblockInFrame(frameProcessId, frameRoutingId) {
  const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
  if (
    frame &&
    frame.url &&
    (frame.url.includes('youtube.com/embed') || frame.url.includes('youtube-nocookie.com/embed'))
  ) {
    const adblockScript = getYouTubeAdblockScript();
    if (adblockScript) {
      frame.executeJavaScript(adblockScript).catch(() => {});
    }
  }
}

// ========================================================
// FENÊTRE PRINCIPALE
// ========================================================
function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1000,
    minHeight: 680,
    backgroundColor: '#09090b',
    title: 'CompositeSound — Lecteur Musical YouTube',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      backgroundThrottling: true,
    },
  });

  mainWindow.webContents.on(
    'did-frame-navigate',
    (event, url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId, frameRoutingId) => {
      if (!isMainFrame) {
        injectAdblockInFrame(frameProcessId, frameRoutingId);
      }
    }
  );

  mainWindow.webContents.on(
    'did-frame-finish-load',
    (event, isMainFrame, frameProcessId, frameRoutingId) => {
      if (!isMainFrame) {
        injectAdblockInFrame(frameProcessId, frameRoutingId);
      }
    }
  );

  mainWindow.loadURL(`http://127.0.0.1:${port}/index.html`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ========================================================
// GESTION DES COOKIES & AUTHENTIFICATION
// ========================================================
const EMBED_3P_COOKIES = new Set([
  'SID',
  'HSID',
  'SSID',
  'APISID',
  'SAPISID',
  'LOGIN_INFO',
  'SIDCC',
  '__Secure-3PSID',
  '__Secure-3PAPISID',
  '__Secure-3PSIDCC',
  '__Secure-3PSIDTS',
]);

function mapSameSiteForElectron(c) {
  const name = String(c.name || '');
  // Les cookies __Secure-1P* et __Host-* doivent rester en 1st-party (Lax/unspecified)
  if (name.startsWith('__Secure-1P') || name.startsWith('__Host-')) {
    if (c.sameSite === 'strict') return 'strict';
    if (c.sameSite === 'no_restriction') return 'lax';
    return 'lax';
  }
  if (EMBED_3P_COOKIES.has(name)) {
    return 'no_restriction';
  }
  if (c.sameSite === 'no_restriction' || c.sameSite === 'lax' || c.sameSite === 'strict') {
    return c.sameSite;
  }
  return 'no_restriction';
}

function buildElectronCookie(c) {
  const cleanDomain = (c.domain || '').replace(/^\./, '');
  const cookie = {
    url: `https://${cleanDomain}${c.path || '/'}`,
    name: c.name,
    value: c.value,
    path: c.path || '/',
    secure: true,
    httpOnly: Boolean(c.httpOnly),
    sameSite: mapSameSiteForElectron(c),
  };
  if (!(c.name && c.name.startsWith('__Host-')) && c.domain) {
    cookie.domain = c.domain;
  }
  if (c.expirationDate) {
    cookie.expirationDate = c.expirationDate;
  }
  return cookie;
}

async function importCookiesList(cookies) {
  let imported = 0;
  for (const c of cookies) {
    if (!c || !c.name || typeof c.value === 'undefined') continue;
    try {
      await session.defaultSession.cookies.set(buildElectronCookie(c));
      imported++;
    } catch {
      // Ignorer cookies protégés
    }
  }
  await normalizeYouTubeCookiesForEmbed();
  return imported;
}

async function normalizeYouTubeCookiesForEmbed() {
  try {
    const allCookies = await session.defaultSession.cookies.get({});
    const targetCookies = allCookies.filter(
      (c) =>
        c.domain &&
        (c.domain.includes('youtube.com') || c.domain.includes('google.com')) &&
        EMBED_3P_COOKIES.has(c.name)
    );
    let updated = 0;
    for (const c of targetCookies) {
      if (c.sameSite !== 'no_restriction' || !c.secure) {
        try {
          await session.defaultSession.cookies.set(buildElectronCookie(c));
          updated++;
        } catch {
          // Ignorer cookies système protégés
        }
      }
    }
    if (updated > 0) {
      console.log(`[Cookies] ${updated} cookies YouTube/Google normalisés (SameSite=no_restriction)`);
    }
  } catch (err) {
    console.warn('[Cookies] Erreur normalisation:', err.message);
  }
}

async function checkLoginStatus() {
  try {
    const cookies = await session.defaultSession.cookies.get({ domain: '.youtube.com' });
    const names = new Set(cookies.map((c) => c.name));
    // Une vraie session YouTube active possède LOGIN_INFO ou SID/SAPISID (pas uniquement __Secure-3PAPISID orphelin)
    return (
      names.has('LOGIN_INFO') ||
      names.has('SID') ||
      names.has('SAPISID') ||
      (names.has('__Secure-1PSID') && names.has('__Secure-1PAPISID'))
    );
  } catch {
    return false;
  }
}

// ========================================================
// IPC HANDLERS — AUTHENTIFICATION
// ========================================================
ipcMain.handle('check-youtube-login', async () => {
  return await checkLoginStatus();
});

ipcMain.handle('get-account-info', async () => {
  return await youtubeService.fetchAccountInfo(session.defaultSession);
});

ipcMain.handle('login-youtube', async () => {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus();
    return;
  }

  let notifiedLogin = false;

  loginWindow = new BrowserWindow({
    width: 680,
    height: 760,
    title: 'Connexion à votre compte YouTube — CompositeSound',
    autoHideMenuBar: true,
    parent: mainWindow,
    modal: true,
    webPreferences: {
      userAgent: CHROME_USER_AGENT,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  loginWindow.loadURL('https://www.youtube.com/', { userAgent: CHROME_USER_AGENT });

  const onNav = async () => {
    const isLogged = await checkLoginStatus();
    if (isLogged && !notifiedLogin) {
      notifiedLogin = true;
      await normalizeYouTubeCookiesForEmbed();
      clearRecommendationsCache();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('youtube-login-status-changed', true);
      }
    }
  };

  loginWindow.webContents.on('did-navigate', () => onNav());
  loginWindow.webContents.on('did-navigate-in-page', () => onNav());

  loginWindow.on('closed', async () => {
    loginWindow = null;
    const isLogged = await checkLoginStatus();
    if (isLogged) {
      await normalizeYouTubeCookiesForEmbed();
      if (!notifiedLogin) clearRecommendationsCache();
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('youtube-login-status-changed', isLogged);
    }
  });
});

ipcMain.handle('logout-youtube', async () => {
  try {
    await historyReporter.stop();
    await session.defaultSession.clearStorageData({
      storages: ['cookies', 'localstorage'],
    });
    clearRecommendationsCache();
    clearSubscriptionFlagsInDetailsCache();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('youtube-login-status-changed', false);
    }
    return true;
  } catch (err) {
    console.error('[Auth] Erreur déconnexion:', err);
    return false;
  }
});

ipcMain.handle('import-cookies', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Importer les cookies YouTube (JSON ou cookies.txt)',
    filters: [{ name: 'Cookies (JSON / TXT)', extensions: ['json', 'txt'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, message: 'Aucun fichier sélectionné' };
  }
  try {
    const fileContent = fs.readFileSync(result.filePaths[0], 'utf-8');
    const cookies = youtubeService.parseCookiesText(fileContent);
    if (!cookies || cookies.length === 0) {
      return { success: false, message: 'Aucun cookie valide trouvé dans ce fichier.' };
    }

    const imported = await importCookiesList(cookies);
    clearRecommendationsCache();
    const isLogged = await checkLoginStatus();

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('youtube-login-status-changed', isLogged);
    }
    return { success: true, count: imported, loggedIn: isLogged };
  } catch (e) {
    console.error('[Cookies] Erreur import:', e);
    return { success: false, message: e.message };
  }
});

// ========================================================
// IPC HANDLERS — RECOMMANDATIONS, DÉTAILS & PLAYLISTS
// ========================================================
ipcMain.handle('get-recommendations', async (event, opts = {}) => {
  const forceRefresh = Boolean(opts && opts.forceRefresh);
  const loadMore = Boolean(opts && opts.loadMore);
  const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));

  const isLogged = await checkLoginStatus();
  if (!isLogged) {
    return {
      ok: false,
      loggedIn: false,
      sessionExpired: false,
      items: [],
      stats: { totalFetched: 0, kept: 0, excluded: 0 },
      hasMore: false,
      fromCache: false,
      updatedAt: null,
    };
  }

  // 1. Lecture cache valide (< 30 min) si ni forceRefresh ni loadMore
  if (!forceRefresh && !loadMore) {
    const cached = readJsonFile(CACHE_PATH, null);
    if (
      cached &&
      Array.isArray(cached.rawItems) &&
      cached.updatedAt &&
      Date.now() - cached.updatedAt < CACHE_TTL_MS
    ) {
      pendingContinuations = Array.isArray(cached.continuationTokens)
        ? cached.continuationTokens
        : [];
      const filtered = filterMusicItems(cached.rawItems, hiddenIds);
      return {
        ok: true,
        loggedIn: true,
        sessionExpired: false,
        items: enrichWithDetailsAndMood(filtered.items),
        stats: filtered.stats,
        hasMore: pendingContinuations.length > 0,
        fromCache: true,
        updatedAt: cached.updatedAt,
        hiddenCount: hiddenIds.size,
      };
    }
  }

  // 2. Pagination ("Charger plus")
  if (loadMore) {
    try {
      const cached = readJsonFile(CACHE_PATH, { rawItems: [], continuationTokens: [] });
      const queue =
        pendingContinuations.length > 0
          ? pendingContinuations
          : Array.isArray(cached.continuationTokens)
          ? cached.continuationTokens
          : [];

      if (queue.length === 0) {
        const filtered = filterMusicItems(cached.rawItems || [], hiddenIds);
        return {
          ok: true,
          loggedIn: true,
          sessionExpired: false,
          items: enrichWithDetailsAndMood(filtered.items),
          stats: filtered.stats,
          hasMore: false,
          fromCache: true,
          updatedAt: cached.updatedAt || Date.now(),
        };
      }

      const nextEntry = queue[0];
      const token = typeof nextEntry === 'string' ? nextEntry : nextEntry.token;
      const fromMusicChip = typeof nextEntry === 'object' ? Boolean(nextEntry.fromMusicChip) : false;

      const res = await youtubeService.fetchHomeRecommendations(session.defaultSession, {
        continuationToken: token,
        fromMusicChip,
      });

      if (!res.loggedIn) {
        return {
          ok: false,
          loggedIn: false,
          sessionExpired: res.sessionExpired,
          items: [],
          stats: { totalFetched: 0, kept: 0, excluded: 0 },
          hasMore: false,
        };
      }

      queue.shift();

      const mergedMap = new Map();
      for (const item of cached.rawItems || []) mergedMap.set(item.id, item);
      for (const item of res.items || []) {
        if (!mergedMap.has(item.id)) mergedMap.set(item.id, item);
      }

      pendingContinuations = [...queue, ...(res.continuationTokens || [])].slice(0, 4);
      const updatedAt = Date.now();
      const rawItems = Array.from(mergedMap.values());

      writeJsonFile(CACHE_PATH, {
        updatedAt,
        rawItems,
        continuationTokens: pendingContinuations,
      });

      const filtered = filterMusicItems(rawItems, hiddenIds);
      return {
        ok: true,
        loggedIn: true,
        sessionExpired: false,
        items: enrichWithDetailsAndMood(filtered.items),
        stats: filtered.stats,
        hasMore: pendingContinuations.length > 0,
        fromCache: false,
        updatedAt,
        hiddenCount: hiddenIds.size,
      };
    } catch (err) {
      console.error('[YouTube] Erreur pagination recommandations:', err.message);
      return { ok: false, loggedIn: true, error: err.message, items: [], hasMore: false };
    }
  }

  // 3. Rafraîchissement complet depuis YouTube
  try {
    const res = await youtubeService.fetchHomeRecommendations(session.defaultSession);
    if (!res.loggedIn) {
      return {
        ok: false,
        loggedIn: false,
        sessionExpired: res.sessionExpired,
        items: [],
        stats: { totalFetched: 0, kept: 0, excluded: 0 },
        hasMore: false,
      };
    }

    pendingContinuations = res.continuationTokens || [];
    const updatedAt = Date.now();
    writeJsonFile(CACHE_PATH, {
      updatedAt,
      rawItems: res.items,
      continuationTokens: pendingContinuations,
    });

    const filtered = filterMusicItems(res.items, hiddenIds);
    return {
      ok: true,
      loggedIn: true,
      sessionExpired: false,
      items: enrichWithDetailsAndMood(filtered.items),
      stats: filtered.stats,
      hasMore: pendingContinuations.length > 0,
      fromCache: false,
      updatedAt,
      hiddenCount: hiddenIds.size,
    };
  } catch (err) {
    console.error('[YouTube] Erreur récupération recommandations:', err.message);
    return {
      ok: false,
      loggedIn: true,
      error: err.message,
      items: [],
      stats: { totalFetched: 0, kept: 0, excluded: 0 },
      hasMore: false,
    };
  }
});

ipcMain.handle('get-video-details', async (event, videoId) => {
  if (!videoId) return { ok: false, details: null };
  const cache = readJsonFile(DETAILS_CACHE_PATH, {});
  const cached = cache[videoId];
  const isLogged = await checkLoginStatus();
  const isFresh =
    cached &&
    cached.cachedAt &&
    Date.now() - cached.cachedAt < 15 * 60 * 1000 &&
    Boolean(cached.channelId) &&
    (!isLogged || typeof cached.isSubscribed === 'boolean');

  if (isFresh) {
    return { ok: true, details: cached };
  }

  try {
    const details = await youtubeService.fetchVideoDetails(session.defaultSession, videoId);
    if (details) {
      const keys = Object.keys(cache);
      if (keys.length >= 200) {
        delete cache[keys[0]];
      }
      cache[videoId] = { ...details, cachedAt: Date.now() };
      writeJsonFile(DETAILS_CACHE_PATH, cache);
    }
    return { ok: true, details };
  } catch (err) {
    console.warn(`[YouTube] Erreur détails vidéo ${videoId}:`, err.message);
    if (cached) return { ok: true, details: cached };
    return { ok: false, details: null, error: err.message };
  }
});

ipcMain.handle('get-playlist-items', async (event, playlistId) => {
  if (!playlistId) return { ok: false, tracks: [] };
  try {
    const tracks = await youtubeService.fetchPlaylistItems(session.defaultSession, playlistId);
    return { ok: true, tracks };
  } catch (err) {
    console.warn(`[YouTube] Erreur lecture playlist ${playlistId}:`, err.message);
    return { ok: false, tracks: [], error: err.message };
  }
});

ipcMain.handle('search-youtube', async (event, query) => {
  const clean = String(query || '').trim();
  if (!clean) return { ok: true, items: [], stats: { totalFetched: 0, kept: 0, excluded: 0 } };
  try {
    const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));
    const res = await youtubeService.searchYouTubeMusic(session.defaultSession, clean);
    const filtered = filterMusicItems(res.items || [], hiddenIds);
    return {
      ok: true,
      items: enrichWithDetailsAndMood(filtered.items),
      stats: filtered.stats,
    };
  } catch (err) {
    console.warn('[YouTube] Erreur recherche:', err.message);
    return { ok: false, items: [], error: err.message };
  }
});

ipcMain.handle('get-video-comments', async (event, videoId) => {
  if (!videoId) return { ok: false, comments: [] };
  try {
    const comments = await youtubeService.fetchVideoComments(session.defaultSession, videoId);
    return { ok: true, comments };
  } catch (err) {
    console.warn(`[YouTube] Erreur commentaires ${videoId}:`, err.message);
    return { ok: false, comments: [], error: err.message };
  }
});

// ========================================================
// IPC HANDLERS — ABONNEMENTS, CHAÎNES & AUTO-PLAY MÊME MOOD
// ========================================================
let subsCache = { rawItems: [], continuationTokens: [], updatedAt: 0 };
let historyCache = { rawItems: [], continuationTokens: [], updatedAt: 0 };

ipcMain.handle('get-watch-history', async (event, opts = {}) => {
  const forceRefresh = Boolean(opts && opts.forceRefresh);
  const loadMore = Boolean(opts && opts.loadMore);
  const filterMusic = opts && typeof opts.filterMusic === 'boolean' ? opts.filterMusic : false;
  const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));

  const isLogged = await checkLoginStatus();
  if (!isLogged) {
    return { ok: false, loggedIn: false, items: [], hasMore: false };
  }

  const formatResult = (rawItems, hasMore) => {
    let base;
    if (filterMusic) {
      base = filterMusicItems(rawItems, hiddenIds);
    } else {
      const keptItems = rawItems.filter((it) => it && it.id && !hiddenIds.has(it.id));
      base = {
        items: keptItems,
        stats: {
          totalFetched: rawItems.length,
          kept: keptItems.length,
          excluded: Math.max(0, rawItems.length - keptItems.length),
        },
      };
    }
    return {
      ok: true,
      loggedIn: true,
      items: enrichWithDetailsAndMood(base.items),
      stats: base.stats,
      hasMore,
    };
  };

  try {
    if (loadMore) {
      const next = historyCache.continuationTokens[0];
      const token = typeof next === 'string' ? next : next && next.token;
      if (!token) return formatResult(historyCache.rawItems, false);

      const res = await youtubeService.fetchWatchHistory(session.defaultSession, {
        continuationToken: token,
      });
      if (!res.loggedIn) {
        return {
          ok: false,
          loggedIn: false,
          sessionExpired: Boolean(res.sessionExpired),
          items: [],
          hasMore: false,
        };
      }
      historyCache.continuationTokens.shift();
      const merged = new Map();
      for (const it of historyCache.rawItems) merged.set(it.id, it);
      for (const it of res.items || []) {
        if (!merged.has(it.id)) merged.set(it.id, it);
      }
      historyCache.rawItems = Array.from(merged.values());
      historyCache.continuationTokens = [
        ...historyCache.continuationTokens,
        ...(res.continuationTokens || []),
      ].slice(0, 4);
      historyCache.updatedAt = Date.now();
      return formatResult(historyCache.rawItems, historyCache.continuationTokens.length > 0);
    }

    if (
      !forceRefresh &&
      historyCache.rawItems.length > 0 &&
      Date.now() - historyCache.updatedAt < 5 * 60 * 1000
    ) {
      return formatResult(historyCache.rawItems, historyCache.continuationTokens.length > 0);
    }

    const res = await youtubeService.fetchWatchHistory(session.defaultSession);
    if (!res.loggedIn) {
      return {
        ok: false,
        loggedIn: false,
        sessionExpired: Boolean(res.sessionExpired),
        items: [],
        hasMore: false,
      };
    }
    historyCache = {
      rawItems: res.items || [],
      continuationTokens: (res.continuationTokens || []).slice(0, 4),
      updatedAt: Date.now(),
    };
    return formatResult(historyCache.rawItems, historyCache.continuationTokens.length > 0);
  } catch (err) {
    console.warn('[YouTube] Erreur historique:', err.message);
    return { ok: false, loggedIn: true, items: [], hasMore: false, error: err.message };
  }
});

ipcMain.handle('get-subscriptions-feed', async (event, opts = {}) => {
  const forceRefresh = Boolean(opts && opts.forceRefresh);
  const loadMore = Boolean(opts && opts.loadMore);
  const filterMusic = opts && typeof opts.filterMusic === 'boolean' ? opts.filterMusic : true;
  const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));

  const isLogged = await checkLoginStatus();
  if (!isLogged) {
    return { ok: false, loggedIn: false, items: [], hasMore: false };
  }

  const formatResult = (rawItems, hasMore) => {
    let base;
    if (filterMusic) {
      base = filterMusicItems(rawItems, hiddenIds);
    } else {
      const keptItems = rawItems.filter((it) => it && it.id && !it.isShort && !hiddenIds.has(it.id));
      base = {
        items: keptItems,
        stats: {
          totalFetched: rawItems.length,
          kept: keptItems.length,
          excluded: Math.max(0, rawItems.length - keptItems.length),
        },
      };
    }
    return {
      ok: true,
      loggedIn: true,
      items: enrichWithDetailsAndMood(base.items),
      stats: base.stats,
      hasMore,
    };
  };

  try {
    if (loadMore) {
      const next = subsCache.continuationTokens[0];
      const token = typeof next === 'string' ? next : next && next.token;
      if (!token) return formatResult(subsCache.rawItems, false);

      const res = await youtubeService.fetchSubscriptionsFeed(session.defaultSession, {
        continuationToken: token,
      });
      if (!res.loggedIn) {
        return {
          ok: false,
          loggedIn: false,
          sessionExpired: Boolean(res.sessionExpired),
          items: [],
          hasMore: false,
        };
      }
      subsCache.continuationTokens.shift();
      const merged = new Map();
      for (const it of subsCache.rawItems) merged.set(it.id, it);
      for (const it of res.items || []) {
        if (!merged.has(it.id)) merged.set(it.id, it);
      }
      subsCache.rawItems = Array.from(merged.values());
      subsCache.continuationTokens = [
        ...subsCache.continuationTokens,
        ...(res.continuationTokens || []),
      ].slice(0, 4);
      subsCache.updatedAt = Date.now();
      return formatResult(subsCache.rawItems, subsCache.continuationTokens.length > 0);
    }

    if (!forceRefresh && subsCache.rawItems.length > 0 && Date.now() - subsCache.updatedAt < 10 * 60 * 1000) {
      return formatResult(subsCache.rawItems, subsCache.continuationTokens.length > 0);
    }

    const res = await youtubeService.fetchSubscriptionsFeed(session.defaultSession);
    if (!res.loggedIn) {
      return {
        ok: false,
        loggedIn: false,
        sessionExpired: Boolean(res.sessionExpired),
        items: [],
        hasMore: false,
      };
    }
    subsCache = {
      rawItems: res.items || [],
      continuationTokens: (res.continuationTokens || []).slice(0, 4),
      updatedAt: Date.now(),
    };
    return formatResult(subsCache.rawItems, subsCache.continuationTokens.length > 0);
  } catch (err) {
    console.warn('[YouTube] Erreur flux abonnements:', err.message);
    return { ok: false, loggedIn: true, items: [], hasMore: false, error: err.message };
  }
});

ipcMain.handle('get-subscribed-channels', async () => {
  try {
    const res = await youtubeService.fetchSubscribedChannels(session.defaultSession);
    return { ok: true, ...res };
  } catch (err) {
    console.warn('[YouTube] Erreur liste chaînes abonnées:', err.message);
    return { ok: false, loggedIn: true, channels: [], error: err.message };
  }
});

ipcMain.handle('get-channel-page', async (event, channelId, opts = {}) => {
  if (!channelId) return { ok: false, channel: null, items: [], hasMore: false };
  const filterMusic = opts && typeof opts.filterMusic === 'boolean' ? opts.filterMusic : false;
  const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));
  try {
    const res = await youtubeService.fetchChannelPage(session.defaultSession, channelId, {
      continuationToken: opts && opts.continuationToken,
      channelTitle: opts && opts.channelTitle,
    });
    const rawItems = res.items || [];
    const list = filterMusic
      ? filterMusicItems(rawItems, hiddenIds).items
      : rawItems.filter((it) => it && it.id && !it.isShort && !hiddenIds.has(it.id));
    const nextToken =
      res.continuationTokens && res.continuationTokens.length > 0
        ? typeof res.continuationTokens[0] === 'string'
          ? res.continuationTokens[0]
          : res.continuationTokens[0].token
        : null;
    return {
      ok: true,
      channel: res.channel,
      items: enrichWithDetailsAndMood(list),
      nextToken,
      hasMore: Boolean(nextToken),
    };
  } catch (err) {
    console.warn(`[YouTube] Erreur page chaîne ${channelId}:`, err.message);
    return { ok: false, channel: null, items: [], hasMore: false, error: err.message };
  }
});

ipcMain.handle('set-channel-subscription', async (event, channelId, subscribe) => {
  try {
    const res = await youtubeService.setChannelSubscription(
      session.defaultSession,
      channelId,
      Boolean(subscribe)
    );
    if (res.ok) {
      // Mettre à jour l'état d'abonnement dans le cache détails pour toutes les vidéos de cette chaîne
      const cache = readJsonFile(DETAILS_CACHE_PATH, {});
      let dirty = false;
      for (const entry of Object.values(cache)) {
        if (entry && entry.channelId === channelId) {
          entry.isSubscribed = Boolean(subscribe);
          dirty = true;
        }
      }
      if (dirty) writeJsonFile(DETAILS_CACHE_PATH, cache);
      subsCache.updatedAt = 0; // Invalider le cache abonnements
    }
    return res;
  } catch (err) {
    console.warn(`[YouTube] Erreur abonnement ${channelId}:`, err.message);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('get-next-same-mood-track', async (event, payload = {}) => {
  const { currentItem, recentIds = [] } = payload || {};
  const hiddenIds = new Set(readJsonFile(HIDDEN_PATH, []));

  let rawItems = [];
  let refreshed = false;
  let updatedAt = Date.now();
  let hasMore = false;

  const cached = readJsonFile(CACHE_PATH, null);
  const cacheFresh =
    cached &&
    Array.isArray(cached.rawItems) &&
    cached.rawItems.length > 0 &&
    cached.updatedAt &&
    Date.now() - cached.updatedAt < CACHE_TTL_MS;

  if (cacheFresh) {
    rawItems = cached.rawItems;
    updatedAt = cached.updatedAt;
    hasMore = pendingContinuations.length > 0;
  } else {
    try {
      const isLogged = await checkLoginStatus();
      if (isLogged) {
        const res = await youtubeService.fetchHomeRecommendations(session.defaultSession);
        if (res && res.loggedIn && Array.isArray(res.items) && res.items.length > 0) {
          pendingContinuations = res.continuationTokens || [];
          updatedAt = Date.now();
          rawItems = res.items;
          hasMore = pendingContinuations.length > 0;
          refreshed = true;
          writeJsonFile(CACHE_PATH, {
            updatedAt,
            rawItems,
            continuationTokens: pendingContinuations,
          });
        }
      }
    } catch (err) {
      console.warn('[AutoPlay] Rafraîchissement recos échoué, repli cache:', err.message);
    }
  }

  if (rawItems.length === 0) {
    rawItems = (cached && Array.isArray(cached.rawItems) && cached.rawItems) || [];
    updatedAt = (cached && cached.updatedAt) || Date.now();
    hasMore = pendingContinuations.length > 0;
  }

  const filtered = filterMusicItems(rawItems, hiddenIds);
  const enriched = enrichWithDetailsAndMood(filtered.items);
  const nextItem = moodClassifier.pickNextSameMoodItem(currentItem, enriched, recentIds);

  return {
    ok: Boolean(nextItem),
    refreshed,
    nextItem,
    recommendations: enriched,
    stats: filtered.stats,
    hasMore,
    updatedAt,
  };
});

// ========================================================
// IPC HANDLERS — FAVORIS, PLAYLISTS INTERNES, MOOD & HORS LIGNE
// ========================================================
ipcMain.handle('get-favorites', async () => {
  const store = playlistsStore.loadPlaylistsData(PLAYLISTS_PATH, FAVORITES_PATH);
  const fav = store.playlists.find((p) => p.id === playlistsStore.FAVORITES_PLAYLIST_ID);
  return fav ? fav.items : [];
});

ipcMain.handle('toggle-favorite', async (event, item) => {
  if (!item || !item.id) return { success: false };
  const result = playlistsStore.toggleFavoriteItem(PLAYLISTS_PATH, item, FAVORITES_PATH);
  return { success: true, ...result };
});

// Mood (Étape 2)
ipcMain.handle('get-mood-overrides', async () => {
  return readJsonFile(MOOD_OVERRIDES_PATH, {});
});

ipcMain.handle('set-mood-override', async (event, item, override) => {
  if (!item || !item.id) return { ok: false };
  const overrides = readJsonFile(MOOD_OVERRIDES_PATH, {});
  if (!override) {
    delete overrides[item.id];
  } else {
    overrides[item.id] = override;
  }
  writeJsonFile(MOOD_OVERRIDES_PATH, overrides);
  const mood = moodClassifier.analyzeMood(item, overrides[item.id] || null);
  return { ok: true, mood };
});

ipcMain.handle('enrich-items-batch', async (event, videoIds = []) => {
  const cache = readJsonFile(DETAILS_CACHE_PATH, {});
  const overrides = readJsonFile(MOOD_OVERRIDES_PATH, {});
  const toFetch = (videoIds || [])
    .filter((id) => id && !/^(PL|RD|OLAK5uy_)/.test(id) && !cache[id])
    .slice(0, 8);

  const enriched = {};
  for (const id of toFetch) {
    try {
      const details = await youtubeService.fetchVideoDetails(session.defaultSession, id);
      if (details) {
        const keys = Object.keys(cache);
        if (keys.length >= 200) delete cache[keys[0]];
        cache[id] = { ...details, cachedAt: Date.now() };
        enriched[id] = {
          details,
          mood: moodClassifier.analyzeMood(
            {
              id,
              titre: details.title,
              channel: details.author,
              description: details.description,
              keywords: details.keywords,
              sommaire: details.sommaire,
              duree_secondes: details.durationSeconds,
            },
            overrides[id] || null
          ),
        };
      }
    } catch {
      // Ignorer vidéo individuelle en erreur
    }
  }
  if (Object.keys(enriched).length > 0) {
    writeJsonFile(DETAILS_CACHE_PATH, cache);
  }
  return { ok: true, enriched };
});

// Playlists internes (Étape 3)
ipcMain.handle('get-playlists', async () => {
  const store = playlistsStore.loadPlaylistsData(PLAYLISTS_PATH, FAVORITES_PATH);
  return store.playlists;
});

ipcMain.handle('create-playlist', async (event, payload) => {
  try {
    const res = playlistsStore.createPlaylist(PLAYLISTS_PATH, payload || {});
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('rename-playlist', async (event, playlistId, payload) => {
  try {
    const res = playlistsStore.renamePlaylist(PLAYLISTS_PATH, playlistId, payload || {});
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('delete-playlist', async (event, playlistId) => {
  try {
    const res = playlistsStore.deletePlaylist(PLAYLISTS_PATH, playlistId);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('add-to-playlist', async (event, playlistId, item) => {
  try {
    const enriched = enrichWithDetailsAndMood([item])[0];
    const res = playlistsStore.addItemToPlaylist(PLAYLISTS_PATH, playlistId, enriched);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('remove-from-playlist', async (event, playlistId, itemId) => {
  try {
    const res = playlistsStore.removeItemFromPlaylist(PLAYLISTS_PATH, playlistId, itemId);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('move-playlist-item', async (event, playlistId, itemId, direction) => {
  try {
    const res = playlistsStore.moveItemInPlaylist(PLAYLISTS_PATH, playlistId, itemId, direction);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('import-youtube-url', async (event, playlistId, rawUrl) => {
  const parsed = playlistsStore.parseYouTubeUrl(rawUrl);
  if (!parsed) {
    return { ok: false, error: 'URL ou identifiant YouTube non reconnu.' };
  }

  try {
    let item;
    if (parsed.type === 'playlist') {
      const tracks = await youtubeService.fetchPlaylistItems(session.defaultSession, parsed.id);
      let title = `Playlist YouTube (${parsed.id})`;
      let author = 'YouTube';
      let thumbnail = '';
      try {
        const oembed = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(
            `https://www.youtube.com/playlist?list=${parsed.id}`
          )}&format=json`
        );
        if (oembed.ok) {
          const meta = await oembed.json();
          if (meta.title) title = meta.title;
          if (meta.author_name) author = meta.author_name;
          if (meta.thumbnail_url) thumbnail = meta.thumbnail_url;
        }
      } catch {
        // Ignorer oEmbed si indisponible
      }
      const firstVid = tracks[0]?.videoId || null;
      item = {
        id: parsed.id,
        type: 'playlist',
        seedVideoId: firstVid,
        titre: title,
        channel: author,
        thumbnail: thumbnail || (firstVid ? `https://i.ytimg.com/vi/${firstVid}/hqdefault.jpg` : ''),
        contentKind: 'yt-playlist',
        sommaire: tracks,
      };
    } else {
      const details = await youtubeService.fetchVideoDetails(session.defaultSession, parsed.id);
      let titre = (details && details.title) || '';
      let channel = (details && details.author) || '';
      if (!titre) {
        try {
          const oembed = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(
              `https://www.youtube.com/watch?v=${parsed.id}`
            )}&format=json`
          );
          if (oembed.ok) {
            const meta = await oembed.json();
            if (meta.title) titre = meta.title;
            if (meta.author_name) channel = meta.author_name;
          }
        } catch {
          // Ignorer
        }
      }
      item = {
        id: parsed.id,
        type: 'video',
        titre: titre || `Vidéo YouTube (${parsed.id})`,
        channel: channel || 'YouTube',
        thumbnail:
          (details && details.thumbnail) ||
          `https://i.ytimg.com/vi/${parsed.id}/hqdefault.jpg`,
        duree_secondes: (details && details.durationSeconds) || 0,
        vues: (details && details.views) || 0,
        description: (details && details.description) || '',
        keywords: (details && details.keywords) || [],
        sommaire: (details && details.sommaire) || [],
        contentKind:
          details && details.durationSeconds >= 720
            ? 'playlist-video'
            : details && details.sommaire && details.sommaire.length >= 4
            ? 'playlist-video'
            : 'track',
      };
    }

    const enriched = enrichWithDetailsAndMood([item])[0];
    const res = playlistsStore.addItemToPlaylist(PLAYLISTS_PATH, playlistId, enriched);
    return { ok: true, item: enriched, ...res };
  } catch (err) {
    return { ok: false, error: err.message || 'Impossible de récupérer les infos YouTube.' };
  }
});

ipcMain.handle('export-playlists', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Exporter vos playlists CompositeSound',
    defaultPath: 'compositesound-playlists.json',
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    const content = playlistsStore.exportPlaylistsJson(PLAYLISTS_PATH);
    fs.writeFileSync(result.filePath, content, 'utf-8');
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('import-playlists', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Importer des playlists CompositeSound (JSON)',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: false, canceled: true };
  }
  try {
    const raw = fs.readFileSync(result.filePaths[0], 'utf-8');
    const res = playlistsStore.importPlaylistsJson(PLAYLISTS_PATH, raw);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Hors ligne (Étape 4)
ipcMain.handle('offline-status', async () => {
  const [ytdlp, ffmpeg] = await Promise.all([
    offlineManager.checkYtDlpStatus(BIN_DIR),
    offlineManager.checkFfmpegStatus(BIN_DIR),
  ]);
  const items = offlineManager.getOfflineItems(OFFLINE_DIR, OFFLINE_MUSICS_DIR);
  const stats = offlineManager.getOfflineStats(OFFLINE_DIR, OFFLINE_MUSICS_DIR);
  const activeDownloads = offlineDownloader.getActiveDownloads();
  return { ytdlp, ffmpeg, items, stats, activeDownloads, musicsDir: OFFLINE_MUSICS_DIR };
});

ipcMain.handle('offline-install-ytdlp', async () => {
  try {
    let ytdlp = await offlineManager.checkYtDlpStatus(BIN_DIR);
    if (!ytdlp.installed) {
      ytdlp = await offlineManager.installYtDlp(BIN_DIR, (prog) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('offline-ytdlp-progress', { tool: 'yt-dlp', ...prog });
        }
      });
    }
    let ffmpeg = await offlineManager.checkFfmpegStatus(BIN_DIR);
    if (!ffmpeg.installed) {
      ffmpeg = await offlineManager.installFfmpeg(BIN_DIR, (prog) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('offline-ytdlp-progress', prog);
        }
      });
    }
    return { ok: true, ytdlp, ffmpeg };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('offline-download', async (event, item) => {
  try {
    const res = offlineDownloader.enqueueDownload(item);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('offline-download-url', async (event, rawUrl) => {
  const parsed = playlistsStore.parseYouTubeUrl(rawUrl);
  if (!parsed || parsed.type !== 'video') {
    return {
      ok: false,
      error: 'Entrez une URL de vidéo YouTube valide (ex: https://www.youtube.com/watch?v=...).',
    };
  }
  try {
    let titre = `Vidéo YouTube (${parsed.id})`;
    let channel = '';
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${parsed.id}`
        )}&format=json`
      );
      if (oembed.ok) {
        const meta = await oembed.json();
        if (meta.title) titre = meta.title;
        if (meta.author_name) channel = meta.author_name;
      }
    } catch {
      // yt-dlp récupérera le titre depuis info.json
    }
    const item = {
      id: parsed.id,
      type: 'video',
      titre,
      channel,
      thumbnail: `https://i.ytimg.com/vi/${parsed.id}/hqdefault.jpg`,
    };
    const res = offlineDownloader.enqueueDownload(item);
    return { ok: true, item, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('offline-cancel', async (event, itemId) => {
  offlineDownloader.cancelDownload(itemId);
  return { ok: true };
});

ipcMain.handle('offline-delete', async (event, itemId) => {
  const res = offlineManager.deleteOfflineItem(OFFLINE_DIR, itemId, OFFLINE_MUSICS_DIR);
  return { ok: true, ...res };
});

ipcMain.handle('offline-open-folder', async () => {
  ensureDataDir();
  if (!fs.existsSync(OFFLINE_MUSICS_DIR)) fs.mkdirSync(OFFLINE_MUSICS_DIR, { recursive: true });
  await shell.openPath(OFFLINE_MUSICS_DIR);
});

ipcMain.handle('hide-item', async (event, itemId) => {
  if (!itemId) return { success: false };
  const hidden = readJsonFile(HIDDEN_PATH, []);
  const list = Array.isArray(hidden) ? hidden : [];
  if (!list.includes(itemId)) {
    list.push(itemId);
    writeJsonFile(HIDDEN_PATH, list);
  }
  return { success: true, hiddenCount: list.length };
});

ipcMain.handle('unhide-all-items', async () => {
  writeJsonFile(HIDDEN_PATH, []);
  return { success: true };
});

ipcMain.handle('get-sync-info', async () => {
  const detected = Date.now() - lastExtensionPing.at < 3 * 60 * 1000;
  return {
    port: localServerPort,
    token: syncToken,
    extensionPath: EXTENSION_DIR,
    firefoxExtensionPath: FIREFOX_EXTENSION_DIR,
    extensionDetected: detected,
    extensionBrowser: detected ? lastExtensionPing.browser : '',
    extensionVersion: detected ? lastExtensionPing.version : '',
  };
});

ipcMain.handle('open-extension-folder', async (event, browserType = 'chrome') => {
  const dir = browserType === 'firefox' ? FIREFOX_EXTENSION_DIR : EXTENSION_DIR;
  if (fs.existsSync(dir)) {
    await shell.openPath(dir);
  }
});

ipcMain.handle('open-external', async (event, url) => {
  if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
    await shell.openExternal(url);
  }
});

ipcMain.handle('open-watch-window', async (event, videoId) => {
  if (!videoId) return;
  const targetUrl = /^(PL|RD|OLAK5uy_)/.test(String(videoId))
    ? `https://www.youtube.com/playlist?list=${encodeURIComponent(videoId)}`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;

  if (watchWindow && !watchWindow.isDestroyed()) {
    watchWindow.loadURL(targetUrl, { userAgent: CHROME_USER_AGENT });
    watchWindow.focus();
    return;
  }

  watchWindow = new BrowserWindow({
    width: 1024,
    height: 660,
    title: 'Lecteur YouTube (Secours) — CompositeSound',
    autoHideMenuBar: true,
    backgroundColor: '#09090b',
    webPreferences: {
      userAgent: CHROME_USER_AGENT,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  watchWindow.loadURL(targetUrl, { userAgent: CHROME_USER_AGENT });
  watchWindow.on('closed', () => {
    watchWindow = null;
  });
});

// ========================================================
// DÉMARRAGE DE L'APPLICATION
// ========================================================
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    ensureDataDir();
    syncToken = getOrCreateSyncToken();
    // Preload document_start dans les iframes YouTube (pruning JSON avant base.js, façon uBlock Origin)
    session.defaultSession.setPreloads([path.join(__dirname, 'preload-youtube.js')]);
    setupNetworkInterceptors();
    await normalizeYouTubeCookiesForEmbed();
    const port = await startLocalServer();
    createMainWindow(port);

    // Maintien silencieux de la session (rotation naturelle des cookies via session.defaultSession.fetch)
    sessionKeepAliveTimer = setInterval(() => {
      youtubeService.keepSessionAlive(session.defaultSession);
    }, KEEP_ALIVE_MS);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(localServerPort);
      }
    });
  });
}

app.on('before-quit', () => {
  historyReporter.stop();
  if (sessionKeepAliveTimer) {
    clearInterval(sessionKeepAliveTimer);
    sessionKeepAliveTimer = null;
  }
  if (typeof offlineDownloader.cancelAll === 'function') {
    offlineDownloader.cancelAll();
  }
  if (localServer) {
    try {
      localServer.close();
    } catch {
      // Ignorer
    }
    localServer = null;
  }
});

app.on('window-all-closed', () => {
  historyReporter.stop();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
