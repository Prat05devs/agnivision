// One Redis entry point for every store. Two transports return the same replies:
//
// - REDIS_URL (redis://…): a direct TCP connection. Used on the DigitalOcean droplet,
//   where Redis is a container on the project's internal network and is never exposed.
// - UPSTASH_REDIS_REST_URL / KV_REST_API_URL plus a token: Upstash's HTTP format, kept
//   for serverless hosts (Vercel) that cannot hold a TCP connection open.
//
// REDIS_URL wins when both are set. Callers get null from redisTransport() when neither
// is configured, and decide themselves whether that is an error.

import type { RedisClientType } from "redis";

type Arg = string | number;
type Transport = <T>(args: Arg[]) => Promise<T>;

const COMMAND_TIMEOUT_MS = 10_000;

let tcpClient: Promise<RedisClientType> | null = null;

function connectTcp(url: string) {
  if (!tcpClient) {
    tcpClient = (async () => {
      const { createClient } = await import("redis");
      const client = createClient({
        url,
        socket: {
          connectTimeout: COMMAND_TIMEOUT_MS,
          // Keep retrying with a capped backoff: Redis restarting must not take the API down.
          reconnectStrategy: (retries) => Math.min(retries * 200, 5_000),
        },
      }) as RedisClientType;
      // Without a listener, a dropped connection is an unhandled 'error' event that crashes
      // the process. Reconnection is automatic; commands fail until it succeeds.
      client.on("error", (error: Error) => console.error("Redis connection error:", error.message));
      await client.connect();
      return client;
    })().catch((error) => {
      tcpClient = null; // allow the next command to retry the initial connection
      throw error;
    });
  }
  return tcpClient;
}

function withTimeout<T>(promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Redis command timed out.")), COMMAND_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function redisTransport(): Transport | null {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    return async <T>(args: Arg[]) => {
      const client = await withTimeout(connectTcp(redisUrl));
      return (await withTimeout(client.sendCommand(args.map(String)))) as T;
    };
  }

  const restUrl = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (restUrl && token) {
    const url = restUrl.replace(/\/$/, "");
    return async <T>(args: Arg[]) => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      if (!response.ok) throw new Error(`Redis REST returned HTTP ${response.status}.`);
      const payload = (await response.json()) as { result: T; error?: string };
      if (payload.error) throw new Error(payload.error);
      return payload.result;
    };
  }

  return null;
}
