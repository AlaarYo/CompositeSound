'use strict';

/**
 * Preload exécuté à document_start dans les iframes YouTube (/embed/ et /watch).
 * Injecte adblock-youtube.js dans le monde MAIN AVANT le tout premier <script> YouTube,
 * exactement comme les scriptlets json-prune de uBlock Origin.
 */
const { ipcRenderer, webFrame } = require('electron');

(function injectYouTubeEngineAtDocumentStart() {
  try {
    const host = (window.location && window.location.hostname) || '';
    const pathname = (window.location && window.location.pathname) || '';
    const isYouTube =
      host === 'www.youtube.com' ||
      host === 'youtube.com' ||
      host === 'www.youtube-nocookie.com' ||
      host === 'youtube-nocookie.com' ||
      host === 'music.youtube.com';

    if (!isYouTube) return;
    if (!pathname.startsWith('/embed/') && !pathname.startsWith('/watch')) return;

    const script = ipcRenderer.sendSync('get-adblock-script');
    if (typeof script === 'string' && script.length > 0) {
      webFrame.executeJavaScript(script, false).catch(() => {});
    }
  } catch {
    // Ne jamais bloquer le chargement de la frame
  }
})();
