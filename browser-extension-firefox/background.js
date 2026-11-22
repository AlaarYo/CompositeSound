'use strict';

/**
 * CompositeSound Sync v2 — Firefox (Manifest V3)
 *
 * Fonctionnement optimisé & discret :
 * 1. Aucun onglet visible ou invisible n'est ouvert : un simple fetch silencieux vers
 *    youtube.com/generate_204 suffit à rafraîchir les cookies si besoin (0 flash, 0 RAM).
 * 2. Détection du lancement / redémarrage de CompositeSound via un ping léger /api/health
 *    toutes les minutes : dès que l'app s'ouvre (ou si sa session expire), synchro immédiate.
 * 3. Détection en temps réel (cookies.onChanged) quand vous ouvrez YouTube ou que Google
 *    fait tourner vos cookies d'authentification (debounce 3 s + hash anti-doublon).
 */

const api = typeof browser !== 'undefined' ? browser : chrome;
const DEFAULT_PORT = 39282;
const HEALTH_ALARM = 'compositesound-health-watch';
const REFRESH_ALARM = 'compositesound-periodic-sync';

const WATCHED_AUTH_COOKIES = new Set([
  'LOGIN_INFO',
  'SID',
  'SAPISID',
  'HSID',
  'SSID',
  'APISID',
  'SIDCC',
  '__Secure-1PSID',
  '__Secure-1PAPISID',
  '__Secure-1PSIDTS',
  '__Secure-1PSIDCC',
  '__Secure-3PSID',
  '__Secure-3PAPISID',
  '__Secure-3PSIDTS',
  '__Secure-3PSIDCC',
]);

let cookieDebounceTimer = null;
let syncInFlight = false;

function clampPort(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1024 || n > 65535) return DEFAULT_PORT;
  return n;
}

function isYouTubeDomain(domain) {
  if (!domain) return false;
  const d = String(domain).toLowerCase().replace(/^\./, '');
  return d === 'youtube.com' || d.endsWith('.youtube.com');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getConfig() {
  const stored = await api.storage.local.get([
    'token',
    'port',
    'autoSync',
    'silentRefresh',
    'lastSyncedHash',
    'lastAppStartedAt',
    'lastSyncAt',
    'lastSyncCount',
    'lastUnloggedSyncAt',
  ]);
  return {
    token: String(stored.token || '').trim(),
    port: clampPort(stored.port),
    autoSync: stored.autoSync !== false,
    silentRefresh: stored.silentRefresh !== false,
    lastSyncedHash: stored.lastSyncedHash || '',
    lastAppStartedAt: Number(stored.lastAppStartedAt) || 0,
    lastSyncAt: Number(stored.lastSyncAt) || 0,
    lastSyncCount: Number(stored.lastSyncCount) || 0,
    lastUnloggedSyncAt: Number(stored.lastUnloggedSyncAt) || 0,
  };
}

function setBadge(text, color) {
  try {
    api.action.setBadgeText({ text: text || '' });
    if (color) api.action.setBadgeBackgroundColor({ color });
  } catch {
    // Ignorer
  }
}

async function checkAppHealth(port) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health?client=firefox&v=2.0.0`, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (!res.ok) return { online: false, loggedIn: false, startedAt: 0 };
    const data = await res.json().catch(() => ({}));
    return {
      online: Boolean(data && data.ok),
      loggedIn: Boolean(data && data.loggedIn),
      startedAt: Number(data && data.startedAt) || 0,
    };
  } catch {
    return { online: false, loggedIn: false, startedAt: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function readYouTubeAuthCookies() {
  const ytCookies = await api.cookies.getAll({ domain: 'youtube.com' });
  const names = new Set((ytCookies || []).map((c) => c.name));
  const hasAuth =
    names.has('LOGIN_INFO') ||
    names.has('SID') ||
    names.has('SAPISID') ||
    (names.has('__Secure-1PSID') && names.has('__Secure-1PAPISID'));
  return { cookies: ytCookies || [], hasAuth };
}

function computeCookiesHash(cookies) {
  const keyStr = cookies
    .filter((c) => WATCHED_AUTH_COOKIES.has(c.name))
    .map((c) => `${c.name}=${c.value}`)
    .sort()
    .join('|');
  let h = 2166136261;
  for (let i = 0; i < keyStr.length; i++) {
    h ^= keyStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

async function silentRefreshYouTubeSession() {
  try {
    await fetchWithTimeout(
      'https://www.youtube.com/generate_204',
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      },
      5000
    );
  } catch {
    // Hors ligne ou bloqué : on continue avec les cookies déjà présents
  }
}

async function syncCookiesToCompositeSound({ force = false, reason = 'manual', prefetchedHealth = null } = {}) {
  if (syncInFlight) return { ok: false, error: 'Synchronisation déjà en cours...' };
  syncInFlight = true;

  try {
    const cfg = await getConfig();
    if (!cfg.token) {
      setBadge('!', '#f59e0b');
      return { ok: false, error: 'Collez d’abord le jeton local affiché dans CompositeSound.' };
    }

    const health = prefetchedHealth || (await checkAppHealth(cfg.port));
    if (!health.online) {
      setBadge('', '#52525b');
      return {
        ok: false,
        offline: true,
        error: `CompositeSound n'est pas lancé (port ${cfg.port}).`,
      };
    }

    if (cfg.silentRefresh && (force || !health.loggedIn || reason === 'app-started' || reason === 'periodic')) {
      await silentRefreshYouTubeSession();
    }

    const { cookies, hasAuth } = await readYouTubeAuthCookies();
    if (!hasAuth) {
      setBadge('!', '#ef4444');
      return {
        ok: false,
        error: 'Vous n’êtes pas connecté sur youtube.com dans Firefox.',
      };
    }

    const currentHash = computeCookiesHash(cookies);
    const appRestarted = health.startedAt > 0 && health.startedAt !== cfg.lastAppStartedAt;

    if (!force && health.loggedIn && !appRestarted && currentHash === cfg.lastSyncedHash) {
      setBadge('✓', '#10b981');
      return {
        ok: true,
        skipped: true,
        count: cfg.lastSyncCount || cookies.length,
        loggedIn: true,
      };
    }

    const payloadCookies = cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate,
    }));

    const res = await fetchWithTimeout(
      `http://127.0.0.1:${cfg.port}/api/sync-cookies`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CompositeSound-Token': cfg.token,
        },
        body: JSON.stringify({ cookies: payloadCookies }),
      },
      8000
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      setBadge('!', '#ef4444');
      return { ok: false, error: data.error || `Erreur HTTP ${res.status}` };
    }

    const isLogged = Boolean(data.loggedIn);
    await api.storage.local.set({
      lastSyncAt: Date.now(),
      lastSyncCount: data.count || cookies.length,
      lastSyncedHash: currentHash,
      lastAppStartedAt: health.startedAt || cfg.lastAppStartedAt,
      lastUnloggedSyncAt: isLogged ? 0 : Date.now(),
    });
    if (isLogged) {
      setBadge('✓', '#10b981');
    } else {
      setBadge('!', '#f59e0b');
    }
    return { ok: true, count: data.count || cookies.length, loggedIn: isLogged };
  } catch {
    setBadge('', '#52525b');
    return {
      ok: false,
      error: 'Impossible de contacter CompositeSound. Vérifiez que l’application est ouverte.',
    };
  } finally {
    syncInFlight = false;
  }
}

