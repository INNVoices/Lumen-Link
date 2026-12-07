/**
 * Project-scoped instructions stored in the extension's local profile.
 *
 * The key is a canonical workspace identity, never a conversation id. Empty text removes the saved entry.
 * This module contains no permissions or execution policy: the text is user-authored model context only.
 */
const STORAGE_KEY = 'lumen_link_project_instructions_v1';
export const MAX_PROJECT_INSTRUCTIONS = 8000;

export function canonicalProjectIdentity(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return null;
  const input = workspaceRoot.trim().replace(/\//g, '\\');
  const unc = input.startsWith('\\\\');
  let value = input.replace(/\\+/g, '\\');
  if (unc) value = '\\' + value;
  value = value.replace(/\\+$/, '');
  if (!value) return null;
  return value.toLocaleLowerCase('en-US');
}

let tail = Promise.resolve();
function serial(work) {
  const next = tail.then(work);
  tail = next.catch(() => {});
  return next;
}
async function readAll() {
  const value = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
async function writeAll(value) {
  await chrome.storage.local.set({ [STORAGE_KEY]: value });
}
function empty() { return { text: '', updatedAt: null, hasInstructions: false }; }

export function getProjectInstructions(workspaceRoot) {
  return serial(async () => {
    const identity = canonicalProjectIdentity(workspaceRoot);
    if (!identity) return empty();
    const entry = (await readAll())[identity];
    if (!entry || typeof entry.text !== 'string') return empty();
    return { text: entry.text, updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : null, hasInstructions: Boolean(entry.text.trim()) };
  });
}

export function setProjectInstructions(workspaceRoot, text) {
  return serial(async () => {
    const identity = canonicalProjectIdentity(workspaceRoot);
    if (!identity) throw new Error('Сначала выберите проект для этого чата.');
    if (typeof text !== 'string') throw new Error('Инструкции проекта должны быть текстом.');
    const value = text.replace(/\r\n?/g, '\n');
    if (value.length > MAX_PROJECT_INSTRUCTIONS) throw new Error(`Инструкции проекта не должны превышать ${MAX_PROJECT_INSTRUCTIONS} символов.`);
    const all = await readAll();
    if (!value.trim()) {
      delete all[identity];
      await writeAll(all);
      return empty();
    }
    const updatedAt = Date.now();
    all[identity] = { text: value, updatedAt };
    await writeAll(all);
    return { text: value, updatedAt, hasInstructions: true };
  });
}
