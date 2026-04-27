export const AI_DIRECTIVE_VERSION = 1;

export const ROLE_NAMES = ["harvester", "hauler", "builder", "upgrader"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

export const GLOBAL_MODES = ["bootstrap", "economy", "upgrade", "build", "defense", "expand"] as const;
export type GlobalMode = (typeof GLOBAL_MODES)[number];

export const CONTROLLER_FOCUS = ["ignore", "maintain", "upgrade", "rush"] as const;
export type ControllerFocus = (typeof CONTROLLER_FOCUS)[number];

export const CONSTRUCTION_FOCUS = ["none", "roads", "extensions", "towers", "storage", "urgent"] as const;
export type ConstructionFocus = (typeof CONSTRUCTION_FOCUS)[number];

export const THREAT_LEVELS = ["none", "watch", "defend", "evacuate"] as const;
export type ThreatLevel = (typeof THREAT_LEVELS)[number];

export type RoleTargets = Partial<Record<RoleName, number>>;

export interface RoomDirective {
  roleTargets: RoleTargets;
  spawnOrder: RoleName[];
  controllerFocus: ControllerFocus;
  constructionFocus: ConstructionFocus;
  threatLevel: ThreatLevel;
  remoteRooms: string[];
  notes: string[];
}

export interface AiDirective {
  version: typeof AI_DIRECTIVE_VERSION;
  generatedAt: number;
  expiresAt: number;
  globalMode: GlobalMode;
  rooms: Record<string, RoomDirective>;
  notes: string[];
}

export interface AiRoomSnapshot {
  name: string;
  rcl: number;
  controllerProgress: number;
  controllerProgressTotal: number;
  energyAvailable: number;
  energyCapacityAvailable: number;
  storageEnergy: number;
  terminalEnergy: number;
  sources: number;
  constructionSites: number;
  hostiles: number;
  towers: number;
  spawnIdle: number;
  creeps: Record<RoleName, number>;
}

export interface AiSnapshot {
  tick: number;
  rooms: Record<string, AiRoomSnapshot>;
}

export interface AiMemory {
  directive?: AiDirective;
  snapshot?: AiSnapshot;
  lastDirectiveError?: string;
}

declare global {
  interface Memory {
    ai?: AiMemory;
  }

  interface CreepMemory {
    role?: RoleName;
    homeRoom?: string;
    working?: boolean;
    sourceId?: string;
    targetId?: string;
  }
}

export function fallbackDirective(roomNames: string[], now: number): AiDirective {
  const rooms: Record<string, RoomDirective> = {};

  for (const roomName of roomNames) {
    rooms[roomName] = fallbackRoomDirective();
  }

  return {
    version: AI_DIRECTIVE_VERSION,
    generatedAt: now,
    expiresAt: now + 100,
    globalMode: "bootstrap",
    rooms,
    notes: ["fallback directive generated in runtime"]
  };
}

export function fallbackRoomDirective(): RoomDirective {
  return {
    roleTargets: {
      harvester: 2,
      hauler: 0,
      builder: 0,
      upgrader: 1
    },
    spawnOrder: ["harvester", "hauler", "builder", "upgrader"],
    controllerFocus: "maintain",
    constructionFocus: "none",
    threatLevel: "none",
    remoteRooms: [],
    notes: []
  };
}

export function getActiveDirective(roomNames: string[], now: number): AiDirective {
  const directive = Memory.ai?.directive;
  const normalized = normalizeDirective(directive, roomNames, now);

  if (!Memory.ai) {
    Memory.ai = {};
  }

  if (normalized !== directive) {
    Memory.ai.directive = normalized;
  }

  return normalized;
}

export function normalizeDirective(value: unknown, roomNames: string[], now: number): AiDirective {
  if (!isObject(value)) {
    return fallbackDirective(roomNames, now);
  }

  const raw = value as Partial<AiDirective>;
  if (raw.version !== AI_DIRECTIVE_VERSION || !isFiniteNumber(raw.expiresAt) || raw.expiresAt <= now) {
    return fallbackDirective(roomNames, now);
  }

  const rooms: Record<string, RoomDirective> = {};
  const rawRooms = isObject(raw.rooms) ? raw.rooms : {};

  for (const roomName of roomNames) {
    rooms[roomName] = normalizeRoomDirective(rawRooms[roomName]);
  }

  return {
    version: AI_DIRECTIVE_VERSION,
    generatedAt: isFiniteNumber(raw.generatedAt) ? Math.floor(raw.generatedAt) : now,
    expiresAt: Math.floor(raw.expiresAt),
    globalMode: isMember(raw.globalMode, GLOBAL_MODES) ? raw.globalMode : "bootstrap",
    rooms,
    notes: normalizeStringArray(raw.notes, 10)
  };
}

export function normalizeRoomDirective(value: unknown): RoomDirective {
  const fallback = fallbackRoomDirective();

  if (!isObject(value)) {
    return fallback;
  }

  const raw = value as Partial<RoomDirective>;
  return {
    roleTargets: normalizeRoleTargets(raw.roleTargets),
    spawnOrder: normalizeSpawnOrder(raw.spawnOrder),
    controllerFocus: isMember(raw.controllerFocus, CONTROLLER_FOCUS) ? raw.controllerFocus : fallback.controllerFocus,
    constructionFocus: isMember(raw.constructionFocus, CONSTRUCTION_FOCUS) ? raw.constructionFocus : fallback.constructionFocus,
    threatLevel: isMember(raw.threatLevel, THREAT_LEVELS) ? raw.threatLevel : fallback.threatLevel,
    remoteRooms: normalizeStringArray(raw.remoteRooms, 8),
    notes: normalizeStringArray(raw.notes, 8)
  };
}

export function normalizeRoleTargets(value: unknown): RoleTargets {
  const targets: RoleTargets = {};

  if (!isObject(value)) {
    return targets;
  }

  for (const role of ROLE_NAMES) {
    const count = value[role];
    if (isFiniteNumber(count)) {
      targets[role] = clampInt(count, 0, 20);
    }
  }

  return targets;
}

function normalizeSpawnOrder(value: unknown): RoleName[] {
  if (!Array.isArray(value)) {
    return fallbackRoomDirective().spawnOrder;
  }

  const order = value.filter((role): role is RoleName => isMember(role, ROLE_NAMES));
  return order.length > 0 ? Array.from(new Set(order)) : fallbackRoomDirective().spawnOrder;
}

function normalizeStringArray(value: unknown, maxLength: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.slice(0, 200))
    .slice(0, maxLength);
}

export function isRoleName(value: unknown): value is RoleName {
  return isMember(value, ROLE_NAMES);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isMember<const T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}
