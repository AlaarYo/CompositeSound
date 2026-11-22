const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FAVORITES_PLAYLIST_ID = 'pl_favorites';

function ensureParentDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function buildItemSnapshot(item) {
  return {
    id: String(item.id),
    type: item.type || (/^(PL|RD|OLAK5uy_)/.test(String(item.id || '')) ? 'playlist' : 'video'),
    seedVideoId: item.seedVideoId || null,
    titre: String(item.titre || item.title || 'Sans titre').trim(),
    channel: String(item.channel || item.author || '').trim(),
    thumbnail: String(item.thumbnail || '').trim(),
    duree_secondes: Number(item.duree_secondes) || 0,
    durationText: String(item.durationText || ''),
    vues: Number(item.vues) || 0,
    viewsText: String(item.viewsText || ''),
    contentKind: item.contentKind || 'track',
    description: String(item.description || ''),
    sommaire: Array.isArray(item.sommaire) ? item.sommaire : [],
    ambiance: item.ambiance || null,
    moods: Array.isArray(item.moods) ? item.moods : [],
    energie: item.energie || null,
    voix: item.voix || null,
    genres: Array.isArray(item.genres) ? item.genres : [],
    mots_cles: Array.isArray(item.mots_cles) ? item.mots_cles : [],
    addedAt: item.addedAt || item.savedAt || Date.now(),
  };
}

function createDefaultStore(initialFavItems = []) {
  const now = Date.now();
  return {
    version: 1,
    playlists: [
      {
        id: FAVORITES_PLAYLIST_ID,
        name: 'Favoris',
        description: 'Vos playlists et morceaux favoris enregistrés',
        isSystem: true,
        createdAt: now,
        updatedAt: now,
        items: initialFavItems.map(buildItemSnapshot),
      },
    ],
  };
}

function savePlaylistsData(filePath, data) {
  ensureParentDir(filePath);
  const tmpPath = `${filePath}.tmp`;
  const bakPath = `${filePath}.bak`;
  if (fs.existsSync(filePath)) {
    try {
      JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      fs.copyFileSync(filePath, bakPath);
    } catch {
      // Ne pas écraser un .bak sain avec un fichier corrompu
    }
  }
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
  return data;
}

/**
 * Charge les playlists internes depuis JSON, avec migration automatique de legacy favorites.json.
 */
function loadPlaylistsData(filePath, legacyFavoritesPath = null) {
  const bakPath = `${filePath}.bak`;
  for (const candidate of [filePath, bakPath]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
      if (parsed && Array.isArray(parsed.playlists)) {
        const hasFav = parsed.playlists.some((p) => p.id === FAVORITES_PLAYLIST_ID);
        if (!hasFav) {
          parsed.playlists.unshift(createDefaultStore().playlists[0]);
          savePlaylistsData(filePath, parsed);
        } else if (candidate === bakPath) {
          savePlaylistsData(filePath, parsed);
        }
        return parsed;
      }
    } catch {
      // Essayer .bak ou recréer
    }
  }

  let migratedFavs = [];
  if (legacyFavoritesPath && fs.existsSync(legacyFavoritesPath)) {
    try {
      const rawFavs = JSON.parse(fs.readFileSync(legacyFavoritesPath, 'utf-8'));
      if (Array.isArray(rawFavs)) {
        migratedFavs = rawFavs.filter((f) => f && f.id);
      }
    } catch {
      migratedFavs = [];
    }
  }

  const store = createDefaultStore(migratedFavs);
  savePlaylistsData(filePath, store);
  return store;
}

