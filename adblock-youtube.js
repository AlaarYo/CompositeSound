(() => {
  if (window.__csAdblockInstalled) return;
  window.__csAdblockInstalled = true;

  // ========================================================
  // 1. COUCHE UBLOCK-STYLE (document_start — avant base.js)
  // ========================================================
  // Déjoue la détection d'adblock YouTube (équivalent surrogate ad_status.js)
  try {
    window.google_ad_status = 1;
  } catch {
    // Ignorer
  }

  const AD_KEYS = [
    'adPlacements',
    'playerAds',
    'adSlots',
    'adBreakHeartbeatParams',
    'adBreakParams',
  ];

  function pruneAds(obj) {
    if (!obj || typeof obj !== 'object') return obj;

    for (let i = 0; i < AD_KEYS.length; i++) {
      if (AD_KEYS[i] in obj) {
        delete obj[AD_KEYS[i]];
      }
    }

    // Supprime les popups anti-adblock YouTube (bkaEnforcementMessageViewModel)
    if (obj.auxiliaryUi && obj.auxiliaryUi.messageRenderers) {
      delete obj.auxiliaryUi.messageRenderers.bkaEnforcementMessageViewModel;
    }

    // Réponse imbriquée (watch / embed)
    if (obj.playerResponse && typeof obj.playerResponse === 'object') {
      pruneAds(obj.playerResponse);
    }

    // PLAYER_VARS.embedded_player_response (chaîne JSON utilisée par /embed/)
    if (
      obj.PLAYER_VARS &&
      typeof obj.PLAYER_VARS === 'object' &&
      typeof obj.PLAYER_VARS.embedded_player_response === 'string'
    ) {
      try {
        const parsed = origJsonParse(obj.PLAYER_VARS.embedded_player_response);
        pruneAds(parsed);
        obj.PLAYER_VARS.embedded_player_response = JSON.stringify(parsed);
      } catch {
        // Ignorer si non JSON
      }
    }

    return obj;
  }

  // Hook JSON.parse : intercepte embedded_player_response, ytcfg et XHR avant base.js
  const origJsonParse = JSON.parse;
  JSON.parse = function (...args) {
    const result = origJsonParse.apply(this, args);
    return pruneAds(result);
  };

  // Hook Response.prototype.json : intercepte fetch('/youtubei/v1/player' | '/next') sans cloner la Response
  if (typeof Response !== 'undefined' && Response.prototype && Response.prototype.json) {
    const origResponseJson = Response.prototype.json;
    Response.prototype.json = function (...args) {
      return origResponseJson.apply(this, args).then((data) => pruneAds(data));
    };
  }

  // Hook ytInitialPlayerResponse dès son assignation par le <script> inline YouTube
  try {
    let initialPlayerResp = window.ytInitialPlayerResponse
      ? pruneAds(window.ytInitialPlayerResponse)
      : undefined;
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get() {
        return initialPlayerResp;
      },
      set(val) {
        initialPlayerResp = pruneAds(val);
      },
    });
  } catch {
    if (window.ytInitialPlayerResponse) pruneAds(window.ytInitialPlayerResponse);
  }

  // ========================================================
  // 2. MASQUAGE CSS DES OVERLAYS PUBLICITAIRES
  // ========================================================
  function injectAdHideStyles() {
    if (document.getElementById('__cs-adblock-style')) return;
    const target = document.head || document.documentElement;
    if (!target) return;
    const style = document.createElement('style');
    style.id = '__cs-adblock-style';
    style.textContent =
      '.ytp-ad-overlay-container, .ytp-ad-text-overlay, .ytp-ad-image-overlay, .ytp-ad-player-overlay-instream-info, .ytp-ad-message-container, .ytp-ad-module { display: none !important; }';
    target.appendChild(style);
  }

  injectAdHideStyles();

  // C. Auto-skip des publicités (filet de sécurité SSAP) & démarrage garanti + détection erreur
  let savedMuted = null;
  let lastAdSeekDuration = null;
  let fastAdTimer = null;
  let lastErrorText = null;
  let observedPlayer = null;
  let hasStartedOnce = false;
  let userPaused = false;
  let lastAutoPlayKick = 0;
  const wantsAutoplay =
    typeof window.location !== 'undefined' &&
    typeof window.location.search === 'string' &&
    window.location.search.includes('autoplay=1');

  function isVisible(el) {
    return !!(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  }

  function getPlayerAndVideo() {
    const player =
      document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    const video = (player && player.querySelector('video')) || document.querySelector('video');
    return { player, video };
  }

  function checkEmbedError() {
    const errEl =
      document.querySelector('.ytp-error .ytp-error-content-wrap-reason') ||
      document.querySelector('.ytp-error');
    if (errEl && isVisible(errEl)) {
      const reason = (errEl.textContent || 'Lecture intégrée bloquée par le propriétaire').trim();
      if (reason !== lastErrorText) {
        lastErrorText = reason;
        window.parent.postMessage({ source: 'cs-yt-error', reason }, '*');
      }
    }
  }

  function stopFastAdTimer() {
    if (fastAdTimer !== null) {
      clearInterval(fastAdTimer);
      fastAdTimer = null;
    }
  }

  function handleAds() {
    injectAdHideStyles();
    checkEmbedError();

    const { player, video } = getPlayerAndVideo();
    if (!player || !video) return;

    attachPlayerObserver(player);

    const isAdShowing =
      player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');

    if (isAdShowing) {
      if (fastAdTimer === null) {
        fastAdTimer = setInterval(handleAds, 200);
      }
      if (savedMuted === null) {
        savedMuted = video.muted;
      }
      video.muted = true;
      try {
        video.playbackRate = 16;
      } catch {
        // Ignorer si non supporté
      }

      // Ne sauter à la fin qu'une fois par pub et seulement quand le flux est prêt (readyState >= 2),
      // sinon le lecteur reste bloqué en HAVE_METADATA (buffering infini).
      if (
        video.readyState >= 2 &&
        isFinite(video.duration) &&
        video.duration > 1 &&
        lastAdSeekDuration !== video.duration &&
        video.currentTime < video.duration - 0.5
      ) {
        lastAdSeekDuration = video.duration;
        video.currentTime = video.duration - 0.05;
      }

      const skipButtons = document.querySelectorAll(
        '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button'
      );
      for (const btn of skipButtons) {
        if (isVisible(btn)) {
          btn.click();
        }
      }
    } else {
      stopFastAdTimer();
      lastAdSeekDuration = null;
      if (savedMuted !== null) {
        video.muted = savedMuted;
        try {
          video.playbackRate = 1;
        } catch {
          // Ignorer
        }
        savedMuted = null;
        if (video.paused && video.currentTime < 1) {
          video.play().catch(() => {});
        }
      }
    }
  }

  function attachPlayerObserver(player) {
    if (!player || observedPlayer === player) return;
    observedPlayer = player;
    const observer = new MutationObserver(() => {
      handleAds();
    });
    observer.observe(player, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
    });
  }

  function startObserver() {
    injectAdHideStyles();
    handleAds();

    if (!observedPlayer && document.documentElement) {
      const bootObserver = new MutationObserver(() => {
        const { player } = getPlayerAndVideo();
        if (player) {
          bootObserver.disconnect();
          attachPlayerObserver(player);
          handleAds();
        }
      });
      bootObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }
  }

  if (document.documentElement) {
    startObserver();
  } else {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  }

  // Filet de sécurité basse fréquence pour ne pas consommer de CPU en tâche de fond
  setInterval(handleAds, 600);

  // D. Bridge lecteur audio/vidéo vers la fenêtre parente
  window.addEventListener('message', (event) => {
    try {
      const msg = event.data;
      if (!msg || msg.source !== 'cs-yt-cmd') return;

      const { action, value } = msg;
      const { player, video } = getPlayerAndVideo();

      switch (action) {
        case 'play':
          userPaused = false;
          if (player && typeof player.playVideo === 'function') {
            player.playVideo();
          } else if (video) {
            video.play().catch(() => {});
          }
          break;

        case 'pause':
          userPaused = true;
          if (player && typeof player.pauseVideo === 'function') {
            player.pauseVideo();
          } else if (video) {
            video.pause();
          }
          break;

        case 'toggle': {
          const ytState =
            player && typeof player.getPlayerState === 'function' ? player.getPlayerState() : null;
          const isPaused = ytState !== null ? ytState !== 1 && ytState !== 3 : video ? video.paused : true;
          if (isPaused) {
            userPaused = false;
            if (player && typeof player.playVideo === 'function') player.playVideo();
            else if (video) video.play().catch(() => {});
          } else {
            userPaused = true;
            if (player && typeof player.pauseVideo === 'function') player.pauseVideo();
            else if (video) video.pause();
          }
          break;
        }

        case 'seek':
          if (typeof value === 'number' && isFinite(value)) {
            if (player && typeof player.seekTo === 'function') {
              player.seekTo(value, true);
            } else if (video) {
              video.currentTime = value;
            }
          }
          break;

        case 'playAt':
          if (typeof value === 'number' && player && typeof player.playVideoAt === 'function') {
            player.playVideoAt(value);
          }
          break;

        case 'nextVideo':
          if (player && typeof player.nextVideo === 'function') {
            player.nextVideo();
          }
          break;

        case 'prevVideo':
          if (player && typeof player.previousVideo === 'function') {
            player.previousVideo();
          }
          break;

        case 'volume': {
          const v = Math.max(0, Math.min(100, Number(value) || 0));
          if (savedMuted !== null && v > 0) savedMuted = false;
          if (player && typeof player.setVolume === 'function') {
            player.setVolume(v);
            if (v > 0 && typeof player.isMuted === 'function' && player.isMuted() && typeof player.unMute === 'function') {
              player.unMute();
            }
          } else if (video) {
            video.volume = v / 100;
            if (v > 0) video.muted = false;
          }
          break;
        }

        case 'mute':
          if (savedMuted !== null) savedMuted = true;
          if (player && typeof player.mute === 'function') {
            player.mute();
          } else if (video) {
            video.muted = true;
          }
          break;

        case 'unmute':
          if (savedMuted !== null) savedMuted = false;
          if (player && typeof player.unMute === 'function') {
            player.unMute();
          } else if (video) {
            video.muted = false;
          }
          break;

        case 'eq':
          applyEqConfig(value);
          break;
      }
    } catch {
      // Ignorer silencieusement si le player n'est pas encore prêt
    }
  });

  // E. Égaliseur paramétrique Web Audio (activé uniquement à la demande de l'utilisateur)
  let eqCtx = null;
  let eqPreamp = null;
  let eqFilters = [];
  let eqAttachedVideo = null;
  let lastEqConfig = null;

  function ensureEqGraph(video) {
    if (!video) return false;
    if (eqAttachedVideo === video && eqCtx) {
      if (eqCtx.state === 'suspended') eqCtx.resume().catch(() => {});
      return true;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!eqCtx) {
        eqCtx = new AudioCtx();
      }
      const source = eqCtx.createMediaElementSource(video);
      eqPreamp = eqCtx.createGain();
      eqFilters = Array.from({ length: 5 }, () => {
        const f = eqCtx.createBiquadFilter();
        f.type = 'peaking';
        return f;
      });
      let prev = source;
      prev.connect(eqPreamp);
      prev = eqPreamp;
      for (const f of eqFilters) {
        prev.connect(f);
        prev = f;
      }
      prev.connect(eqCtx.destination);
      eqAttachedVideo = video;
      return true;
    } catch {
      return false;
    }
  }

  function applyEqConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    lastEqConfig = cfg;
    const { video } = getPlayerAndVideo();
    if (!cfg.enabled && !eqAttachedVideo) return;
    if (!ensureEqGraph(video)) return;

    const preampDb = cfg.enabled ? Number(cfg.preampDb) || 0 : 0;
    eqPreamp.gain.value = Math.pow(10, preampDb / 20);

    const bands = Array.isArray(cfg.bands) ? cfg.bands : [];
    eqFilters.forEach((filter, idx) => {
      const b = bands[idx];
      if (!b) return;
      filter.type = b.type || 'peaking';
      filter.frequency.value = Math.max(20, Math.min(20000, Number(b.freq) || 1000));
      filter.Q.value = Math.max(0.2, Math.min(12, Number(b.q) || 1));
      filter.gain.value = cfg.enabled ? Math.max(-15, Math.min(15, Number(b.gain) || 0)) : 0;
    });
  }

  let lastEmittedSnapshot = null;

  function emitPlayerState() {
    try {
      const { player, video } = getPlayerAndVideo();
      if (!player && !video) return;
      if (video && lastEqConfig && lastEqConfig.enabled && eqAttachedVideo !== video) {
        applyEqConfig(lastEqConfig);
      }

      const isAd = !!(
        player &&
        (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'))
      );

      const currentTime =
        player && typeof player.getCurrentTime === 'function'
          ? Number(player.getCurrentTime()) || 0
          : video
          ? Number(video.currentTime) || 0
          : 0;

      const duration =
        player && typeof player.getDuration === 'function'
          ? Number(player.getDuration()) || 0
          : video && isFinite(video.duration)
          ? Number(video.duration) || 0
          : 0;

      const ytState =
        player && typeof player.getPlayerState === 'function' ? player.getPlayerState() : null;

      // Relance automatique si le lecteur /embed/ reste bloqué en état unstarted (-1)
      // alors que le flux est déjà prêt (readyState >= 2) et que autoplay=1 est demandé.
      if (!isAd) {
        if (ytState === 1 || currentTime > 0.2) {
          hasStartedOnce = true;
        } else if (
          wantsAutoplay &&
          !hasStartedOnce &&
          !userPaused &&
          (ytState === -1 || ytState === 5 || (video && video.paused && video.readyState >= 2)) &&
          Date.now() - lastAutoPlayKick > 700
        ) {
          lastAutoPlayKick = Date.now();
          if (player && typeof player.playVideo === 'function') {
            player.playVideo();
          } else if (video) {
            video.play().catch(() => {});
          }
        }
      }
      const buffering = ytState === 3;
      const ended = ytState === 0 || Boolean(video && video.ended);
      const paused =
        ytState !== null ? ytState !== 1 && ytState !== 3 : video ? video.paused : true;

      const muted =
        savedMuted !== null
          ? savedMuted
          : player && typeof player.isMuted === 'function'
          ? Boolean(player.isMuted())
          : Boolean(video && video.muted);

      const volume =
        player && typeof player.getVolume === 'function'
          ? Number(player.getVolume())
          : Math.round((video ? video.volume : 1) * 100);

      const playlistIndex =
        player && typeof player.getPlaylistIndex === 'function'
          ? Number(player.getPlaylistIndex())
          : -1;

      let videoId = '';
      try {
        const vd = player && typeof player.getVideoData === 'function' ? player.getVideoData() : null;
        videoId = (vd && vd.video_id) || '';
      } catch {
        videoId = '';
      }

      const snapshotKey = `${Math.floor(currentTime * 2)}|${Math.floor(duration)}|${paused}|${buffering}|${ended}|${muted}|${volume}|${isAd}|${playlistIndex}|${videoId}`;
      if (paused && !ended && !isAd && lastEmittedSnapshot === snapshotKey) {
        return;
      }
      lastEmittedSnapshot = snapshotKey;

      window.parent.postMessage(
        {
          source: 'cs-yt-state',
          currentTime,
          duration,
          paused,
          buffering,
          ended,
          muted,
          volume,
          isAd,
          playlistIndex,
          videoId,
        },
        '*'
      );
    } catch {
      // Ignorer
    }
  }

  setInterval(emitPlayerState, 500);
})();
