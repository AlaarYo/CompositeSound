const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { parseTracklistFromText } = require('./youtube-service');

const MIME_TYPES = {
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.opus': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

function sanitizeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function sanitizeFilenamePart(str, maxLen = 80) {
  return String(str || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

/**
 * Construit un nom de fichier lisible et sûr sous Windows :
 * "<Titre> - <Chaîne> [<id>].<ext>"
 */
function buildSafeAudioFilename(title, channel, id, ext) {
  const cleanTitle = sanitizeFilenamePart(title, 80) || 'Audio';
  const cleanChannel = sanitizeFilenamePart(channel, 40);
  const safeId = sanitizeId(id);
  const cleanExt = String(ext || 'webm').replace(/^\./, '');
  const base =
    cleanChannel && cleanChannel.toLowerCase() !== 'youtube'
      ? `${cleanTitle} - ${cleanChannel}`
      : cleanTitle;
  return `${base} [${safeId}].${cleanExt}`;
}

function resolveOfflineAudioPath(offlineDir, musicsDir, item) {
  if (!item || !item.id || !item.audioFile) return null;
  if (musicsDir) {
    const exportedPath = path.join(musicsDir, path.basename(item.audioFile));
    if (fs.existsSync(exportedPath)) return exportedPath;
  }
  const legacyPath = path.join(offlineDir, sanitizeId(item.id), path.basename(item.audioFile));
  if (fs.existsSync(legacyPath)) return legacyPath;
  return null;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function formatSecondsToTimestamp(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function getIndexPath(offlineDir) {
  return path.join(offlineDir, 'index.json');
}

function loadOfflineIndex(offlineDir) {
  const indexPath = getIndexPath(offlineDir);
  const bakPath = `${indexPath}.bak`;
  for (const candidate of [indexPath, bakPath]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
      if (parsed && Array.isArray(parsed.items)) {
        return parsed;
      }
    } catch {
      // Essayer le fichier suivant (.bak)
    }
  }
  return { version: 1, items: [] };
}

function saveOfflineIndex(offlineDir, data) {
  ensureDir(offlineDir);
  const indexPath = getIndexPath(offlineDir);
  const tmpPath = `${indexPath}.tmp`;
  const bakPath = `${indexPath}.bak`;
  if (fs.existsSync(indexPath)) {
    try {
      JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
      fs.copyFileSync(indexPath, bakPath);
    } catch {
      // Ne pas écraser un .bak potentiellement sain par un fichier corrompu
    }
  }
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, indexPath);
  return data;
}

function getOfflineItems(offlineDir, musicsDir = null) {
  const index = loadOfflineIndex(offlineDir);
  return index.items.filter((it) => Boolean(resolveOfflineAudioPath(offlineDir, musicsDir, it)));
}

function getOfflineStats(offlineDir, musicsDir = null) {
  const items = getOfflineItems(offlineDir, musicsDir);
  let totalBytes = 0;
  for (const it of items) {
    totalBytes += Number(it.fileSize) || 0;
  }
  return {
    count: items.length,
    totalBytes,
  };
}

function resolveBinaryPath(binDir, baseName) {
  const exeName = process.platform === 'win32' ? `${baseName}.exe` : baseName;
  if (binDir) {
    const localBin = path.join(binDir, exeName);
    if (fs.existsSync(localBin)) return localBin;
  }

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveYtDlpPath(binDir) {
  return resolveBinaryPath(binDir, 'yt-dlp');
}

function resolveFfmpegPath(binDir) {
  return resolveBinaryPath(binDir, 'ffmpeg');
}

function checkBinaryVersion(binPath, args) {
  return new Promise((resolve) => {
    if (!binPath) {
      resolve({ installed: false, path: null, version: null });
      return;
    }
    execFile(binPath, args, { timeout: 5000, encoding: 'utf-8' }, (err, stdout) => {
      if (err) {
        resolve({ installed: false, path: binPath, version: null });
        return;
      }
      const firstLine = String(stdout || '').split(/\r?\n/)[0].trim();
      resolve({
        installed: true,
        path: binPath,
        version: firstLine || 'ok',
      });
    });
  });
}

function checkYtDlpStatus(binDir) {
  return checkBinaryVersion(resolveYtDlpPath(binDir), ['--version']);
}

function checkFfmpegStatus(binDir) {
  return checkBinaryVersion(resolveFfmpegPath(binDir), ['-version']);
}

async function downloadStreamToFile(url, destPath, onChunkProgress = null) {
  const fetchOpts = { redirect: 'follow' };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    fetchOpts.signal = AbortSignal.timeout(120000);
  }
  const res = await fetch(url, fetchOpts);
  if (!res.ok || !res.body) {
    throw new Error(`Téléchargement impossible (HTTP ${res.status})`);
  }

  const totalBytes = Number(res.headers.get('content-length')) || 0;
  let receivedBytes = 0;
  const fileStream = fs.createWriteStream(destPath);
  let streamErr = null;
  fileStream.on('error', (err) => {
    streamErr = err;
  });
  const reader = res.body.getReader();

  try {
    while (true) {
      if (streamErr) throw streamErr;
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        receivedBytes += value.byteLength;
        const canContinue = fileStream.write(value);
        if (!canContinue) {
          await new Promise((resolve, reject) => {
            const onDrain = () => {
              cleanup();
              resolve();
            };
            const onError = (err) => {
              cleanup();
              reject(err);
            };
            const onClose = () => {
              cleanup();
              resolve();
            };
            const cleanup = () => {
              fileStream.off('drain', onDrain);
              fileStream.off('error', onError);
              fileStream.off('close', onClose);
            };
            fileStream.once('drain', onDrain);
            fileStream.once('error', onError);
            fileStream.once('close', onClose);
          });
        }
        if (typeof onChunkProgress === 'function') {
          onChunkProgress(receivedBytes, totalBytes);
        }
      }
    }
    if (streamErr) throw streamErr;
    await new Promise((resolve, reject) => {
      fileStream.end((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    await new Promise((resolve) => {
      if (fileStream.destroyed || fileStream.closed) return resolve();
      fileStream.once('close', resolve);
      fileStream.destroy();
    });
    throw err;
  }
}

async function installYtDlp(binDir, onProgress = null) {
  ensureDir(binDir);
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${exeName}`;
  const targetPath = path.join(binDir, exeName);
  const tmpPath = `${targetPath}.tmp`;

  try {
    await downloadStreamToFile(url, tmpPath, (receivedBytes, totalBytes) => {
      if (typeof onProgress === 'function') {
        const percent = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null;
        onProgress({ percent, receivedBytes, totalBytes });
      }
    });

    if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    fs.renameSync(tmpPath, targetPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(targetPath, 0o755);
    }

    return await checkYtDlpStatus(binDir);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignorer
      }
    }
    throw err;
  }
}

async function installFfmpeg(binDir, onProgress = null) {
  ensureDir(binDir);
  if (process.platform !== 'win32') {
    throw new Error('Installez ffmpeg via votre gestionnaire de paquets (apt/brew).');
  }

  const url =
    'https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';
  const zipPath = path.join(binDir, 'ffmpeg-win64.zip.tmp');

  try {
    await downloadStreamToFile(url, zipPath, (receivedBytes, totalBytes) => {
      if (typeof onProgress === 'function') {
        const percent =
          totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null;
        onProgress({ tool: 'ffmpeg', percent, receivedBytes, totalBytes });
      }
    });

    // Extraire uniquement ffmpeg.exe et ffprobe.exe dans binDir
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
      `$zip = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}');`,
      'foreach ($entry in $zip.Entries) {',
      '  if ($entry.Name -eq "ffmpeg.exe" -or $entry.Name -eq "ffprobe.exe") {',
      `    $dest = Join-Path '${binDir.replace(/'/g, "''")}' $entry.Name;`,
      '    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true);',
      '  }',
      '}',
      '$zip.Dispose();',
    ].join(' ');

    await new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 60000, windowsHide: true },
        (err) => (err ? reject(err) : resolve())
      );
    });

    return await checkFfmpegStatus(binDir);
  } finally {
    if (fs.existsSync(zipPath)) {
      try {
        fs.unlinkSync(zipPath);
      } catch {
        // Ignorer
      }
    }
  }
}