async function ensureAlarms() {
  const { autoSync } = await getConfig();
  await api.alarms.clear(HEALTH_ALARM);
  await api.alarms.clear(REFRESH_ALARM);
  if (autoSync) {
    api.alarms.create(HEALTH_ALARM, { periodInMinutes: 1 });
    api.alarms.create(REFRESH_ALARM, { periodInMinutes: 25 });
  }
}

async function checkAndSyncOnHealth() {
  const cfg = await getConfig();
  if (!cfg.autoSync || !cfg.token) return;
  const health = await checkAppHealth(cfg.port);
  if (!health.online) {
    setBadge('', '#52525b');
    return;
  }
  const appRestarted = health.startedAt > 0 && health.startedAt !== cfg.lastAppStartedAt;
  if (!health.loggedIn) {
    if (!appRestarted && cfg.lastUnloggedSyncAt && Date.now() - cfg.lastUnloggedSyncAt < 15 * 60 * 1000) {
      setBadge('!', '#f59e0b');
      return;
    }
    await syncCookiesToCompositeSound({ force: true, reason: 'app-started', prefetchedHealth: health });
  } else if (appRestarted) {
    await syncCookiesToCompositeSound({ force: false, reason: 'app-started', prefetchedHealth: health });
  } else {
    setBadge('✓', '#10b981');
  }
}

// Détection temps réel : dès que YouTube écrit/renouvelle/supprime un cookie d'authentification
api.cookies.onChanged.addListener((changeInfo) => {
  if (!changeInfo || !changeInfo.cookie) return;
  const { domain, name } = changeInfo.cookie;
  if (!isYouTubeDomain(domain)) return;
  if (!WATCHED_AUTH_COOKIES.has(name)) return;

  if (cookieDebounceTimer) clearTimeout(cookieDebounceTimer);
  cookieDebounceTimer = setTimeout(async () => {
    cookieDebounceTimer = null;
    const cfg = await getConfig();
    if (!cfg.autoSync || !cfg.token) return;
    if (changeInfo.removed) {
      const { hasAuth } = await readYouTubeAuthCookies();
      if (!hasAuth) {
        setBadge('!', '#ef4444');
        return;
      }
    }
    syncCookiesToCompositeSound({ force: false, reason: 'cookie-changed' });
  }, 3000);
});

api.runtime.onInstalled.addListener(async () => {
  await ensureAlarms();
  checkAndSyncOnHealth();
});

api.runtime.onStartup.addListener(async () => {
  await ensureAlarms();
  checkAndSyncOnHealth();
});

api.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === HEALTH_ALARM) {
    await checkAndSyncOnHealth();
  } else if (alarm.name === REFRESH_ALARM) {
    const cfg = await getConfig();
    if (cfg.autoSync && cfg.token) {
      await syncCookiesToCompositeSound({ force: false, reason: 'periodic' });
    }
  }
});

api.runtime.onMessage.addListener((msg) => {
  if (!msg) return undefined;
  if (msg.type === 'sync-now') {
    return syncCookiesToCompositeSound({ force: true, reason: 'manual' });
  }
  if (msg.type === 'get-live-status') {
    return (async () => {
      const cfg = await getConfig();
      const [health, yt] = await Promise.all([
        checkAppHealth(cfg.port),
        readYouTubeAuthCookies(),
      ]);
      return {
        appOnline: health.online,
        appLoggedIn: health.loggedIn,
        ytLoggedIn: yt.hasAuth,
        ytCookieCount: yt.cookies.length,
        lastSyncAt: cfg.lastSyncAt,
        lastSyncCount: cfg.lastSyncCount,
      };
    })();
  }
  if (msg.type === 'update-alarm') {
    return ensureAlarms().then(() => ({ ok: true }));
  }
  return undefined;
});
