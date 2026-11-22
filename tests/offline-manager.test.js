const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const {
  sanitizeId,
  buildSafeAudioFilename,
  resolveOfflineAudioPath,
  buildYtDlpMp3Args,
  parseYtDlpProgressLine,
  buildOfflineMetadata,
  loadOfflineIndex,
  getOfflineItems,
  getOfflineStats,
  deleteOfflineItem,
  serveRangeFile,
} = require('../src/offline-manager');

test('parseYtDlpProgressLine extrait pourcentage, taille, vitesse et ETA', () => {
  const p1 = parseYtDlpProgressLine(
    '[download]  45.2% of ~ 62.34MiB at  3.20MiB/s ETA 00:12'
  );
  assert.deepEqual(p1, {
    percent: 45.2,
    sizeText: '62.34MiB',
    speedText: '3.20MiB/s',
    etaText: '00:12',
  });

  const p2 = parseYtDlpProgressLine('[download] 100% of 18.50MiB in 00:04 at 4.62MiB/s');
  assert.equal(p2.percent, 100);
  assert.equal(p2.sizeText, '18.50MiB');

  assert.equal(parseYtDlpProgressLine('[info] Downloading 1 format(s): 251'), null);
});

test('buildOfflineMetadata privilégie les chapitres natifs puis la tracklist description', () => {
  const metaWithChapters = buildOfflineMetadata(
    { id: 'v1', titre: 'Det Mix', channel: 'nora', ambiance: 'Sombre' },
    {
      duration: 1500,
      acodec: 'opus',
      abr: 132,
      chapters: [
        { start_time: 0, title: 'Intro Theme' },
        { start_time: 125.4, title: 'Rainy Street' },
      ],
    },
    { audioFile: 'audio.webm', thumbFile: 'thumb.webp', ext: 'webm', size: 25000000 }
  );

  assert.equal(metaWithChapters.sommaire.length, 2);
  assert.deepEqual(metaWithChapters.sommaire[1], {
    time: '02:05',
    seconds: 125,
    title: 'Rainy Street',
  });
  assert.equal(metaWithChapters.audioCodec, 'opus');
  assert.equal(metaWithChapters.thumbFile, 'thumb.webp');

  const metaFromDesc = buildOfflineMetadata(
    { id: 'v2', titre: 'Mix Desc' },
    {
      duration: 600,
      description: '00:00 Track One\n03:30 Track Two\n07:00 Track Three',
    },
    { audioFile: 'audio.m4a', thumbFile: 'thumb.jpg', ext: 'm4a', size: 10000000 }
  );
  assert.equal(metaFromDesc.sommaire.length, 3);
  assert.equal(metaFromDesc.sommaire[2].seconds, 420);
});

