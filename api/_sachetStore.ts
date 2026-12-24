import type { OfficialAdvisory } from "../src/types/advisory";
import { redisTransport } from "./_redis";

export type SachetRecord = {
  fetchIdentifier: string;
  etag: string | null;
  xml: string;
  advisory: OfficialAdvisory | null;
  lastCheckedAtUtc: string;
};

export type SachetSnapshot = {
  feedEtag: string | null;
  records: Record<string, SachetRecord>;
  lastAttemptAtUtc: string | null;
  lastSuccessfulFeedAtUtc: string | null;
};

const STORE_KEY = "agnivision:sachet:snapshot:v1";
let memorySnapshot: SachetSnapshot | null = null;

async function redisCommand<T>(...args: string[]) {
  const transport = redisTransport();
  if (!transport) return null;
  return (await transport<T | null>(args)) ?? null;
}

export function emptySachetSnapshot(): SachetSnapshot {
  return { feedEtag: null, records: {}, lastAttemptAtUtc: null, lastSuccessfulFeedAtUtc: null };
}

export async function loadSachetSnapshot() {
  const raw = await redisCommand<string>("GET", STORE_KEY).catch(() => null);
  if (raw) {
    try {
      memorySnapshot = JSON.parse(raw) as SachetSnapshot;
    } catch {
      // Fall back to the last valid in-process snapshot.
    }
  }
  return memorySnapshot ?? emptySachetSnapshot();
}

export async function saveSachetSnapshot(snapshot: SachetSnapshot) {
  memorySnapshot = snapshot;
  await redisCommand("SET", STORE_KEY, JSON.stringify(snapshot)).catch(() => null);
}
