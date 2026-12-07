import { callWithLocalWait } from './job-wait.js';
import { readOutbox, assertResultCapacity } from './delivery-outbox.js';
import { beginOperation, updateOperation, executeOperation, queueOperationResult, claimDelivery, deliveryState, ackDelivery, listOperations, recoverOperations, onOperationChanged } from './operation-store.js';
import { BRIDGE_TOKEN } from '../shared/agent-connection.js';
/**
 * background.js — Service Worker (Manifest V3).
 *
 * Responsabilidades:
 *   1. Guardar la configuración (servidores, ajustes, historial) en chrome.storage.local.
 *   2. Mantener una conexión WebSocket SOLO con los servidores MCP habilitados.
 *   3. Exponer a popup y content scripts una API de mensajes (ver `handleMessage`).
 */
import '../shared/i18n.js';
import { McpConnection } from './ws_client.js';
import {
  STORAGE_KEYS as KEYS, LEGACY_STORAGE_KEYS, DEFAULT_SETTINGS, MAX_ACTIVE_SERVERS,
  CALL_TIMEOUT_MS, HISTORY_LIMIT, SUPPORTED_URL_PATTERNS, PERMISSIONS, RESPONSE_DELAY_MAX_MS,
} from '../shared/constants.js';

/** @type {Map<string, McpConnection>} serverId → conexión */
const connections = new Map();

const T = (key, vars) => globalThis.WMB.t(key, vars);

// Serializa las mutaciones de storage para evitar condiciones de carrera.
let lock = Promise.resolve();
const withLock = (fn) => {
  const run = lock.then(() => fn());
  lock = run.catch(() => {});
  return run;
};

// ───────────────────────── Estado y almacenamiento ─────────────────────────

async function loadState() {
  const data = await chrome.storage.local.get([KEYS.servers, KEYS.settings]);
  const stored = data[KEYS.settings] ?? {};
  const settings = { ...DEFAULT_SETTINGS, ...stored };
  delete settings.checkUpdates; // v1.4: las actualizaciones automaticas ya no existen
  settings.language = globalThis.WMB.i18n.setLang(settings.language); // v1.8: el idioma elegido manda en todos los mensajes
  if (!['dark', 'light'].includes(settings.theme)) settings.theme = 'dark';
  // Migración desde 1.0: «ejecutar sin preguntar» (autoExecute) pasa a ser el permiso «allow».
  if (!PERMISSIONS.includes(stored.defaultPermission)) settings.defaultPermission = stored.autoExecute ? 'allow' : 'ask';
  const servers = (data[KEYS.servers] ?? []).filter((s) => s.url).map((s) => ({ // sin dirección = marcador de la 1.1: se descarta
    ...s,
    permission: PERMISSIONS.includes(s.permission) ? s.permission : settings.defaultPermission,
  }));
  return { servers, settings };
}

/** Servidores que pueden conectarse y usarse: activos, con dirección y no bloqueados. */
const isUsable = (s) => s.enabled && s.url && s.permission !== 'deny';

const saveServers = (servers) => chrome.storage.local.set({ [KEYS.servers]: servers });

/** Identificador legible y único que usará la IA para nombrar cada servidor. */
function assignSlugs(servers) {
  const used = new Set();
  const slugs = new Map();
  // Los MCP ya configurados (con dirección) eligen primero: así el MCP por defecto sin configurar no les quita el nombre.
  for (const s of [...servers].sort((a, b) => Boolean(b.url) - Boolean(a.url))) {
    const base = s.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'mcp';
    let slug = base;
    for (let n = 2; used.has(slug); n += 1) slug = `${base}_${n}`;
    used.add(slug);
    slugs.set(s.id, slug);
  }
  return slugs;
}

// ───────────────────────── Conexiones ─────────────────────────

// ------------- Deteccion automatica desde servers.json (v1.3.0) -------------
// El puente (mcp_ws_bridge.py --config servers.json) publica su lista en http://127.0.0.1:8099/servers.
// Los servidores nuevos aparecen solos en la extension; los que se quiten de servers.json desaparecen.

let lastDiscovery = 0;