test('gestion index offline et suppression propre sur disque', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-offline-test-'));
  try {
    const itemDir = path.join(dir, sanitizeId('vid_abc'));
    fs.mkdirSync(itemDir, { recursive: true });
    fs.writeFileSync(path.join(itemDir, 'audio.webm'), Buffer.alloc(1024));

    const indexPath = path.join(dir, 'index.json');
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        version: 1,
        items: [{ id: 'vid_abc', titre: 'Test Offline', audioFile: 'audio.webm', fileSize: 1024 }],
      }),
      'utf-8'
    );

    assert.equal(loadOfflineIndex(dir).items.length, 1);
    assert.equal(getOfflineItems(dir).length, 1);
    assert.deepEqual(getOfflineStats(dir), { count: 1, totalBytes: 1024 });

    const afterDel = deleteOfflineItem(dir, 'vid_abc');
    assert.equal(afterDel.items.length, 0);
    assert.equal(fs.existsSync(itemDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('serveRangeFile sert 200 complet, 206 Partial Content et 416 hors bornes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-range-test-'));
  const filePath = path.join(dir, 'audio.webm');
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  fs.writeFileSync(filePath, payload);

  const server = http.createServer((req, res) => {
    serveRangeFile(req, res, filePath);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const resFull = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(resFull.status, 200);
    assert.equal(resFull.headers.get('accept-ranges'), 'bytes');
    assert.equal(resFull.headers.get('content-type'), 'audio/webm');
    assert.equal(await resFull.text(), payload.toString());

    const resPartial = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Range: 'bytes=10-19' },
    });
    assert.equal(resPartial.status, 206);
    assert.equal(resPartial.headers.get('content-range'), `bytes 10-19/${payload.length}`);
    assert.equal(resPartial.headers.get('content-length'), '10');
    assert.equal(await resPartial.text(), 'ABCDEFGHIJ');

    const resInvalid = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Range: 'bytes=999-1000' },
    });
    assert.equal(resInvalid.status, 416);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildSafeAudioFilename et resolveOfflineAudioPath nomment et localisent proprement les musiques', () => {
  const name = buildSafeAudioFilename('70s Detective: Jazz / Noir?', 'nora', '6rJILu9fF8c', '.webm');
  assert.equal(name, '70s Detective Jazz Noir - nora [6rJILu9fF8c].webm');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-musics-dir-'));
  const offlineDir = path.join(dir, 'offline');
  const musicsDir = path.join(dir, 'Musiques_Hors_Ligne');
  fs.mkdirSync(musicsDir, { recursive: true });
  fs.writeFileSync(path.join(musicsDir, name), Buffer.alloc(64));

  try {
    const resolved = resolveOfflineAudioPath(offlineDir, musicsDir, {
      id: '6rJILu9fF8c',
      audioFile: name,
    });
    assert.equal(resolved, path.join(musicsDir, name));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildYtDlpMp3Args configure conversion MP3 haute qualité et métadonnées complètes', () => {
  const args = buildYtDlpMp3Args({
    itemDir: 'C:\\tmp\\v1',
    videoId: '6rJILu9fF8c',
    ffmpegPath: 'C:\\bin\\ffmpeg.exe',
  });
  assert.ok(args.includes('--audio-format'));
  assert.equal(args[args.indexOf('--audio-format') + 1], 'mp3');
  assert.ok(args.includes('--embed-metadata'));
  assert.ok(args.includes('--embed-thumbnail'));
  assert.ok(args.includes('--embed-chapters'));
  assert.ok(args.includes('--convert-thumbnails'));
  assert.ok(args.includes('--ffmpeg-location'));
  assert.equal(args[args.indexOf('--ffmpeg-location') + 1], 'C:\\bin');
});

test('serveRangeFile borne end >= totalSize (RFC 7233) et rejette bytes=- en 416', async () => {
  const http = require('http');
  const { serveRangeFile } = require('../src/offline-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-range-rfc-'));
  const filePath = path.join(dir, 'sample.mp3');
  fs.writeFileSync(filePath, Buffer.from('0123456789')); // 10 octets

  const server = http.createServer((req, res) => serveRangeFile(req, res, filePath));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const rClamped = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Range: 'bytes=5-9999' },
    });
    assert.equal(rClamped.status, 206);
    assert.equal(rClamped.headers.get('content-range'), 'bytes 5-9/10');
    assert.equal(await rClamped.text(), '56789');

    const rInvalid = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { Range: 'bytes=-' },
    });
    assert.equal(rInvalid.status, 416);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createOfflineDownloader rejette les playlists et loadOfflineIndex récupère via .bak', () => {
  const { createOfflineDownloader, loadOfflineIndex } = require('../src/offline-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-dl-unit-'));
  try {
    const dl = createOfflineDownloader({ offlineDir: dir, binDir: dir });
    assert.throws(() => dl.enqueueDownload({ id: 'PL12345', type: 'playlist', titre: 'Test' }));
    assert.deepEqual(dl.getActiveDownloads(), []);
    dl.cancelAll();

    // Test récupération .bak si index.json corrompu
    fs.writeFileSync(path.join(dir, 'index.json'), '{corrompu', 'utf-8');
    fs.writeFileSync(
      path.join(dir, 'index.json.bak'),
      JSON.stringify({ version: 1, items: [{ id: 'vid1', titre: 'Saved' }] }),
      'utf-8'
    );
    const loaded = loadOfflineIndex(dir);
    assert.equal(loaded.items.length, 1);
    assert.equal(loaded.items[0].id, 'vid1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
