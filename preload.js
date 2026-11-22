const { contextBridge, ipcRenderer } = require('electron');

// Ne jamais exposer csAPI aux iframes externes (ex: youtube.com/embed)
const isLocalUi =
  typeof window !== 'undefined' &&
  window.location &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

if (isLocalUi) contextBridge.exposeInMainWorld('csAPI', {
  // Authentification YouTube
  checkYouTubeLogin: () => ipcRenderer.invoke('check-youtube-login'),
  getAccountInfo: () => ipcRenderer.invoke('get-account-info'),
  loginYouTube: () => ipcRenderer.invoke('login-youtube'),
  logoutYouTube: () => ipcRenderer.invoke('logout-youtube'),
  importCookies: () => ipcRenderer.invoke('import-cookies'),
  onYouTubeLoginChanged: (callback) => {
    ipcRenderer.on('youtube-login-status-changed', (event, status) => callback(status));
  },

  // Recommandations, Recherche & Métadonnées YouTube
  getRecommendations: (options) => ipcRenderer.invoke('get-recommendations', options),
  searchYouTube: (query) => ipcRenderer.invoke('search-youtube', query),
  getVideoDetails: (videoId) => ipcRenderer.invoke('get-video-details', videoId),
  getVideoComments: (videoId) => ipcRenderer.invoke('get-video-comments', videoId),
  getPlaylistItems: (playlistId) => ipcRenderer.invoke('get-playlist-items', playlistId),

  // Abonnements, Chaînes & Auto-play même mood
  getSubscriptionsFeed: (options) => ipcRenderer.invoke('get-subscriptions-feed', options),
  getSubscribedChannels: () => ipcRenderer.invoke('get-subscribed-channels'),
  getChannelPage: (channelId, options) => ipcRenderer.invoke('get-channel-page', channelId, options),
  setChannelSubscription: (channelId, subscribe) =>
    ipcRenderer.invoke('set-channel-subscription', channelId, subscribe),
  getNextSameMoodTrack: (payload) => ipcRenderer.invoke('get-next-same-mood-track', payload),
  getWatchHistory: (options) => ipcRenderer.invoke('get-watch-history', options),

  // Suivi comptabilisation historique YouTube
  onHistoryStatus: (callback) => {
    ipcRenderer.on('history-status', (event, status) => callback(status));
  },
  reportHistoryProgress: (payload) => ipcRenderer.send('history-progress', payload),
  stopHistory: () => ipcRenderer.send('history-stop'),

  // Favoris, Mood, Playlists internes & Masquage
  getFavorites: () => ipcRenderer.invoke('get-favorites'),
  toggleFavorite: (item) => ipcRenderer.invoke('toggle-favorite', item),
  hideItem: (itemId) => ipcRenderer.invoke('hide-item', itemId),
  unhideAllItems: () => ipcRenderer.invoke('unhide-all-items'),

  getMoodOverrides: () => ipcRenderer.invoke('get-mood-overrides'),
  setMoodOverride: (item, override) => ipcRenderer.invoke('set-mood-override', item, override),
  enrichItemsBatch: (videoIds) => ipcRenderer.invoke('enrich-items-batch', videoIds),

  getPlaylists: () => ipcRenderer.invoke('get-playlists'),
  createPlaylist: (payload) => ipcRenderer.invoke('create-playlist', payload),
  renamePlaylist: (playlistId, payload) => ipcRenderer.invoke('rename-playlist', playlistId, payload),
  deletePlaylist: (playlistId) => ipcRenderer.invoke('delete-playlist', playlistId),
  addToPlaylist: (playlistId, item) => ipcRenderer.invoke('add-to-playlist', playlistId, item),
  removeFromPlaylist: (playlistId, itemId) =>
    ipcRenderer.invoke('remove-from-playlist', playlistId, itemId),
  movePlaylistItem: (playlistId, itemId, direction) =>
    ipcRenderer.invoke('move-playlist-item', playlistId, itemId, direction),
  importYouTubeUrl: (playlistId, url) => ipcRenderer.invoke('import-youtube-url', playlistId, url),
  exportPlaylists: () => ipcRenderer.invoke('export-playlists'),
  importPlaylists: () => ipcRenderer.invoke('import-playlists'),

  // Mode Hors Ligne
  getOfflineStatus: () => ipcRenderer.invoke('offline-status'),
  installYtDlp: () => ipcRenderer.invoke('offline-install-ytdlp'),
  downloadOffline: (item) => ipcRenderer.invoke('offline-download', item),
  downloadOfflineUrl: (url) => ipcRenderer.invoke('offline-download-url', url),
  cancelOfflineDownload: (itemId) => ipcRenderer.invoke('offline-cancel', itemId),
  deleteOfflineItem: (itemId) => ipcRenderer.invoke('offline-delete', itemId),
  openOfflineFolder: () => ipcRenderer.invoke('offline-open-folder'),
  onOfflineProgress: (callback) => {
    ipcRenderer.on('offline-download-progress', (event, progress) => callback(progress));
  },
  onYtDlpInstallProgress: (callback) => {
    ipcRenderer.on('offline-ytdlp-progress', (event, progress) => callback(progress));
  },

  // Synchronisation navigateur compagnon
  getSyncInfo: () => ipcRenderer.invoke('get-sync-info'),
  openExtensionFolder: (browserType) => ipcRenderer.invoke('open-extension-folder', browserType),
  onExtensionStatusChanged: (callback) => {
    ipcRenderer.on('extension-status-changed', (event, status) => callback(status));
  },

  // Ouverture externe & fenêtre Watch secours
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openWatchWindow: (videoId) => ipcRenderer.invoke('open-watch-window', videoId),
});
