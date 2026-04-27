import { gunzipSync } from "node:zlib";
import { config } from "dotenv";

config({ quiet: true });

export interface ScreepsSettings {
  shard: string;
  branch: string;
}

interface ScreepsHttpSettings {
  token: string;
  protocol: string;
  host: string;
  port: number;
  path: string;
}

interface ScreepsResponse<T = unknown> {
  ok?: number;
  data?: T;
  error?: string;
}

export interface ScreepsVersion {
  ok?: number;
  serverData?: {
    shards?: string[];
  };
}

export interface ScreepsWorldStatus {
  status: "empty" | "normal" | "lost" | string;
}

export interface ScreepsWorldSize {
  width: number;
  height: number;
}

export interface ScreepsGameTime {
  time: number;
}

export interface ScreepsRoomStatus {
  room: {
    status?: string;
    novice?: number;
    respawnArea?: number;
    openTime?: number;
  };
}

export interface ScreepsMapStats {
  gameTime?: number;
  stats: Record<
    string,
    {
      status?: string;
      novice?: number;
      respawnArea?: number;
      openTime?: number;
      own?: unknown;
      safeMode?: boolean;
    }
  >;
  users?: Record<string, unknown>;
}

export interface ScreepsTerrain {
  room: string;
  terrain: string;
}

export interface ScreepsClient {
  getVersion(): Promise<ScreepsVersion>;
  getWorldStatus(shard: string): Promise<ScreepsWorldStatus>;
  getWorldStartRoom(shard: string): Promise<{ room: string[] }>;
  respawn(shard: string): Promise<void>;
  getGameTime(shard: string): Promise<ScreepsGameTime>;
  getWorldSize(shard: string): Promise<ScreepsWorldSize>;
  getRoomStatus(room: string, shard: string): Promise<ScreepsRoomStatus>;
  getMapStats(rooms: string[], shard: string): Promise<ScreepsMapStats>;
  getRoomTerrain(room: string, shard: string): Promise<ScreepsTerrain>;
  generateUniqueObjectName(type: "spawn", shard: string): Promise<string>;
  placeSpawn(room: string, x: number, y: number, name: string, shard: string): Promise<void>;
  getMemoryPath<T>(path: string, shard: string): Promise<T>;
  setMemoryPath(path: string, value: unknown, shard: string): Promise<void>;
  uploadCode(branch: string, modules: Record<string, string>): Promise<void>;
}