/**
 * Parse une ligne de progression yt-dlp (`[download]  45.2% of ~62.34MiB at  3.20MiB/s ETA 00:12`).
 */
function parseYtDlpProgressLine(line) {
  const str = String(line || '');
  const m = str.match(/\[download\]\s+(\d+(?:\.\d+)?)%/i);
  if (!m) return null;

  const percent = Math.min(100, Math.max(0, parseFloat(m[1])));
  const sizeMatch = str.match(/\bof\s+~?\s*([0-9.]+\s*[KMGTP]?i?B)/i);
  const speedMatch = str.match(/\bat\s+([0-9.]+\s*[KMGTP]?i?B\/s)/i);
  const etaMatch = str.match(/\bETA\s+([0-9:]+)/i);

  return {
    percent,
    sizeText: sizeMatch ? sizeMatch[1].replace(/\s+/g, '') : '',
    speedText: speedMatch ? speedMatch[1].replace(/\s+/g, '') : '',
    etaText: etaMatch ? etaMatch[1] : '',
  };
}

/**
 * Construit les métadonnées locales (chapitres, timecodes, pochette, codec).
 */
function buildOfflineMetadata(item, infoJson, fileInfo) {
  let sommaire = [];

  if (infoJson && Array.isArray(infoJson.chapters) && infoJson.chapters.length > 0) {
    sommaire = infoJson.chapters
      .filter((ch) => ch && typeof ch.start_time === 'number' && ch.title)
      .map((ch) => {
        const seconds = Math.max(0, Math.floor(ch.start_time));
        return {
          time: formatSecondsToTimestamp(seconds),
          seconds,
          title: String(ch.title).trim(),
        };
      });
  }

  if (sommaire.length === 0) {
    const desc = (infoJson && infoJson.description) || (item && item.description) || '';
    const parsed = parseTracklistFromText(desc);
    if (parsed.length > 0) {
      sommaire = parsed;
    } else if (item && Array.isArray(item.sommaire) && item.sommaire.length > 0) {
      sommaire = item.sommaire;
    }
  }

  const duree_secondes =
    Math.round(Number(infoJson && infoJson.duration)) || Number(item && item.duree_secondes) || 0;

  return {
    id: String(item.id),
    type: 'video',
    titre: String((item && item.titre) || (infoJson && infoJson.title) || 'Sans titre').trim(),
    channel: String(
      (item && item.channel) ||
        (infoJson && (infoJson.uploader || infoJson.channel)) ||
        'YouTube'
    ).trim(),
    duree_secondes,
    vues: Number((infoJson && infoJson.view_count) || (item && item.vues) || 0),
    contentKind: (item && item.contentKind) || 'playlist-video',
    description: String((infoJson && infoJson.description) || (item && item.description) || ''),
    sommaire,
    ambiance: (item && item.ambiance) || null,
    moods: Array.isArray(item && item.moods) ? item.moods : [],
    energie: (item && item.energie) || null,
    voix: (item && item.voix) || null,
    genres: Array.isArray(item && item.genres) ? item.genres : [],
    mots_cles: Array.isArray(item && item.mots_cles) ? item.mots_cles : [],
    audioFile: fileInfo.audioFile,
    thumbFile: fileInfo.thumbFile || null,
    audioCodec: (infoJson && infoJson.acodec) || fileInfo.ext || '',
    audioBitrate: (infoJson && infoJson.abr) || null,
    fileSize: Number(fileInfo.size) || 0,
    downloadedAt: Date.now(),
  };
}

