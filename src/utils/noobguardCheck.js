import fs from 'node:fs';
import { PermissionFlagsBits } from 'discord.js';

const RESTRICTIONS_PATH =
  process.env.NOOBGUARD_RESTRICTIONS_PATH || '/home/ubuntu/noobguard/data/restrictions.json';

let cachedMtimeMs = 0;
let cachedData = null;

function readRestrictionsSync() {
  try {
    const stat = fs.statSync(RESTRICTIONS_PATH);
    if (cachedData && stat.mtimeMs === cachedMtimeMs) return cachedData;
    const raw = fs.readFileSync(RESTRICTIONS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    cachedMtimeMs = stat.mtimeMs;
    cachedData = parsed && typeof parsed === 'object' ? parsed : null;
    return cachedData;
  } catch {
    return null;
  }
}

/**
 * Returns true if the given Discord user currently has NoobGuard's `noobify_lock` active.
 * Zero network latency: uses mtime-cached local read of NoobGuard's restrictions.json.
 */
export function isNoobifyLocked(userId, member = null) {
  if (!userId) return false;
  if (member?.permissions?.has?.(PermissionFlagsBits.Administrator)) return false;
  const data = readRestrictionsSync();
  const entry = data?.users?.[String(userId)]?.controls?.noobify_lock;
  if (!entry || !entry.enabled) return false;
  if (entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) return false;
  return true;
}
