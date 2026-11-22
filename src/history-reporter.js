'use strict';

/**
 * HistoryReporter — inscrit les écoutes dans l'historique YouTube du compte connecté.
 *
 * Pourquoi : le lecteur intégré (/embed/) n'alimente PAS l'historique YouTube.
 * Seule la page youtube.com/watch le fait, en envoyant deux types de "pings" :
 *   1. videostatsPlaybackUrl  -> crée l'entrée dans l'historique (1 fois par lecture)
 *   2. videostatsWatchtimeUrl -> temps réellement écouté (position de reprise,
 *                                signal de rétention utilisé par l'algorithme)
 * Ces URL sont fournies par la réponse "player" de YouTube pour le compte connecté.
 * Ce module reproduit ce comportement, indépendamment du lecteur utilisé
 * (embed YouTube ou fichier audio hors ligne).
 */

const crypto = require('crypto');

const CPN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const FIRST_WATCHTIME_AT = 10; // secondes écoutées avant le 1er ping watchtime
const WATCHTIME_INTERVAL = 40; // puis toutes les 40 s écoutées (comme youtube.com)
const DEFAULT_MIN_LISTEN = 5; // secondes avant d'inscrire dans l'historique (évite les skips)

function generateCpn() {
  const bytes = crypto.randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += CPN_ALPHABET[bytes[i] & 63];
  return out;
}

function fmt(n) {
  return (Math.max(0, Number(n) || 0)).toFixed(3);
}

/**
 * Construit l'URL de ping finale. `forced` écrase les paramètres existants,
 * `defaults` ne sont ajoutés que s'ils sont absents de l'URL de base.
 */
