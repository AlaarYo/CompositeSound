'use strict';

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

function refreshLiveStatus() {
  chrome.runtime.sendMessage({ type: 'get-live-status' }, (st) => {
    if (chrome.runtime.lastError || !st) return;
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
  });
}

async function init() {
  const stored = await chrome.storage.local.get([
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
  refreshLiveStatus();
}

function clampPort(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1024 || n > 65535) return 39282;
  return n;
}

async function saveConfig() {
  const validPort = clampPort(portInput.value);
  portInput.value = String(validPort);
  await chrome.storage.local.set({
    token: tokenInput.value.trim(),
    port: validPort,
    autoSync: autoSyncInput.checked,
    silentRefresh: silentRefreshInput.checked,
  });
  chrome.runtime.sendMessage({ type: 'update-alarm' }, () => {
    if (chrome.runtime.lastError) return;
    refreshLiveStatus();
  });
}

tokenInput.addEventListener('change', saveConfig);
portInput.addEventListener('change', saveConfig);
autoSyncInput.addEventListener('change', saveConfig);
silentRefreshInput.addEventListener('change', saveConfig);

btnOpenYt.addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://www.youtube.com/' });
});

btnSync.addEventListener('click', async () => {
  await saveConfig();
  btnSync.disabled = true;
  btnSync.textContent = 'Synchronisation...';
  statusBox.className = 'status';

  chrome.runtime.sendMessage({ type: 'sync-now' }, (res) => {
    btnSync.disabled = false;
    btnSync.textContent = 'Synchroniser maintenant';
    if (chrome.runtime.lastError) {
      showStatus(false, 'Erreur de communication avec le service de synchronisation.');
      return;
    }
    if (res && res.ok) {
      if (res.loggedIn) {
        showStatus(true, `✓ ${res.count} cookies YouTube synchronisés avec CompositeSound !`);
      } else {
        showStatus(false, `${res.count} cookies envoyés, mais YouTube ne reconnaît pas de session active. Reconnectez-vous sur youtube.com.`);
      }
      renderLastSync(Date.now(), res.count);
      refreshLiveStatus();
    } else {
      showStatus(false, (res && res.error) || 'Échec de la synchronisation.');
      refreshLiveStatus();
    }
  });
});

init();