function createPlaylist(filePath, { name, description = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Le nom de la playlist est requis.');

  const data = loadPlaylistsData(filePath);
  const now = Date.now();
  const playlist = {
    id: `pl_${crypto.randomBytes(6).toString('hex')}`,
    name: cleanName.slice(0, 80),
    description: String(description || '').trim().slice(0, 240),
    isSystem: false,
    createdAt: now,
    updatedAt: now,
    items: [],
  };
  data.playlists.push(playlist);
  savePlaylistsData(filePath, data);
  return { playlist, playlists: data.playlists };
}

function renamePlaylist(filePath, playlistId, { name, description }) {
  const data = loadPlaylistsData(filePath);
  const pl = data.playlists.find((p) => p.id === playlistId);
  if (!pl) throw new Error('Playlist introuvable.');
  if (pl.isSystem) throw new Error('La playlist système Favoris ne peut pas être renommée.');

  const cleanName = String(name || '').trim();
  if (cleanName) pl.name = cleanName.slice(0, 80);
  if (typeof description === 'string') pl.description = description.trim().slice(0, 240);
  pl.updatedAt = Date.now();

  savePlaylistsData(filePath, data);
  return { playlist: pl, playlists: data.playlists };
}

function deletePlaylist(filePath, playlistId) {
  const data = loadPlaylistsData(filePath);
  const idx = data.playlists.findIndex((p) => p.id === playlistId);
  if (idx === -1) throw new Error('Playlist introuvable.');
  if (data.playlists[idx].isSystem) {
    throw new Error('La playlist système Favoris ne peut pas être supprimée.');
  }

  data.playlists.splice(idx, 1);
  savePlaylistsData(filePath, data);
  return { playlists: data.playlists };
}

function addItemToPlaylist(filePath, playlistId, item) {
  if (!item || !item.id) throw new Error('Élément invalide.');
  const data = loadPlaylistsData(filePath);
  const pl = data.playlists.find((p) => p.id === playlistId);
  if (!pl) throw new Error('Playlist introuvable.');

  const snapshot = buildItemSnapshot(item);
  const existingIdx = pl.items.findIndex((it) => it.id === snapshot.id);
  if (existingIdx >= 0) {
    pl.items[existingIdx] = {
      ...pl.items[existingIdx],
      ...snapshot,
      addedAt: pl.items[existingIdx].addedAt || snapshot.addedAt,
    };
  } else {
    pl.items.unshift(snapshot);
  }
  pl.updatedAt = Date.now();

  savePlaylistsData(filePath, data);
  return { playlist: pl, playlists: data.playlists, added: existingIdx === -1 };
}

function removeItemFromPlaylist(filePath, playlistId, itemId) {
  const data = loadPlaylistsData(filePath);
  const pl = data.playlists.find((p) => p.id === playlistId);
  if (!pl) throw new Error('Playlist introuvable.');

  pl.items = pl.items.filter((it) => it.id !== itemId);
  pl.updatedAt = Date.now();

  savePlaylistsData(filePath, data);
  return { playlist: pl, playlists: data.playlists };
}

function moveItemInPlaylist(filePath, playlistId, itemId, direction) {
  const data = loadPlaylistsData(filePath);
  const pl = data.playlists.find((p) => p.id === playlistId);
  if (!pl) throw new Error('Playlist introuvable.');

  const idx = pl.items.findIndex((it) => it.id === itemId);
  const targetIdx = idx + (direction < 0 ? -1 : 1);
  if (idx < 0 || targetIdx < 0 || targetIdx >= pl.items.length) {
    return { playlist: pl, playlists: data.playlists, moved: false };
  }

  const [item] = pl.items.splice(idx, 1);
  pl.items.splice(targetIdx, 0, item);
  pl.updatedAt = Date.now();

  savePlaylistsData(filePath, data);
  return { playlist: pl, playlists: data.playlists, moved: true };
}

function toggleFavoriteItem(filePath, item, legacyFavoritesPath = null) {
  if (!item || !item.id) throw new Error('Élément invalide.');
  const targetId = String(item.id);
  const data = loadPlaylistsData(filePath, legacyFavoritesPath);
  const favPl = data.playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
  const exists = favPl.items.some((it) => String(it.id) === targetId);

  if (exists) {
    favPl.items = favPl.items.filter((it) => String(it.id) !== targetId);
  } else {
    favPl.items.unshift(buildItemSnapshot(item));
  }
  favPl.updatedAt = Date.now();
  savePlaylistsData(filePath, data);

  return {
    isFavorite: !exists,
    favorites: favPl.items,
    playlists: data.playlists,
  };
}

function exportPlaylistsJson(filePath) {
  const data = loadPlaylistsData(filePath);
  return JSON.stringify(data, null, 2);
}

function importPlaylistsJson(filePath, rawJson) {
  let incoming;
  try {
    incoming = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : rawJson;
  } catch {
    throw new Error('Fichier JSON de playlists invalide.');
  }
  if (!incoming || !Array.isArray(incoming.playlists)) {
    throw new Error('Format de sauvegarde de playlists invalide.');
  }

  const current = loadPlaylistsData(filePath);
  let importedCount = 0;

  for (const pl of incoming.playlists) {
    if (!pl || typeof pl.name !== 'string' || !pl.name.trim() || !Array.isArray(pl.items)) continue;
    const cleanName = pl.name.trim();

    if (pl.id === FAVORITES_PLAYLIST_ID || pl.isSystem) {
      const fav = current.playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID);
      const existingIds = new Set(fav.items.map((i) => i.id));
      for (const it of pl.items) {
        if (it && it.id && !existingIds.has(it.id)) {
          fav.items.push(buildItemSnapshot(it));
          existingIds.add(it.id);
          importedCount++;
        }
      }
      fav.updatedAt = Date.now();
      continue;
    }

    const existing = current.playlists.find(
      (p) => p.id === pl.id || p.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (existing) {
      const existingIds = new Set(existing.items.map((i) => i.id));
      for (const it of pl.items) {
        if (it && it.id && !existingIds.has(it.id)) {
          existing.items.push(buildItemSnapshot(it));
          existingIds.add(it.id);
          importedCount++;
        }
      }
      existing.updatedAt = Date.now();
    } else {
      const now = Date.now();
      const seenIds = new Set();
      const validItems = [];
      for (const it of pl.items) {
        if (it && it.id && !seenIds.has(it.id)) {
          seenIds.add(it.id);
          validItems.push(buildItemSnapshot(it));
        }
      }
      current.playlists.push({
        id: `pl_${crypto.randomBytes(6).toString('hex')}`,
        name: cleanName.slice(0, 80),
        description: String(pl.description || '').trim().slice(0, 240),
        isSystem: false,
        createdAt: pl.createdAt || now,
        updatedAt: now,
        items: validItems,
      });
      importedCount += validItems.length;
    }
  }

  savePlaylistsData(filePath, current);
  return { playlists: current.playlists, importedCount };
}

/**
 * Parse une URL YouTube (watch, youtu.be, playlist, shorts, embed, live, music.youtube.com).
 */
function parseYouTubeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) {
    return { type: 'video', id: raw, seedVideoId: null };
  }
  if (/^(PL|RD|OLAK5uy_)[a-zA-Z0-9_-]+$/.test(raw)) {
    return { type: 'playlist', id: raw, seedVideoId: null };
  }

  let url;
  try {
    url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'youtu.be') {
    const vid = url.pathname.replace(/^\/+/, '').split('/')[0];
    const list = url.searchParams.get('list');
    if (list && !vid) return { type: 'playlist', id: list, seedVideoId: null };
    if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
      return { type: 'video', id: vid, seedVideoId: null, playlistId: list || null };
    }
    return null;
  }

  if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    const v = url.searchParams.get('v');
    const list = url.searchParams.get('list');

    if (url.pathname.startsWith('/playlist') && list) {
      return { type: 'playlist', id: list, seedVideoId: null };
    }
    const pathMatch = url.pathname.match(/^\/(?:shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
    if (pathMatch) {
      return { type: 'video', id: pathMatch[1], seedVideoId: null, playlistId: list || null };
    }
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
      return { type: 'video', id: v, seedVideoId: null, playlistId: list || null };
    }
    if (list) {
      return { type: 'playlist', id: list, seedVideoId: null };
    }
  }

  return null;
}

module.exports = {
  FAVORITES_PLAYLIST_ID,
  buildItemSnapshot,
  loadPlaylistsData,
  savePlaylistsData,
  createPlaylist,
  renamePlaylist,
  deletePlaylist,
  addItemToPlaylist,
  removeItemFromPlaylist,
  moveItemInPlaylist,
  toggleFavoriteItem,
  exportPlaylistsJson,
  importPlaylistsJson,
  parseYouTubeUrl,
};