function buildStatsUrl(baseUrl, forced = {}, defaults = {}) {
  const url = new URL(baseUrl);
  for (const [k, v] of Object.entries(defaults)) {
    if (v === undefined || v === null) continue;
    if (!url.searchParams.has(k)) url.searchParams.set(k, String(v));
  }
  for (const [k, v] of Object.entries(forced)) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/**
 * @param {object} deps
 * @param {(videoId:string)=>Promise<{playbackUrl:string, watchtimeUrl:string, clientVersion:string}|null>} deps.fetchTracking
 * @param {(url:string, videoId:string)=>Promise<boolean>} deps.sendPing
 * @param {()=>Promise<boolean>} deps.isLoggedIn
 * @param {(status:object)=>void} [deps.onStatus]
 * @param {number} [deps.minListenSeconds]
 */
function createHistoryReporter(deps) {
  const {
    fetchTracking,
    sendPing,
    isLoggedIn,
    onStatus = () => {},
    logger = console,
    minListenSeconds = DEFAULT_MIN_LISTEN,
    now = () => Date.now(),
  } = deps;

  let current = null;
  let queue = Promise.resolve();

  function enqueue(fn) {
    queue = queue.then(fn).catch((err) => {
      logger.warn('[Historique] Erreur:', err && err.message ? err.message : err);
    });
    return queue;
  }

  function emit(state, extra = {}) {
    try {
      onStatus({ state, videoId: current ? current.videoId : extra.videoId || '', ...extra });
    } catch {
      // Ignorer
    }
  }

  function newSession(videoId, duration, cmt) {
    return {
      videoId,
      cpn: generateCpn(),
      duration: Number(duration) || 0,
      startedAt: now(),
      tracking: null,
      trackingAttempted: false,
      playbackSent: false,
      watched: 0,
      nextWatchtimeAt: FIRST_WATCHTIME_AT,
      segStart: cmt,
      segEnd: cmt,
      segments: [],
      lastCmt: cmt,
      lastWall: now(),
      playing: false,
      volume: 100,
      muted: false,
    };
  }

  function commonParams(s, cmt) {
    return {
      forced: {
        ver: 2,
        cpn: s.cpn,
        cmt: fmt(cmt),
        rt: fmt((now() - s.startedAt) / 1000),
        lact: Math.max(1, Math.round((now() - s.lastWall) || 1)),
        volume: Math.round(s.volume),
        muted: s.muted ? 1 : 0,
      },
      defaults: {
        c: 'WEB',
        cver: s.tracking && s.tracking.clientVersion,
        el: 'detailpage',
        len: s.duration > 0 ? fmt(s.duration) : undefined,
        fs: 0,
        hl: 'fr_FR',
      },
    };
  }

  async function ensureTracking(s) {
    if (s.tracking || s.trackingAttempted) return s.tracking;
    s.trackingAttempted = true;
    try {
      s.tracking = await fetchTracking(s.videoId);
    } catch (err) {
      logger.warn(`[Historique] playbackTracking indisponible (${s.videoId}):`, err.message);
      s.tracking = null;
    }
    return s.tracking;
  }

  async function sendPlayback(s, cmt) {
    if (!s.tracking || !s.tracking.playbackUrl) {
      s.playbackSent = true;
      emit('error', { message: 'URL de suivi playback absente' });
      return false;
    }
    const { forced, defaults } = commonParams(s, cmt);
    const url = buildStatsUrl(s.tracking.playbackUrl, forced, defaults);
    let ok = false;
    try {
      ok = await sendPing(url, s.videoId, s.tracking);
    } catch {
      ok = false;
    }
    if (ok) {
      s.playbackSent = true;
      logger.log(`[Historique] ✓ ${s.videoId} ajouté à l'historique YouTube`);
      emit('recorded');
    } else {
      s.playbackFailures = (s.playbackFailures || 0) + 1;
      if (s.playbackFailures >= 2) {
        s.playbackSent = true;
      }
      logger.warn(`[Historique] ✗ ping lecture refusé pour ${s.videoId}`);
      emit('error', { message: 'YouTube a refusé le ping de lecture' });
    }
    return ok;
  }

  function closeSegment(s) {
    if (s.segEnd > s.segStart + 0.05) s.segments.push([s.segStart, s.segEnd]);
  }

  async function sendWatchtime(s, cmt, state, final = false) {
    if (!s.tracking || !s.tracking.watchtimeUrl) return false;
    closeSegment(s);
    const segments = s.segments;
    s.segments = [];
    s.segStart = cmt;
    s.segEnd = cmt;
    if (segments.length === 0 && !final) return false;

    const { forced, defaults } = commonParams(s, cmt);
    forced.state = state;
    if (segments.length > 0) {
      forced.st = segments.map((x) => fmt(x[0])).join(',');
      forced.et = segments.map((x) => fmt(x[1])).join(',');
    } else {
      forced.st = fmt(cmt);
      forced.et = fmt(cmt);
    }
    if (final) forced.final = 1;
    const url = buildStatsUrl(s.tracking.watchtimeUrl, forced, defaults);
    return sendPing(url, s.videoId, s.tracking);
  }

  async function finalize(s) {
    if (!s || !s.playbackSent || !s.tracking) return;
    await sendWatchtime(s, s.lastCmt, 'paused', true);
  }

  async function handleProgress(p) {
    const videoId = String((p && p.videoId) || '').trim();
    if (!/^[\w-]{11}$/.test(videoId)) return;
    const cmt = Math.max(0, Number(p.currentTime) || 0);
    const playing = Boolean(p.playing);

    if (!current || current.videoId !== videoId) {
      if (current) await finalize(current);
      current = null;
      if (!(await isLoggedIn())) {
        emit('not-logged', { videoId });
        return;
      }
      current = newSession(videoId, p.duration, cmt);
      emit('pending');
    }

    const s = current;
    if (Number(p.duration) > 0) s.duration = Number(p.duration);
    if (typeof p.volume === 'number') s.volume = p.volume;
    if (typeof p.muted === 'boolean') s.muted = p.muted;

    const t = now();
    const wallDelta = Math.max(0, (t - s.lastWall) / 1000);
    const mediaDelta = cmt - s.lastCmt;
    const isSeek = mediaDelta < -1.5 || mediaDelta > wallDelta * 2.25 + 3;

    if (isSeek) {
      closeSegment(s);
      s.segStart = cmt;
      s.segEnd = cmt;
    } else if (s.playing && mediaDelta > 0) {
      s.watched += mediaDelta;
      s.segEnd = cmt;
    } else if (!s.playing && mediaDelta > 0) {
      closeSegment(s);
      s.segStart = cmt;
      s.segEnd = cmt;
    }

    const wasPlaying = s.playing;
    s.playing = playing;
    s.lastCmt = cmt;

    if (!s.playbackSent) {
      if (s.watched < minListenSeconds) {
        s.lastWall = t;
        return;
      }
      const tracking = await ensureTracking(s);
      if (!tracking) {
        s.playbackSent = true; // ne pas réessayer en boucle
        s.lastWall = t;
        emit('error', { message: 'Impossible de récupérer le suivi YouTube' });
        return;
      }
      const sent = await sendPlayback(s, cmt);
      s.lastWall = t;
      if (!sent) return;
      if (!(wasPlaying && !playing) && s.watched < s.nextWatchtimeAt) {
        return;
      }
    }

    if (!s.tracking) {
      s.lastWall = t;
      return;
    }

    if (s.watched >= s.nextWatchtimeAt) {
      await sendWatchtime(s, cmt, playing ? 'playing' : 'paused');
      s.nextWatchtimeAt = s.watched + WATCHTIME_INTERVAL;
    } else if (wasPlaying && !playing) {
      await sendWatchtime(s, cmt, 'paused');
    }
    s.lastWall = t;
  }

  return {
    /** À appeler régulièrement (≈ toutes les 5 s) et à chaque changement d'état. */
    progress(p) {
      return enqueue(() => handleProgress(p));
    },
    /** Fin de lecture (stop, déconnexion, fermeture de l'app). */
    stop() {
      return enqueue(async () => {
        const s = current;
        current = null;
        await finalize(s);
      });
    },
    getCurrent() {
      if (!current) return null;
      return {
        ...current,
        segments: current.segments.map((seg) => [...seg]),
        tracking: current.tracking ? { ...current.tracking } : null,
      };
    },
  };
}

module.exports = {
  createHistoryReporter,
  buildStatsUrl,
  generateCpn,
};