// Estado del puente local (lo consulta el popup y lo usan "Reiniciar" y "Abrir servers.json").
const bridge = {
  checked: false, online: false, version: null, pid: null, config: null, configError: null,
  supervised: false, startedAt: null, servers: [], error: null, launcherOnline: false, paused: false,
};
let lastProbe = 0;
let probing = null;
let storedConfig = null;
chrome.storage.local.get(KEYS.bridge).then((data) => {
  storedConfig = data[KEYS.bridge]?.config ?? null;
  if (!bridge.config) bridge.config = storedConfig;
}).catch(() => {});

async function bridgeFetch(path, { method = 'GET', timeout = 1500, body: payload } = {}) {
  const { settings } = await loadState();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    // text/plain: es una petición «simple» (sin preflight CORS); el puente lo interpreta como JSON.
    const extra = payload === undefined ? {} : { body: payload, headers: { 'Content-Type': 'text/plain; charset=utf-8' } };
    const res = await fetch(`http://127.0.0.1:${settings.controlPort || 8099}${path}`, { method, cache: 'no-store', signal: ctl.signal, ...extra, headers: { ...extra.headers, 'X-GPT-Agent-Token': BRIDGE_TOKEN } });
    let body = null;
    try { body = await res.json(); } catch { /* respuesta sin cuerpo */ }
    return { status: res.status, body };
  } finally { clearTimeout(timer); }
}

/** Pregunta al puente quien es y que servidores publica. Sin esperas largas: si no responde, queda "sin conexion". */
function probeBridge(force = false) {
  if (!force && Date.now() - lastProbe < 2500) return Promise.resolve(bridge);
  if (probing) return probing;
  probing = (async () => {
    const launcherProbe = probeLauncher(); // en paralelo: con el puente apagado cada sondeo puede tardar ~2 s (Windows)
    try {
      const { status, body } = await bridgeFetch('/servers');
      if (status !== 200 || !body?.ok) throw new Error(T('bg.unexpected'));
      Object.assign(bridge, {
        checked: true, online: true, version: body.version ?? null, pid: body.pid ?? null, config: body.config ?? bridge.config,
        configError: body.config_error ?? null, supervised: Boolean(body.supervised), startedAt: body.started_at ?? null,
        servers: Array.isArray(body.servers) ? body.servers : [], error: null,
      });
      if (body.config && body.config !== storedConfig) {
        storedConfig = body.config;
        chrome.storage.local.set({ [KEYS.bridge]: { config: body.config } }).catch(() => {});
      }
    } catch (err) {
      Object.assign(bridge, {
        checked: true, online: false, pid: null, configError: null, servers: [],
        error: err?.name === 'AbortError' ? T('bg.noReply') : (err?.message ?? T('bg.noReply')),
      });
    }
    await launcherProbe;
    lastProbe = Date.now();
    return bridge;
  })().finally(() => { probing = null; });
  return probing;
}
const portOf = (u) => { try { return new URL(u).port; } catch { return ''; } };
const isLocalUrl = (u) => { try { return ['localhost', '127.0.0.1'].includes(new URL(u).hostname); } catch { return false; } };
const safeUrl = (raw) => { try { return validateUrl(String(raw)); } catch { return null; } };

async function discoverServers(force = false) {
  const { settings } = await loadState();
  if (settings.autoDiscover === false) return { ok: true, skipped: true };
  if (!force && Date.now() - lastDiscovery < 8000) return { ok: true, throttled: true };
  lastDiscovery = Date.now();

  const info = await probeBridge(true);
  if (!info.online) return { ok: false, error: T('bg.noBridge') };

  const list = (Array.isArray(info.servers) ? info.servers : [])
    .map((s) => ({ name: String(s?.name ?? '').trim(), url: safeUrl(s?.url) }))
    .filter((s) => s.name && s.url);
  const listed = new Set(list.map((s) => s.url));

  return withLock(async () => {
    const { servers, settings: cfg } = await loadState();
    const store = await chrome.storage.local.get(KEYS.dismissed);
    const dismissed = (store[KEYS.dismissed] ?? []).filter((u) => listed.has(u)); // lo descartado que ya no esta en servers.json se olvida
    let changed = false;
    let added = 0;

    for (const s of list) {
      if (dismissed.includes(s.url)) continue;
      const existing = servers.find((x) => x.url === s.url || (isLocalUrl(x.url) && portOf(x.url) === portOf(s.url)));
      if (existing) {
        if (existing.auto && !existing.renamed && existing.name !== s.name) { existing.name = s.name; changed = true; }
        continue;
      }
      const active = servers.filter((x) => x.enabled).length;
      const enable = cfg.autoEnableDiscovered ? active < MAX_ACTIVE_SERVERS : active === 0;
      servers.push({ id: crypto.randomUUID(), name: s.name, url: s.url, enabled: enable, permission: cfg.defaultPermission, auto: true });
      changed = true;
      added += 1;
    }
    const kept = servers.filter((x) => !(x.auto && !listed.has(x.url)));
    if (kept.length !== servers.length) changed = true;
    if (dismissed.length !== (store[KEYS.dismissed] ?? []).length) await chrome.storage.local.set({ [KEYS.dismissed]: dismissed });
    if (changed) { await saveServers(kept); await reconcile(); scheduleBroadcast(); }
    return { ok: true, changed, added, total: list.length };
  });
}

