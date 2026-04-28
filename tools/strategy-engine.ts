import { z } from "zod";
import {
  AI_DIRECTIVE_VERSION,
  AiDirective,
  AiSnapshot,
  CONSTRUCTION_FOCUS,
  CONTROLLER_FOCUS,
  GLOBAL_MODES,
  ROLE_NAMES,
  THREAT_LEVELS,
  fallbackRoomDirective,
  normalizeDirective
} from "../src/domain/strategy";
import { runCodexStructured } from "./codex-exec";
import { createScreepsClient, screepsSettings } from "./screeps-client";

const RoomDirectiveSchema = z.object({
  roleTargets: z
    .object({
      harvester: z.number().int().min(0).max(20).optional(),
      hauler: z.number().int().min(0).max(20).optional(),
      builder: z.number().int().min(0).max(20).optional(),
      upgrader: z.number().int().min(0).max(20).optional()
    })
    .strict(),
  spawnOrder: z.array(z.enum(ROLE_NAMES)).min(1).max(4),
  controllerFocus: z.enum(CONTROLLER_FOCUS),
  constructionFocus: z.enum(CONSTRUCTION_FOCUS),
  threatLevel: z.enum(THREAT_LEVELS),
  remoteRooms: z.array(z.string()).max(8),
  notes: z.array(z.string()).max(8)
});

export const AiDirectiveSchema = z.object({
  version: z.literal(AI_DIRECTIVE_VERSION),
  generatedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  globalMode: z.enum(GLOBAL_MODES),
  rooms: z.record(z.string(), RoomDirectiveSchema),
  notes: z.array(z.string()).max(10)
});

const STRATEGIST_INSTRUCTIONS = [
  "You are the high-level strategy planner for a Screeps: World colony.",
  "Return only a short-lived JSON strategy directive that matches the provided schema.",
  "Do not micromanage creep paths or per-tick actions. Choose room-level priorities and safe role targets.",
  "Set generatedAt to the provided tick and expiresAt to tick + ttlTicks.",
  "Keep harvesters at least 1 in each owned room unless the room is explicitly evacuating.",
  "Prefer survival and energy stability over expansion. Avoid risky remote rooms when hostiles are present.",
  "Use small role counts. The deterministic runtime will clamp unsafe values."
].join("\n");

const DIRECTIVE_JSON_CONTRACT = [
  "Return exactly one JSON object with this contract:",
  "{",
  '  "version": 1,',
  '  "generatedAt": <provided tick>,',
  '  "expiresAt": <provided tick + ttlTicks>,',
  '  "globalMode": "bootstrap" | "economy" | "upgrade" | "build" | "defense" | "expand",',
  '  "rooms": {',
  '    "<roomName>": {',
  '      "roleTargets": { "harvester"?: number, "hauler"?: number, "builder"?: number, "upgrader"?: number },',
  '      "spawnOrder": ["harvester" | "hauler" | "builder" | "upgrader"],',
  '      "controllerFocus": "ignore" | "maintain" | "upgrade" | "rush",',
  '      "constructionFocus": "none" | "roads" | "extensions" | "towers" | "storage" | "urgent",',
  '      "threatLevel": "none" | "watch" | "defend" | "evacuate",',
  '      "remoteRooms": [],',
  '      "notes": []',
  "    }",
  "  },",
  '  "notes": []',
  "}",
  "Use only the exact enum strings shown above. Include every required field for every owned room."
].join("\n");

export interface StrategyOptions {
  offline?: boolean;
}

export async function loadLiveSnapshot(): Promise<AiSnapshot> {
  const client = createScreepsClient();
  const { shard } = screepsSettings();
  const snapshot = await client.getMemoryPath<AiSnapshot | undefined>("ai.snapshot", shard);

  if (!snapshot || !snapshot.rooms) {
    throw new Error("Memory.ai.snapshot is missing. Deploy the runtime bot first and wait for a snapshot tick.");
  }

  return snapshot;
}

export async function loadLiveDirective(): Promise<AiDirective | undefined> {
  const client = createScreepsClient();
  const { shard } = screepsSettings();
  return client.getMemoryPath<AiDirective | undefined>("ai.directive", shard);
}

export async function writeLiveDirective(directive: AiDirective): Promise<void> {
  const client = createScreepsClient();
  const { shard } = screepsSettings();
  await client.setMemoryPath("ai.directive", directive, shard);
}

export async function createDirectiveFromSnapshot(
  snapshot: AiSnapshot,
  options: StrategyOptions = {}
): Promise<AiDirective> {
  const directive = options.offline ? heuristicDirective(snapshot) : await safeModelDirective(snapshot);
  return normalizeDirective(directive, Object.keys(snapshot.rooms), snapshot.tick);
}

export function normalizeManualDirective(value: unknown, snapshot: AiSnapshot): AiDirective {
  return normalizeDirective(value, Object.keys(snapshot.rooms), snapshot.tick);
}

async function modelDirective(snapshot: AiSnapshot): Promise<AiDirective> {
  return runCodexStructured({
    taskName: "strategy-directive",
    schemaName: "screeps_ai_directive",
    schema: AiDirectiveSchema,
    instructions: `${STRATEGIST_INSTRUCTIONS}\n${DIRECTIVE_JSON_CONTRACT}`,
    input: {
      tick: snapshot.tick,
      ttlTicks: ttlTicks(),
      snapshot
    },
    sandbox: "read-only",
    reasoningEffort: process.env.CODEX_REASONING_EFFORT
  });
}

async function safeModelDirective(snapshot: AiSnapshot): Promise<AiDirective> {
  try {
    return await modelDirective(snapshot);
  } catch (error) {
    const directive = heuristicDirective(snapshot);
    directive.notes = [
      `model directive failed; used heuristic fallback: ${errorMessage(error).slice(0, 180)}`
    ];
    return directive;
  }
}

function heuristicDirective(snapshot: AiSnapshot): AiDirective {
  const rooms: AiDirective["rooms"] = {};

  for (const [roomName, room] of Object.entries(snapshot.rooms)) {
    const directive = fallbackRoomDirective();
    directive.roleTargets = {
      harvester: Math.max(1, Math.min(4, room.sources * 2)),
      hauler: room.storageEnergy > 0 || room.rcl >= 3 ? 1 : 0,
      builder: room.constructionSites > 0 ? 1 : 0,
      upgrader: room.hostiles > 0 ? 0 : 1
    };
    directive.constructionFocus = room.constructionSites > 0 ? "urgent" : "none";
    directive.threatLevel = room.hostiles > 0 ? "defend" : "none";
    directive.notes = [`heuristic plan for ${roomName}`];
    rooms[roomName] = directive;
  }

  return {
    version: AI_DIRECTIVE_VERSION,
    generatedAt: snapshot.tick,
    expiresAt: snapshot.tick + ttlTicks(),
    globalMode: Object.values(snapshot.rooms).some((room) => room.hostiles > 0) ? "defense" : "economy",
    rooms,
    notes: ["offline heuristic directive"]
  };
}

function ttlTicks(): number {
  return Number(process.env.STRATEGIST_TTL_TICKS ?? 300);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