export function createScreepsClient(): ScreepsClient {
  const settings: ScreepsHttpSettings = {
    token: requiredEnv("SCREEPS_TOKEN"),
    protocol: process.env.SCREEPS_PROTOCOL ?? "https",
    host: process.env.SCREEPS_HOST ?? "screeps.com",
    port: Number(process.env.SCREEPS_PORT ?? 443),
    path: process.env.SCREEPS_PATH ?? "/"
  };

  return {
    async getVersion(): Promise<ScreepsVersion> {
      return request<ScreepsVersion>(settings, "GET", "/version", {});
    },

    async getWorldStatus(shard: string): Promise<ScreepsWorldStatus> {
      return request<ScreepsWorldStatus>(settings, "GET", "/user/world-status", { shard });
    },

    async getWorldStartRoom(shard: string): Promise<{ room: string[] }> {
      return request<{ room: string[] }>(settings, "GET", "/user/world-start-room", { shard });
    },

    async respawn(shard: string): Promise<void> {
      await request(settings, "POST", "/user/respawn", { shard });
    },

    async getGameTime(shard: string): Promise<ScreepsGameTime> {
      return request<ScreepsGameTime>(settings, "GET", "/game/time", { shard });
    },

    async getWorldSize(shard: string): Promise<ScreepsWorldSize> {
      return request<ScreepsWorldSize>(settings, "GET", "/game/world-size", { shard });
    },

    async getRoomStatus(room: string, shard: string): Promise<ScreepsRoomStatus> {
      return request<ScreepsRoomStatus>(settings, "GET", "/game/room-status", { room, shard });
    },

    async getMapStats(rooms: string[], shard: string): Promise<ScreepsMapStats> {
      return request<ScreepsMapStats>(settings, "POST", "/game/map-stats", {
        rooms,
        statName: "owner0",
        shard
      });
    },

    async getRoomTerrain(room: string, shard: string): Promise<ScreepsTerrain> {
      const response = await request<{ terrain: ScreepsTerrain[] }>(settings, "GET", "/game/room-terrain", {
        room,
        shard,
        encoded: 1
      });
      const terrain = response.terrain[0];
      if (!terrain) {
        throw new Error(`Screeps API did not return terrain for ${room} on ${shard}.`);
      }
      return terrain;
    },

    async generateUniqueObjectName(type: "spawn", shard: string): Promise<string> {
      const response = await request<{ name: string }>(settings, "POST", "/game/gen-unique-object-name", {
        type,
        shard
      });
      return response.name;
    },

    async placeSpawn(room: string, x: number, y: number, name: string, shard: string): Promise<void> {
      await request(settings, "POST", "/game/place-spawn", {
        room,
        x,
        y,
        name,
        shard
      });
    },

    async getMemoryPath<T>(path: string, shard: string): Promise<T> {
      const response = await request<ScreepsResponse<T | string>>(settings, "GET", "/user/memory", {
        path,
        shard
      });
      return decodeMemory<T>(response.data);
    },

    async setMemoryPath(path: string, value: unknown, shard: string): Promise<void> {
      await request(settings, "POST", "/user/memory", {
        path,
        value,
        shard
      });
    },

    async uploadCode(branch: string, modules: Record<string, string>): Promise<void> {
      await request(settings, "POST", "/user/code", {
        branch,
        modules,
        _hash: Date.now()
      });
    }
  };
}

export function screepsSettings(): ScreepsSettings {
  return {
    shard: process.env.SCREEPS_SHARD ?? "shard3",
    branch: process.env.SCREEPS_BRANCH ?? "default"
  };
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function decodeMemory<T>(raw: unknown): T {
  if (raw === undefined || raw === null) {
    return raw as T;
  }

  if (typeof raw !== "string") {
    return raw as T;
  }

  if (raw.startsWith("gz:")) {
    const zipped = Buffer.from(raw.slice(3), "base64");
    return JSON.parse(gunzipSync(zipped).toString("utf8")) as T;
  }

  return JSON.parse(raw) as T;
}

async function request<T>(
  settings: ScreepsHttpSettings,
  method: "GET" | "POST",
  apiPath: string,
  body: Record<string, unknown>
): Promise<T> {
  const url = endpointUrl(settings, apiPath);
  const headers: Record<string, string> = {
    "X-Token": settings.token,
    "X-Username": settings.token
  };

  const init: RequestInit = {
    method,
    headers
  };

  if (method === "GET") {
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  } else {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  const response = await fetch(url, init);
  const text = await response.text();
  const payload = text ? JSON.parse(text) : {};
  const nextToken = response.headers.get("X-Token");
  if (nextToken) {
    settings.token = nextToken;
  }

  if (!response.ok) {
    throw new Error(`Screeps API ${method} ${url.pathname} failed: ${response.status} ${text}`);
  }

  if (payload && typeof payload === "object" && "error" in payload && payload.error) {
    throw new Error(`Screeps API ${method} ${url.pathname} failed: ${String(payload.error)}`);
  }

  if (typeof payload.data === "string" && payload.data.startsWith("gz:")) {
    payload.data = decodeMemory(payload.data);
  }

  return payload as T;
}

function endpointUrl(settings: ScreepsHttpSettings, apiPath: string): URL {
  const root = `${settings.protocol}://${settings.host}:${settings.port}`;
  const basePath = settings.path === "/" ? "" : `/${settings.path.replace(/^\/|\/$/g, "")}`;
  return new URL(`${basePath}/api${apiPath}`, root);
}