let broadcastTimer = null;
function scheduleBroadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(async () => {
    const tabs = await chrome.tabs.query({ url: SUPPORTED_URL_PATTERNS });
    for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: 'STATE_CHANGED' }).catch(() => {});
  }, 300);
}
onOperationChanged((op) => {
  chrome.tabs.query({ url: SUPPORTED_URL_PATTERNS }).then((tabs) => { for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: 'OPERATION_CHANGED', op }).catch(() => {}); }).catch(() => {});
});
recoverOperations().catch(() => {});

function onConnectionChange(evt) {
  if (evt.kind === 'tools' || evt.prev === 'connected' || evt.next === 'connected') scheduleBroadcast();
}

/** Alinea las conexiones abiertas con los servidores habilitados en storage. */
async function updateBadge(enabled) {
  let unread = 0;
  try { unread = (await readNotices()).unread; } catch { /* sin avisos guardados */ }
  await chrome.action.setBadgeText({ text: !enabled ? 'OFF' : (unread ? (unread > 9 ? '9+' : String(unread)) : '') });
  await chrome.action.setBadgeBackgroundColor({ color: !enabled ? '#8a8078' : '#c9803a' });
}
async function reconcile() {
  const { servers, settings } = await loadState();
  updateBadge(settings.bridgeEnabled).catch(() => {});
  // Con el bridge apagado no se mantiene ninguna conexión.
  const wanted = new Map((settings.bridgeEnabled ? servers : []).filter(isUsable).slice(0, MAX_ACTIVE_SERVERS).map((s) => [s.id, s]));

  for (const [id, conn] of connections) {
    const target = wanted.get(id);
    if (!target || target.url !== conn.server.url) {
      conn.close();
      connections.delete(id);
    }
  }
  for (const [id, server] of wanted) {
    const existing = connections.get(id);
    if (existing) {
      existing.server = server;
    } else {
      const conn = new McpConnection(server, onConnectionChange);
      connections.set(id, conn);
      conn.connect();
    }
  }
}

// ───────────────────────── Consultas ─────────────────────────

async function getSnapshot() {
  discoverServers().catch(() => {});
  probeBridge().catch(() => {});
  const { servers, settings } = await loadState();
  const slugs = assignSlugs(servers);
  return {
    ok: true,
    settings,
    version: localVersion(),
    notices: await readNotices(),
    pendingResults:(await readOutbox()).length,
    bridge: publicBridge(),
    max: MAX_ACTIVE_SERVERS,
    servers: servers.map((s) => {
      const conn = connections.get(s.id);
      const live = bridge.servers.find((b) => b.url === s.url || (isLocalUrl(s.url) && portOf(b.url) === portOf(s.url)));
      return {
        ...s,
        bridgeStatus: live?.status ?? null,
        bridgeError: live?.error ?? null,
        slug: slugs.get(s.id),
        status: conn?.status ?? 'disconnected',
        error: conn?.lastError ?? null,
        toolCount: conn?.tools.length ?? 0,
        approxTokens: conn ? Math.ceil(JSON.stringify(conn.tools).length / 4) : 0,
      };
    }),
  };
}