function deleteOfflineItem(offlineDir, itemId, musicsDir = null) {
  const index = loadOfflineIndex(offlineDir);
  const existing = index.items.find((it) => it.id === itemId);

  if (existing && existing.audioFile && musicsDir) {
    const exportedPath = path.join(musicsDir, path.basename(existing.audioFile));
    if (fs.existsSync(exportedPath)) {
      try {
        fs.unlinkSync(exportedPath);
      } catch {
        // Ignorer
      }
    }
  }

  const safeId = sanitizeId(itemId);
  const itemDir = path.join(offlineDir, safeId);
  if (fs.existsSync(itemDir)) {
    try {
      fs.rmSync(itemDir, { recursive: true, force: true });
    } catch {
      // Ignorer si verrouillé temporairement sous Windows
    }
  }

  index.items = index.items.filter((it) => it.id !== itemId);
  saveOfflineIndex(offlineDir, index);
  return {
    items: getOfflineItems(offlineDir, musicsDir),
    stats: getOfflineStats(offlineDir, musicsDir),
  };
}

/**
 * Construit les arguments yt-dlp pour télécharger en MP3 haute qualité (VBR ~245-320 kbps)
 * avec un maximum de métadonnées ID3v2 (titre, artiste, date, description, pochette, chapitres).
 */
