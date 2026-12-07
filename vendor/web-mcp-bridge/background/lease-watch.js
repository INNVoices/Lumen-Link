/**
 * Agent Bridge lease warning: a one-shot local timer, never a poll of the bridge.
 *
 * After a successful claim_task/renew_task through upstream_call_write, the lease (task, generation, lease_until)
 * is remembered and a chrome.alarms alarm fires WARN_BEFORE_MS before it ends. The warning is put into the chat's
 * own message queue, which sends it only when the chat is idle (no generation, operations or undelivered results).
 * A closing update_task of the same task removes the timer. The warning does not renew anything.
 */
const KEY = 'lumen_link_leases_v1';
const PREFIX = 'lumen-lease:';
export const WARN_BEFORE_MS = 5 * 60_000;
const LEASE_TOOLS = new Set(['claim_task', 'renew_task']);

function text(result) { return (result?.content ?? []).filter(c => c?.type === 'text').map(c => c.text ?? '').join('\n'); }
function json(result) { try { return JSON.parse(text(result)); } catch { return null; } }
/** lease_until as epoch seconds, epoch milliseconds or an ISO date → milliseconds. */
export function leaseTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim()) { const n = Number(value); if (Number.isFinite(n)) return leaseTime(n); const t = Date.parse(value); return Number.isFinite(t) ? t : null; }
  return null;
}
function find(value, key, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 3) return undefined;
  if (key in value) return value[key];
  for (const nested of Object.values(value)) { const found = find(nested, key, depth + 1); if (found !== undefined) return found; }
  return undefined;
}

/** Facts of a lease from a bridge result, or null when the call did not grant/renew a lease. */
export function leaseFrom(tool, args, result) {
  if (!LEASE_TOOLS.has(tool) || result?.isError) return null;
  const value = json(result);
  if (!value || value.ok === false || value.claimed === false || value.renewed === false || value.error) return null;
  if (tool === 'claim_task' && value.claimed !== true && find(value, 'claimed') !== true) return null;
  const until = leaseTime(find(value, 'lease_until'));
  const taskId = String(find(value, 'task_id') ?? args?.task_id ?? '');
  if (!until || !taskId) return null;
  return { taskId, generation: String(find(value, 'generation') ?? args?.generation ?? ''), leaseUntil: until };
}

async function read() { return (await chrome.storage.local.get(KEY))[KEY] ?? {}; }
async function write(all) { await chrome.storage.local.set({ [KEY]: all }); }

export async function rememberLease(conversation, lease) {
  if (!conversation || !lease) return null;
  const all = await read();
  const warnAt = Math.max(Date.now() + 1000, lease.leaseUntil - WARN_BEFORE_MS);
  all[lease.taskId] = { ...lease, conversation, warnAt, savedAt: Date.now() };
  await write(all);
  await chrome.alarms.create(PREFIX + lease.taskId, { when: warnAt });
  return all[lease.taskId];
}
export async function forgetLease(taskId) {
  const all = await read();
  if (!all[taskId]) return false;
  delete all[taskId]; await write(all); await chrome.alarms.clear(PREFIX + taskId);
  return true;
}
export async function listLeases() { return read(); }

/**
 * Called for every finished upstream_call_write. Closing statuses forget the lease; claim/renew remember it.
 * Returns what was done (for tests and the operation log).
 */
export async function observeBridgeWrite(conversation, args, result) {
  const tool = String(args?.tool ?? ''), callArgs = args?.arguments ?? {};
  if (tool === 'update_task' && !result?.isError) {
    const value = json(result);
    if (value?.ok === false || value?.error) return { action: 'none' };
    return (await forgetLease(String(callArgs.task_id ?? ''))) ? { action: 'forgot' } : { action: 'none' };
  }
  const lease = leaseFrom(tool, callArgs, result);
  if (!lease) return { action: 'none' };
  return { action: 'remembered', lease: await rememberLease(conversation, lease) };
}

/** Alarm handler: one warning message per lease timer, sent by the chat queue when the chat is idle. */
export async function onLeaseAlarm(alarm, queueAdd) {
  if (!alarm?.name?.startsWith(PREFIX)) return false;
  const taskId = alarm.name.slice(PREFIX.length);
  const all = await read(); const lease = all[taskId];
  if (!lease) return false;
  const minutes = Math.max(0, Math.round((lease.leaseUntil - Date.now()) / 60_000));
  const at = new Date(lease.leaseUntil).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const message = `[Lumen Link · Agent Bridge] Аренда карточки ${taskId} (generation ${lease.generation || '?'}) заканчивается через ${minutes} мин (${at}). ` +
    'Если работа продолжается — продлите её через renew_task с этим generation; если работа закончена или прекращается — закройте одним update_task. ' +
    'После истечения аренды работу по карточке остановите до нового успешного claim_task.';
  delete all[taskId]; await write(all);
  await queueAdd(lease.conversation, message);
  return true;
}