/** Herramientas de los servidores ACTIVOS (esto es lo que se inyecta al chat). */
async function getActiveTools(msg = {}) {
  await discoverServers().catch(() => {});
  await reconcile();
  const { servers, settings } = await loadState();
  if (!settings.bridgeEnabled) return { ok: true, tools: [], disabled: true };
  const slugs = assignSlugs(servers);
  const active = servers.filter(isUsable); // los MCP bloqueados («No permitir») no se describen a la IA: ahorra tokens
  await Promise.all(active.map((s) => connections.get(s.id)?.whenReady(4000)));

  const tools = [];
  for (const s of active) {
    for (const t of connections.get(s.id)?.tools ?? []) {
      tools.push({
        server: slugs.get(s.id),
        serverLabel: s.name,
        name: t.name,
        description: t.description ?? '',
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      });
    }
  }
  // v1.7.2: huella de la lista. Si la pestaña ya tiene esta misma lista (`since`), no se reenvía: con cientos de herramientas
  // copiar los schemas a la página cada 10 s (latido) y en cada cambio de foco sobrecargaba el navegador.
  const sig = toolsFingerprint(tools);
  if (msg?.since && msg.since === sig) return { ok: true, unchanged: true, sig };
  return { ok: true, tools, sig };
}

function toolsFingerprint(tools) {
  let h = 5381;
  const feed = (s) => { for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; };
  for (const t of tools) {
    feed(t.server); feed('\u0001'); feed(t.name); feed('\u0001'); feed(String(t.description?.length ?? 0)); feed('\u0001'); feed(JSON.stringify(t.inputSchema) ?? ''); feed('\u0002');
  }
  return `${tools.length}:${h.toString(36)}`;
}

async function addHistory(entry) {
  return withLock(async () => {
    const data = await chrome.storage.local.get(KEYS.history);
    const history = [entry, ...(data[KEYS.history] ?? [])].slice(0, HISTORY_LIMIT);
    await chrome.storage.local.set({ [KEYS.history]: history });
  });
}

async function callTool({ server, name, arguments: args, onProgress }) {
  const { servers, settings } = await loadState();
  if (!settings.bridgeEnabled) return { ok: false, error: T('bg.disabled') };
  const slugs = assignSlugs(servers);
  const active = servers.filter((s) => s.enabled && s.url);
  const target = server
    ? active.find((s) => slugs.get(s.id) === server || s.name === server || s.id === server)
    : (active.length === 1 ? active[0] : null);

  const label = target ? slugs.get(target.id) : (server ?? '?');
  const entry = { ts: Date.now(), server: label, tool: name, args: JSON.stringify(args ?? {}).slice(0, 300) };
  const fail = async (error) => {
    await addHistory({ ...entry, status: 'error', error });
    return { ok: false, error, sent: false };
  };

  try { await assertResultCapacity(); } catch (err) { return fail(err.message); }
  if (!target) return fail(T('bg.srvInactive', { label }));
  if (target.permission === 'deny') return fail(T('bg.denied', { label }));
  const conn = connections.get(target.id);
  if (conn && conn.status !== 'connected') conn.connect(); // sin esperar al backoff: reconecta ya
  if (!conn || !(await conn.whenReady(10_000))) return fail(T('bg.notConnected', { label }));
  if (!conn.tools.some((t) => t.name === name)) return fail(T('bg.noTool', { name, label }));

  const started = Date.now();
  try {
    const result = await callWithLocalWait(conn, name, args, {onProgress:job=>{bridge.activeJob={jobId:job.jobId,state:job.state};onProgress?.(job);scheduleBroadcast();}});
    bridge.activeJob=null;
    await addHistory({ ...entry, status: result?.isError ? 'error' : 'ok', ms: Date.now() - started });
    return { ok: true, result };
  } catch (err) {
    bridge.activeJob=null;
    await addHistory({ ...entry, status: 'error', error: err.message, ms: Date.now() - started });
    return { ok: false, error: err.message, sent: true };
  }
}

// ───────────────────────── Mutaciones (desde el popup) ─────────────────────────

function validateUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(T('bg.badUrl')); }
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error(T('bg.wsOnly'));
  return url.toString().replace(/\/$/, '');
}

const mutate = (fn) => withLock(async () => {
  const { servers, settings } = await loadState();
  const result = await fn(servers, settings);
  await reconcile();
  scheduleBroadcast();
  return result ?? { ok: true };
});