function buildYtDlpMp3Args({ itemDir, videoId, ffmpegPath }) {
  const args = [
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '0',
    '--no-playlist',
    '--newline',
    '--no-part',
    '--embed-metadata',
    '--embed-thumbnail',
    '--embed-chapters',
    '--convert-thumbnails',
    'jpg',
    '--write-info-json',
    '--write-thumbnail',
    '--parse-metadata',
    '%(uploader,channel)s:%(artist)s',
    '--parse-metadata',
    '%(title)s:%(album)s',
    '-o',
    path.join(itemDir, 'audio.%(ext)s'),
  ];

  if (ffmpegPath) {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }

  args.push(`https://www.youtube.com/watch?v=${videoId}`);
  return args;
}

function createOfflineDownloader({ offlineDir, musicsDir = null, binDir, onProgress }) {
  const queue = [];
  const activeProcesses = new Map();
  const activeStatus = new Map();
  let running = false;

  function emit(state) {
    if (state.status === 'done' || state.status === 'error' || state.status === 'cancelled') {
      activeStatus.delete(state.id);
    } else {
      activeStatus.set(state.id, state);
    }
    if (typeof onProgress === 'function') {
      onProgress(state);
    }
  }

  async function processQueue() {
    if (running) return;
    running = true;

    while (queue.length > 0) {
      const job = queue.shift();
      if (job.cancelled) continue;

      try {
        await runSingleDownload(job);
      } catch (err) {
        if (!job.cancelled) {
          emit({
            id: job.item.id,
            titre: job.item.titre,
            status: 'error',
            percent: 0,
            error: err.message || 'Échec du téléchargement',
          });
        }
      }
    }

    running = false;
  }

  async function runSingleDownload(job) {
    const item = job.item;
    const id = String(item.id);
    const binPath = resolveYtDlpPath(binDir);
    if (!binPath) {
      throw new Error('yt-dlp est introuvable. Installez les outils depuis la vue Hors ligne.');
    }
    const ffmpegPath = resolveFfmpegPath(binDir);
    if (!ffmpegPath) {
      throw new Error('ffmpeg est requis pour convertir en MP3 avec métadonnées. Cliquez sur « Installer outils MP3 » dans Hors ligne.');
    }

    const safeId = sanitizeId(id);
    const itemDir = path.join(offlineDir, safeId);
    ensureDir(itemDir);

    // Nettoyage d'un éventuel reste précédent
    for (const f of fs.readdirSync(itemDir)) {
      fs.unlinkSync(path.join(itemDir, f));
    }

    emit({
      id,
      titre: item.titre,
      status: 'downloading',
      percent: 0,
      speedText: '',
      etaText: '',
      sizeText: '',
    });

    const args = buildYtDlpMp3Args({ itemDir, videoId: id, ffmpegPath });

    await new Promise((resolve, reject) => {
      const child = spawn(binPath, args, { windowsHide: true });
      activeProcesses.set(id, { child, job });

      let stderrTail = '';
      const handleOutput = (chunk) => {
        const lines = chunk.toString('utf-8').split(/\r?\n/);
        for (const line of lines) {
          const parsed = parseYtDlpProgressLine(line);
          if (parsed) {
            emit({
              id,
              titre: item.titre,
              status: 'downloading',
              ...parsed,
            });
          }
        }
      };

      child.stdout.on('data', handleOutput);
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-1500);
        handleOutput(chunk);
      });

      child.on('error', (err) => {
        activeProcesses.delete(id);
        reject(err);
      });

      child.on('close', (code) => {
        activeProcesses.delete(id);
        if (job.cancelled) {
          reject(new Error('Téléchargement annulé'));
          return;
        }
        if (code !== 0) {
          reject(new Error(stderrTail.trim() || `yt-dlp a quitté avec le code ${code}`));
          return;
        }
        resolve();
      });
    });

    emit({ id, titre: item.titre, status: 'finalizing', percent: 99 });

    const files = fs.readdirSync(itemDir);
    const audioExts = new Set(['.webm', '.m4a', '.mp4', '.opus', '.ogg', '.mp3', '.aac', '.wav']);
    const imageExts = new Set(['.jpg', '.jpeg', '.webp', '.png']);

    const rawAudio = files.find((f) => f.startsWith('audio.') && audioExts.has(path.extname(f).toLowerCase()));
    if (!rawAudio) {
      throw new Error('Fichier audio introuvable après téléchargement.');
    }
    const audioExt = path.extname(rawAudio).toLowerCase();
    const audioPath = path.join(itemDir, rawAudio);
    const stat = fs.statSync(audioPath);

    // Miniature locale
    let thumbFile = null;
    const rawThumb = files.find((f) => imageExts.has(path.extname(f).toLowerCase()));
    if (rawThumb) {
      const thumbExt = path.extname(rawThumb).toLowerCase();
      thumbFile = `thumb${thumbExt}`;
      fs.renameSync(path.join(itemDir, rawThumb), path.join(itemDir, thumbFile));
    } else if (item.thumbnail) {
      try {
        const imgRes = await fetch(item.thumbnail);
        if (imgRes.ok) {
          const buf = Buffer.from(await imgRes.arrayBuffer());
          thumbFile = 'thumb.jpg';
          fs.writeFileSync(path.join(itemDir, thumbFile), buf);
        }
      } catch {
        // Miniature optionnelle si offline
      }
    }

    // Lecture info.json puis suppression du fichier temporaire
    let infoJson = null;
    const infoFile = files.find((f) => f.endsWith('.info.json'));
    if (infoFile) {
      const infoPath = path.join(itemDir, infoFile);
      try {
        infoJson = JSON.parse(fs.readFileSync(infoPath, 'utf-8'));
      } catch {
        infoJson = null;
      }
      try {
        fs.unlinkSync(infoPath);
      } catch {
        // Ignorer
      }
    }

    const resolvedTitle = (item && item.titre) || (infoJson && infoJson.title) || 'Sans titre';
    const resolvedChannel =
      (item && item.channel) ||
      (infoJson && (infoJson.uploader || infoJson.channel)) ||
      '';

    let finalAudioFile = rawAudio;
    if (musicsDir) {
      ensureDir(musicsDir);
      finalAudioFile = buildSafeAudioFilename(resolvedTitle, resolvedChannel, id, audioExt);
      const targetAudioPath = path.join(musicsDir, finalAudioFile);
      if (fs.existsSync(targetAudioPath)) {
        try {
          fs.unlinkSync(targetAudioPath);
        } catch {
          // Ignorer
        }
      }
      try {
        fs.renameSync(audioPath, targetAudioPath);
      } catch (err) {
        if (err && err.code === 'EXDEV') {
          fs.copyFileSync(audioPath, targetAudioPath);
          fs.unlinkSync(audioPath);
        } else {
          throw err;
        }
      }
    }

    const meta = buildOfflineMetadata(item, infoJson, {
      audioFile: finalAudioFile,
      thumbFile,
      ext: audioExt.replace('.', '') || 'mp3',
      size: stat.size,
    });
    if (audioExt === '.mp3') {
      meta.audioCodec = 'mp3';
    }

    fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf-8');

    const index = loadOfflineIndex(offlineDir);
    index.items = [meta, ...index.items.filter((it) => it.id !== meta.id)];
    saveOfflineIndex(offlineDir, index);

    emit({
      id,
      titre: meta.titre,
      status: 'done',
      percent: 100,
      item: meta,
    });
  }

  function enqueueDownload(item) {
    if (!item || !item.id) throw new Error('Élément invalide.');
    if (item.type === 'playlist' || /^(PL|RD|OLAK5uy_)/.test(String(item.id))) {
      throw new Error(
        'Les playlists YouTube multi-vidéos ne peuvent pas être téléchargées d’un bloc : téléchargez les vidéos-playlists ou morceaux individuels.'
      );
    }

    const id = String(item.id);
    if (activeProcesses.has(id) || queue.some((j) => j.item.id === id && !j.cancelled)) {
      return { queued: false, alreadyActive: true };
    }

    queue.push({ item, cancelled: false });
    emit({ id, titre: item.titre, status: 'queued', percent: 0 });
    processQueue();
    return { queued: true };
  }

  function killChildTree(child) {
    if (!child) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      }
      child.kill();
    } catch {
      // Ignorer
    }
  }

  function cancelDownload(itemId) {
    const id = String(itemId);
    for (const j of queue) {
      if (j.item.id === id) {
        j.cancelled = true;
      }
    }
    const active = activeProcesses.get(id);
    if (active) {
      active.job.cancelled = true;
      killChildTree(active.child);
    }
    const safeDir = path.join(offlineDir, sanitizeId(id));
    if (fs.existsSync(safeDir)) {
      try {
        fs.rmSync(safeDir, { recursive: true, force: true });
      } catch {
        // Ignorer
      }
    }
    emit({ id, status: 'cancelled', percent: 0 });
    return true;
  }

  function cancelAll() {
    for (const j of queue) {
      j.cancelled = true;
    }
    for (const [, active] of activeProcesses.entries()) {
      active.job.cancelled = true;
      killChildTree(active.child);
    }
  }

  function getActiveDownloads() {
    return Array.from(activeStatus.values());
  }

  return {
    enqueueDownload,
    cancelDownload,
    cancelAll,
    getActiveDownloads,
  };
}

