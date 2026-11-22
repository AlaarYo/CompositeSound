'use strict';

const api = typeof browser !== 'undefined' ? browser : chrome;

const tokenInput = document.getElementById('token-input');
const portInput = document.getElementById('port-input');
const autoSyncInput = document.getElementById('auto-sync');
const silentRefreshInput = document.getElementById('silent-refresh');
const btnSync = document.getElementById('btn-sync');
const btnOpenYt = document.getElementById('btn-open-yt');
const statusBox = document.getElementById('status-box');
const lastSyncEl = document.getElementById('last-sync');
const dotApp = document.getElementById('dot-app');
const lblApp = document.getElementById('lbl-app');
const dotYt = document.getElementById('dot-yt');
const lblYt = document.getElementById('lbl-yt');

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.pane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    const target = document.getElementById(btn.dataset.tab);
    if (target) target.classList.add('active');
  });
});

function showStatus(ok, text) {
  statusBox.className = `status ${ok ? 'ok' : 'err'}`;
  statusBox.textContent = text;
}

function renderLastSync(ts, count) {
  if (!ts) {
    lastSyncEl.textContent = 'Aucune synchronisation effectuée pour le moment';
    return;
  }
  const dateStr = new Date(ts).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  lastSyncEl.textContent = `Dernière synchro à ${dateStr} (${count || 0} cookies)`;
}

async function refreshLiveStatus() {
  try {
    const st = await api.runtime.sendMessage({ type: 'get-live-status' });
    if (!st) return;
    if (st.appOnline) {
      dotApp.className = `dot ${st.appLoggedIn ? 'ok' : 'warn'}`;
      lblApp.textContent = st.appLoggedIn ? 'En ligne · Connecté' : 'En ligne · Non connecté';
    } else {
      dotApp.className = 'dot';
      lblApp.textContent = 'Fermée';
    }

    if (st.ytLoggedIn) {
      dotYt.className = 'dot ok';
      lblYt.textContent = 'Connecté';
      btnOpenYt.style.display = 'none';
    } else {
      dotYt.className = 'dot err';
      lblYt.textContent = 'Non connecté';
      btnOpenYt.style.display = 'block';
    }

    renderLastSync(st.lastSyncAt, st.lastSyncCount);
  } catch {
    // Ignorer
  }
}

async function init() {
  const stored = await api.storage.local.get([
    'token',
    'port',
    'autoSync',
    'silentRefresh',
    'lastSyncAt',
    'lastSyncCount',
  ]);
  if (stored.token) tokenInput.value = stored.token;
  if (stored.port) portInput.value = stored.port;
  autoSyncInput.checked = stored.autoSync !== false;
  silentRefreshInput.checked = stored.silentRefresh !== false;
  renderLastSync(stored.lastSyncAt, stored.lastSyncCount);
  await refreshLiveStatus();
}

function clampPort(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1024 || n > 65535) return 39282;
  return n;
}

async function checkFirefoxHostPermissions() {
  try {
    if (!api.permissions || typeof api.permissions.contains !== 'function') return true;
    return await api.permissions.contains({
      origins: ['https://*.youtube.com/*', 'http://127.0.0.1/*'],
    });
  } catch {
    return true;
  }
}

async function saveConfig() {
  const validPort = clampPort(portInput.value);
  portInput.value = String(validPort);
  await api.storage.local.set({
    token: tokenInput.value.trim(),
    port: validPort,
    autoSync: autoSyncInput.checked,
    silentRefresh: silentRefreshInput.checked,
  });
  await api.runtime.sendMessage({ type: 'update-alarm' });
  await refreshLiveStatus();
}

tokenInput.addEventListener('change', saveConfig);
portInput.addEventListener('change', saveConfig);
autoSyncInput.addEventListener('change', saveConfig);
silentRefreshInput.addEventListener('change', saveConfig);

btnOpenYt.addEventListener('click', () => {
  api.tabs.create({ url: 'https://www.youtube.com/' });
});

btnSync.addEventListener('click', async () => {
  btnSync.disabled = true;
  btnSync.textContent = 'Synchronisation...';
  statusBox.className = 'status';

  try {
    const hasPerms = await checkFirefoxHostPermissions();
    if (!hasPerms && api.permissions && typeof api.permissions.request === 'function') {
      const granted = await api.permissions.request({
        origins: ['https://*.youtube.com/*', 'http://127.0.0.1/*'],
      });
      if (!granted) {
        showStatus(false, 'Activez les permissions YouTube & 127.0.0.1 dans about:addons → CompositeSound Sync.');
        return;
      }
    }
    await saveConfig();
    const res = await api.runtime.sendMessage({ type: 'sync-now' });
    if (res && res.ok) {
      if (res.loggedIn) {
        showStatus(true, `✓ ${res.count} cookies YouTube synchronisés avec CompositeSound !`);
      } else {
        showStatus(false, `${res.count} cookies envoyés, mais YouTube ne reconnaît pas de session active. Reconnectez-vous sur youtube.com.`);
      }
      renderLastSync(Date.now(), res.count);
    } else {
      showStatus(false, (res && res.error) || 'Échec de la synchronisation.');
    }
  } catch (err) {
    showStatus(false, err && err.message ? err.message : 'Erreur de communication avec le module.');
  } finally {
    btnSync.disabled = false;
    btnSync.textContent = 'Synchroniser maintenant';
    refreshLiveStatus();
  }
});

init();