const mutations = {
  ADD_SERVER: ({ name, url }) => mutate(async (servers, settings) => {
    const cleanUrl = validateUrl(String(url ?? '').trim());
    const cleanName = String(name ?? '').trim() || 'mcp';
    if (servers.some((s) => s.url === cleanUrl)) throw new Error(T('bg.dupUrl'));
    // Por defecto solo hay 1 MCP activo: el primero que se registra.
    servers.push({
      id: crypto.randomUUID(), name: cleanName, url: cleanUrl, enabled: servers.every((s) => !s.enabled), permission: settings.defaultPermission,
    });
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
  }),

  /** Permiso de UN MCP: allow (siempre) · ask (preguntar) · deny (no permitir). */
  SET_PERMISSION: ({ id, permission }) => mutate(async (servers) => {
    if (!PERMISSIONS.includes(permission)) throw new Error(T('bg.badPerm'));
    const server = servers.find((s) => s.id === id);
    if (!server) throw new Error(T('bg.srvNotFound'));
    server.permission = permission;
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
  }),

  /** Mismo selector para TODOS los MCP (y para los que se añadan después). */
  SET_ALL_PERMISSIONS: ({ permission }) => mutate(async (servers, settings) => {
    if (!PERMISSIONS.includes(permission)) throw new Error(T('bg.badPerm'));
    servers.forEach((s) => { s.permission = permission; });
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
    await chrome.storage.local.set({ [KEYS.settings]: { ...settings, defaultPermission: permission } });
  }),

  REMOVE_SERVER: ({ id }) => mutate(async (servers) => {
    const gone = servers.find((s) => s.id === id);
    if (gone?.auto) { // un servidor detectado que el usuario borra no vuelve a aparecer mientras siga en servers.json
      const store = await chrome.storage.local.get(KEYS.dismissed);
      await chrome.storage.local.set({ [KEYS.dismissed]: [...new Set([...(store[KEYS.dismissed] ?? []), gone.url])] });
    }
    await saveServers(servers.filter((s) => s.id !== id));
  }),

  RENAME_SERVER: ({ id, name }) => mutate(async (servers) => {
    const server = servers.find((s) => s.id === id);
    if (!server) throw new Error(T('bg.srvNotFound'));
    server.name = String(name ?? '').trim() || server.name;
    server.renamed = true;
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
  }),

  TOGGLE_SERVER: ({ id, enabled }) => mutate(async (servers) => {
    const server = servers.find((s) => s.id === id);
    if (!server) throw new Error(T('bg.srvNotFound'));
    if (enabled && servers.filter((s) => s.enabled && s.id !== id).length >= MAX_ACTIVE_SERVERS) {
      throw new Error(T('bg.maxActive', { max: MAX_ACTIVE_SERVERS }));
    }
    server.enabled = Boolean(enabled);
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
  }),

  UPDATE_SETTINGS: ({ settings: patch }) => mutate(async (_servers, settings) => {
    const clean = { ...patch };
    if ('language' in clean) clean.language = ['en', 'es'].includes(clean.language) ? clean.language : 'en'; // v1.8
    if ('theme' in clean) clean.theme = clean.theme === 'light' ? 'light' : 'dark';
    if ('responseDelayMs' in clean) { // v1.7.0: tiempo de respuesta configurable (0 – 60 s)
      clean.responseDelayMs = Math.min(RESPONSE_DELAY_MAX_MS, Math.max(0, Math.round(Number(clean.responseDelayMs)) || 0));
    }
    await chrome.storage.local.set({ [KEYS.settings]: { ...settings, ...clean } });
    if (clean.language) globalThis.WMB.i18n.setLang(clean.language);
  }),
};

// ───────────────────────── Router de mensajes ─────────────────────────