/**
 * Sert un fichier audio ou image local avec support complet des requêtes HTTP Range (206 Partial Content).
 */
function serveRangeFile(req, res, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Fichier introuvable');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Fichier introuvable');
    return;
  }

  const totalSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const baseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  };

  const rangeHeader = req.headers && req.headers.range;
  if (rangeHeader) {
    const match = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (match[1] === '' && match[2] === '')) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }

    let start = match[1] !== '' ? parseInt(match[1], 10) : 0;
    let end = match[2] !== '' ? parseInt(match[2], 10) : totalSize - 1;

    if (match[1] === '' && match[2] !== '') {
      // Suffix-byte-range-spec : bytes=-N
      const suffixLen = parseInt(match[2], 10);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    } else if (totalSize > 0 && end >= totalSize) {
      // RFC 7233/9110 : borner end à totalSize - 1
      end = totalSize - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= totalSize ||
      start > end ||
      totalSize === 0
    ) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Content-Length': chunkSize,
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': totalSize,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

module.exports = {
  sanitizeId,
  buildSafeAudioFilename,
  resolveOfflineAudioPath,
  loadOfflineIndex,
  getOfflineItems,
  getOfflineStats,
  resolveYtDlpPath,
  resolveFfmpegPath,
  checkYtDlpStatus,
  checkFfmpegStatus,
  installYtDlp,
  installFfmpeg,
  buildYtDlpMp3Args,
  parseYtDlpProgressLine,
  buildOfflineMetadata,
  deleteOfflineItem,
  createOfflineDownloader,
  serveRangeFile,
};
