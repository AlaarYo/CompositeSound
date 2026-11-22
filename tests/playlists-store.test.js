const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  FAVORITES_PLAYLIST_ID,
  loadPlaylistsData,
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
} = require('../src/playlists-store');

function createTmpPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-playlists-test-'));
  return {
    dir,
    playlistsPath: path.join(dir, 'playlists.json'),
    legacyFavPath: path.join(dir, 'favorites.json'),
  };
}

test('loadPlaylistsData migre automatiquement favorites.json vers la playlist système Favoris', () => {
  const { dir, playlistsPath, legacyFavPath } = createTmpPaths();
  try {
    fs.writeFileSync(
      legacyFavPath,
      JSON.stringify([{ id: 'abc12345678', titre: 'Old Fav Mix', channel: 'mai' }]),
      'utf-8'
    );

    const store = loadPlaylistsData(playlistsPath, legacyFavPath);
    assert.equal(store.playlists.length, 1);
    assert.equal(store.playlists[0].id, FAVORITES_PLAYLIST_ID);
    assert.equal(store.playlists[0].isSystem, true);
    assert.equal(store.playlists[0].items.length, 1);
    assert.equal(store.playlists[0].items[0].titre, 'Old Fav Mix');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CRUD complet des playlists internes, ordre des morceaux et protection Favoris', () => {
  const { dir, playlistsPath } = createTmpPaths();
  try {
    loadPlaylistsData(playlistsPath);

    assert.throws(() => deletePlaylist(playlistsPath, FAVORITES_PLAYLIST_ID));
    assert.throws(() => renamePlaylist(playlistsPath, FAVORITES_PLAYLIST_ID, { name: 'Autre' }));

    const created = createPlaylist(playlistsPath, { name: 'Nuit Jazz', description: 'Mixes calmes' });
    const plId = created.playlist.id;
    assert.equal(created.playlists.length, 2);

    renamePlaylist(playlistsPath, plId, { name: 'Nuit Jazz & Bossa' });
    addItemToPlaylist(playlistsPath, plId, { id: 'vid_1', titre: 'Mix 1' });
    addItemToPlaylist(playlistsPath, plId, { id: 'vid_2', titre: 'Mix 2' });
    // Déduplication par id
    const dup = addItemToPlaylist(playlistsPath, plId, { id: 'vid_1', titre: 'Mix 1 Updated' });
    assert.equal(dup.added, false);
    assert.equal(dup.playlist.items.length, 2);

    // Ordre initial: [vid_2, vid_1] (unshift)
    assert.equal(dup.playlist.items[0].id, 'vid_2');
    const moved = moveItemInPlaylist(playlistsPath, plId, 'vid_1', -1);
    assert.equal(moved.moved, true);
    assert.equal(moved.playlist.items[0].id, 'vid_1');

    const removed = removeItemFromPlaylist(playlistsPath, plId, 'vid_2');
    assert.equal(removed.playlist.items.length, 1);

    const favRes = toggleFavoriteItem(playlistsPath, { id: 'vid_9', titre: 'Fav Track' });
    assert.equal(favRes.isFavorite, true);
    assert.equal(favRes.favorites.length, 1);

    const exported = exportPlaylistsJson(playlistsPath);
    const { dir: dir2, playlistsPath: playlistsPath2 } = createTmpPaths();
    try {
      const imp = importPlaylistsJson(playlistsPath2, exported);
      assert.ok(imp.importedCount >= 2);
      assert.equal(imp.playlists.length, 2);
      assert.equal(imp.playlists[1].name, 'Nuit Jazz & Bossa');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }

    const afterDelete = deletePlaylist(playlistsPath, plId);
    assert.equal(afterDelete.playlists.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseYouTubeUrl extrait vidéo, playlist, youtu.be et ID brut', () => {
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=6rJILu9fF8c'), {
    type: 'video',
    id: '6rJILu9fF8c',
    seedVideoId: null,
    playlistId: null,
  });

  assert.deepEqual(parseYouTubeUrl('https://youtu.be/6rJILu9fF8c?t=42'), {
    type: 'video',
    id: '6rJILu9fF8c',
    seedVideoId: null,
    playlistId: null,
  });

  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/playlist?list=PLH1TkRvPd30PGvtL-YK0'), {
    type: 'playlist',
    id: 'PLH1TkRvPd30PGvtL-YK0',
    seedVideoId: null,
  });

  assert.deepEqual(parseYouTubeUrl('https://music.youtube.com/watch?v=6rJILu9fF8c&list=RDAMVM6rJILu9fF8c'), {
    type: 'video',
    id: '6rJILu9fF8c',
    seedVideoId: null,
    playlistId: 'RDAMVM6rJILu9fF8c',
  });

  assert.deepEqual(parseYouTubeUrl('6rJILu9fF8c'), {
    type: 'video',
    id: '6rJILu9fF8c',
    seedVideoId: null,
  });

  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/live/6rJILu9fF8c'), {
    type: 'video',
    id: '6rJILu9fF8c',
    seedVideoId: null,
    playlistId: null,
  });

  assert.equal(parseYouTubeUrl('https://evil-youtube.com/watch?v=6rJILu9fF8c'), null);
  assert.equal(parseYouTubeUrl('not a url'), null);
});

test('loadPlaylistsData récupère depuis .bak si playlists.json corrompu et toggleFavoriteItem retire bien', () => {
  const { toggleFavoriteItem } = require('../src/playlists-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-pl-bak-'));
  const plPath = path.join(dir, 'playlists.json');
  try {
    const added = toggleFavoriteItem(plPath, { id: 'vid1', titre: 'Track 1' });
    assert.equal(added.isFavorite, true);
    assert.equal(added.favorites.length, 1);

    const added2 = toggleFavoriteItem(plPath, { id: 'vid2', titre: 'Track 2' });
    assert.equal(added2.favorites.length, 2);

    // Simuler corruption de playlists.json -> doit restaurer depuis .bak
    fs.writeFileSync(plPath, '{corrompu', 'utf-8');
    const recovered = loadPlaylistsData(plPath);
    assert.equal(recovered.playlists[0].items.length, 1);

    const removed = toggleFavoriteItem(plPath, { id: 'vid1' });
    assert.equal(removed.isFavorite, false);
    assert.equal(removed.favorites.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