/** Temporizador que NO depende de la pestaña: las pestañas ocultas frenan sus setTimeout, el service worker no. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(Number(ms) || 0, 0), 30_000)));

async function focusTab(sender) {
  const tab = sender?.tab;
  if (!tab?.id) return { ok: false, error: 'No tab.' };
  const [previous] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  const prev = previous && previous.id !== tab.id ? { tabId: previous.id, windowId: previous.windowId } : null;
  return { ok: true, prev };
}

async function restoreFocus({ prev }) {
  if (!prev) return { ok: true };
  await chrome.tabs.update(prev.tabId, { active: true }).catch(() => {});
  await chrome.windows.update(prev.windowId, { focused: true }).catch(() => {});
  return { ok: true };
}

// ------------- Puente: reiniciar y abrir servers.json (v1.5.0) -------------

const localVersion = () => chrome.runtime.getManifest?.().version ?? '0.0.0';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bridgeCanControl = () => bridge.online;

function publicBridge() {
  const { servers: _servers, ...rest } = bridge;
  return { ...rest, canControl: bridgeCanControl() };
}

const oldBridge = () => T('bg.oldBridge');

// ------------- Lanzador (v1.6.0): encender / apagar / reiniciar el puente desde el panel -------------
// Una extension no puede lanzar procesos; lo hace server/start_bridge_loop.pyw (puerto 8098), que se instala una vez.

async function launcherFetch(path, { method = 'GET', timeout = 1500 } = {}) {
  const { settings } = await loadState();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(`http://127.0.0.1:${settings.launcherPort || 8098}${path}`, { method, cache: 'no-store', signal: ctl.signal, headers: { 'X-GPT-Agent-Token': BRIDGE_TOKEN } });
    let body = null;
    try { body = await res.json(); } catch { /* respuesta sin cuerpo */ }
    return { status: res.status, body };
  } finally { clearTimeout(timer); }
}

async function probeLauncher() {
  try {
    const { status, body } = await launcherFetch('/status', { timeout: 5000 });
    bridge.launcherOnline = status === 200 && Boolean(body?.launcher);
    bridge.paused = bridge.launcherOnline && Boolean(body?.paused);
    bridge.workspaceRoot = body?.workspaceRoot ?? null;
  } catch {
    bridge.launcherOnline = false;
    bridge.paused = false;
  }
}

const noLauncher = () => 'Фоновый GPT-Agent недоступен. Перезагрузите Windows; если это не помогло, нужна переустановка фонового компонента.';

/** action: 'start' | 'stop' | 'restart'. Pide la orden al lanzador y espera a ver el resultado real en el puente. */
async function controlBridge(action) {
  const before = await probeBridge(true);
  if (!before.launcherOnline) return { ok: false, noLauncher: true, error: noLauncher() };
  const oldPid = before.online ? before.pid : null;
  try {
    const { status, body } = await launcherFetch(`/${action}`, { method: 'POST', timeout: 5000 });
    if (status !== 200 || !body?.ok) return { ok: false, error: body?.error ?? T('bg.launcherRefused') };
  } catch {
    return { ok: false, error: T('bg.launcherUnreachable') };
  }
  const wantOnline = action !== 'stop';
  const end = Date.now() + (wantOnline ? 30_000 : 15_000);
  while (Date.now() < end) {
    await delay(700);
    const probe = await probeBridge(true);
    if (!wantOnline) {
      if (!probe.online) { scheduleBroadcast(); return { ok: true, stopped: true }; }
    } else if (probe.online && (action !== 'restart' || oldPid === null || probe.pid !== oldPid)) {
      for (const conn of connections.values()) conn.connect(); // reconecta ya, sin esperar al backoff
      await discoverServers(true).catch(() => {});
      scheduleBroadcast();
      return { ok: true, pid: probe.pid, supervised: probe.supervised, configError: probe.configError };
    }
  }
  return {
    ok: false,
    error: wantOnline ? T('bg.noStart30') : T('bg.noStop15'),
  };
}
async function restartBridge() {
  const before = await probeBridge(true);
  if (before.launcherOnline) return controlBridge('restart'); // v1.7.0: siempre por el lanzador (cierra tambien puentes de OTRAS copias)
  if (!before.online) {
    return { ok: false, error: T('bg.nothingToRestart') };
  }
  if (!bridgeCanControl()) return { ok: false, error: oldBridge() };
  const oldPid = before.pid;
  try {
    const { status, body } = await bridgeFetch('/restart', { method: 'POST', timeout: 4000 });
    if (status !== 200 || !body?.ok) return { ok: false, error: body?.error ?? T('bg.restartRefused') };
  } catch {
    return { ok: false, error: T('bg.bridgeUnreachable') };
  }
  // Espera a que vuelva con OTRO proceso (otro pid): así sabemos que arrancó de cero y no es el viejo cerrándose.
  const end = Date.now() + 30_000;
  let after = null;
  while (Date.now() < end) {
    await delay(700);
    const probe = await probeBridge(true);
    if (probe.online && probe.pid !== oldPid) { after = probe; break; }
  }
  if (!after) return { ok: false, error: T('bg.noReturn30') };
  for (const conn of connections.values()) conn.connect(); // reconecta ya, sin esperar al backoff
  await discoverServers(true).catch(() => {});
  scheduleBroadcast();
  return { ok: true, pid: after.pid, supervised: after.supervised, configError: after.configError };
}

// ------------- v1.7.0: botón GLOBAL del puente + editor de servers.json -------------

/** Sin lanzador: se le pide al propio puente que se apague por su puerto de control. */
async function stopViaControlPort() {
  const before = await probeBridge(true);
  if (!before.online) return { ok: true, stopped: true, already: true };
  try { await bridgeFetch('/shutdown', { method: 'POST', timeout: 4000 }); } catch { /* ya se estaba cerrando */ }
  const end = Date.now() + 15_000;
  while (Date.now() < end) {
    await delay(600);
    if (!(await probeBridge(true)).online) { scheduleBroadcast(); return { ok: true, stopped: true }; }
  }
  return { ok: false, error: T('bg.noStop15') };
}

/**
 * Encender / apagar / reiniciar el puente, GLOBAL y esté como esté:
 *   · con lanzador: él mata TODOS los puentes (de cualquier carpeta) y levanta el de esta copia;
 *   · sin lanzador: apaga por el puerto de control; para encender hace falta el lanzador (install.cmd).
 * Además el interruptor general de la extensión sigue al proceso (apagar = nada se conecta).
 */
async function bridgeGlobal(action) {
  if (!['start', 'stop', 'restart'].includes(action)) return { ok: false, error: T('bg.badAction') };
  await withLock(async () => {
    const { settings } = await loadState();
    await chrome.storage.local.set({ [KEYS.settings]: { ...settings, bridgeEnabled: action !== 'stop' } });
  });
  await reconcile();
  scheduleBroadcast();

  const before = await probeBridge(true);
  let res;
  if (action === 'stop') {
    res = before.launcherOnline ? await controlBridge('stop') : await stopViaControlPort();
    if (!res.ok && before.online) res = await stopViaControlPort(); // el lanzador no pudo: se intenta por el puente
  } else if (action === 'start') {
    if (before.launcherOnline) res = await controlBridge('start');
    else if (before.online) res = { ok: true, already: true, pid: before.pid };
    else res = { ok: false, noLauncher: true, error: noLauncher() };
  } else if (before.launcherOnline || before.online) {
    res = await restartBridge();
  } else {
    res = { ok: false, noLauncher: true, error: noLauncher() };
  }
  await probeBridge(true);
  scheduleBroadcast();
  return res;
}

// Upstream announcements and remote feeds are not part of GPT-Agent.
const readNotices = async () => ({items: [], unread: 0});
const checkNotices = async () => ({ok: true, notices: []});
const markNoticesRead = async () => ({ok: true, notices: []});

/** Tras instalar o actualizar la extension, las pestañas de chat que ya estaban abiertas reciben los scripts nuevos sin recargar. */
async function reinjectContentScripts() {
  if (!chrome.scripting?.executeScript) return;
  for (const cs of chrome.runtime.getManifest?.().content_scripts ?? []) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: cs.matches }); } catch { continue; }
    for (const tab of tabs) {
      try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js }); } catch { /* pestaña cerrada o sin acceso */ }
    }
  }
}
async function handleMessage(msg, sender) {
  await loadState(); // sincroniza el idioma elegido antes de generar cualquier mensaje
  if (mutations[msg.type]) return mutations[msg.type](msg);
  switch (msg.type) {
    case 'SLEEP': await sleep(msg.ms); return { ok: true };
    case 'FOCUS_TAB': return focusTab(sender);
    case 'RESTORE_FOCUS': return restoreFocus(msg);
    case 'CLAIM_RESULT': return claimDelivery(msg.id);
    case 'QUEUE_RESULT': return {ok:true,entry:await queueOperationResult(msg.entry)};
    case 'PENDING_RESULTS': return {ok:true,entries:await readOutbox()};
    case 'RESULT_STATE': return deliveryState(msg.id,msg.state);
    case 'ACK_RESULT': return ackDelivery(msg.id);
    case 'OPERATION_BEGIN': return beginOperation(msg.op, sender);
    case 'OPERATION_UPDATE': return updateOperation(msg.id, msg.patch);
    case 'OPERATION_LIST': return listOperations(msg, sender);
    case 'GET_STATE': return getSnapshot();
    case 'GET_ACTIVE_TOOLS': return getActiveTools(msg);
    case 'CALL_TOOL': return msg.operationId ? executeOperation(msg, (onProgress) => callTool({ ...msg, onProgress })) : { ok: false, sent: false, error: 'Вызов без операции не выполняется.' };
    case 'DISCOVER':
      if (msg.reset) await chrome.storage.local.remove(KEYS.dismissed);
      return discoverServers(true);
    case 'GET_NOTICES': return { ok: true, notices: await readNotices() };
    case 'CHECK_NOTICES': return checkNotices(true);
    case 'READ_NOTICES': return markNoticesRead(msg.ids ?? 'all');
    case 'DISMISS_NOTICE': return markNoticesRead([msg.id], { dismiss: true });
    case 'RESTART_BRIDGE': return restartBridge();
    case 'CHOOSE_WORKSPACE': {
      const { status, body } = await launcherFetch('/workspace', { method: 'POST', timeout: 190000 });
      if (status !== 200 || !body?.ok) return { ok: false, error: body?.error ?? 'Не удалось выбрать папку' };
      await probeBridge(true); await discoverServers(true); scheduleBroadcast();
      return body;
    }
    case 'START_BRIDGE': return bridgeGlobal('start');
    case 'STOP_BRIDGE': return bridgeGlobal('stop');
    case 'BRIDGE_GLOBAL': return bridgeGlobal(msg.action);
    case 'PROBE_BRIDGE': await probeBridge(true); return { ok: true, bridge: publicBridge() };
    case 'GET_HISTORY': {
      const data = await chrome.storage.local.get(KEYS.history);
      return { ok: true, history: data[KEYS.history] ?? [] };
    }
    case 'CLEAR_HISTORY':
      await chrome.storage.local.remove(KEYS.history);
      return { ok: true };
    case 'RECONNECT':
      connections.get(msg.id)?.close();
      connections.delete(msg.id);
      await reconcile();
      return { ok: true };
    default:
      return { ok: false, error: T('bg.unknownMsg', { type: msg.type }) };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err?.message ?? String(err) }));
  return true; // respuesta asíncrona
});

// ───────────────────────── Ciclo de vida ─────────────────────────

// La extensión se instala SIN ningún MCP: cada usuario añade los suyos (astrax_mcp u otros) desde el popup.
chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const { servers } = await loadState();                 // ya descarta los marcadores sin direccion de la 1.1
    await saveServers(servers);
    if (details?.reason === 'update') { const current = await loadState(); await chrome.storage.local.set({ [KEYS.settings]: {...current.settings, reminder: false, responseDelayMs:0} }); }
    await chrome.storage.local.remove(LEGACY_STORAGE_KEYS).catch(() => {});
    await reconcile();
    if (details?.reason === 'install' || details?.reason === 'update') reinjectContentScripts().catch(() => {});
    if (details?.reason === 'install') Promise.resolve(); // la bienvenida arranca SIEMPRE con la pantalla de idioma
    checkNotices().catch(() => {});
  } catch (err) {
    // Al recargar la extensión Chrome puede cerrar el service worker a mitad (error «No SW»): es inofensivo, el arranque normal lo repite.
    console.warn('[WMB] onInstalled interrumpido:', err?.message ?? err);
  }
});
// Red de seguridad: si el SW se duerme, la alarma lo despierta y reconecta.
chrome.alarms.create('wmb-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'wmb-keepalive') { reconcile().catch(() => {}); discoverServers().catch(() => {}); checkNotices().catch(() => {}); }
});

reconcile().then(() => discoverServers(true)).catch((err) => console.error('[WMB] reconcile', err));
chrome.storage.local.remove(LEGACY_STORAGE_KEYS).catch(() => {});
checkNotices().catch(() => {});
