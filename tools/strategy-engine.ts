import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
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
import { createScreepsClient, requiredEnv, screepsSettings } from "./screeps-client";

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
  const mode = process.env.OPENAI_API_MODE ?? "responses";
  const model = process.env.OPENAI_MODEL ?? "gpt-5";
  const client = new OpenAI({
    apiKey: requiredEnv("OPENAI_API_KEY"),
    baseURL: process.env.OPENAI_BASE_URL || undefined
  });

  if (mode === "chat") {
    return chatDirective(client, model, snapshot);
  }

  return responsesDirective(client, model, snapshot);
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

async function responsesDirective(client: OpenAI, model: string, snapshot: AiSnapshot): Promise<AiDirective> {
  const reasoningEffort = process.env.OPENAI_REASONING_EFFORT;
  const request = {
    model,
    ...(reasoningEffort
      ? { reasoning: { effort: reasoningEffort as "minimal" | "low" | "medium" | "high" | "xhigh" } }
      : {}),
    instructions: STRATEGIST_INSTRUCTIONS,
    input: JSON.stringify({
      tick: snapshot.tick,
      ttlTicks: ttlTicks(),
      snapshot
    })
  };

  try {
    const response = await client.responses.parse({
      ...request,
      text: {
        format: zodTextFormat(AiDirectiveSchema, "screeps_ai_directive")
      }
    });

    return extractParsedDirective(response);
  } catch (error) {
    const response = await client.responses.create({
      ...request,
      instructions: `${STRATEGIST_INSTRUCTIONS}\n${DIRECTIVE_JSON_CONTRACT}\nReturn JSON only. Do not wrap it in markdown.`,
      text: {
        format: { type: "text" }
      }
    });

    return parseDirectiveText(extractOutputText(response), error);
  }
}

async function chatDirective(client: OpenAI, model: string, snapshot: AiSnapshot): Promise<AiDirective> {
  const completion = await client.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content: `${STRATEGIST_INSTRUCTIONS}\n${DIRECTIVE_JSON_CONTRACT}\nReturn JSON only.`
      },
      {
        role: "user",
        content: JSON.stringify({
          tick: snapshot.tick,
          ttlTicks: ttlTicks(),
          schemaHint: "AiDirective",
          snapshot
        })
      }
    ],
    response_format: {
      type: "json_object"
    }
  });

  const content = completion.choices[0]?.message.content;
  if (!content) {
    throw new Error("Chat completion did not return content.");
  }

  const parsed = AiDirectiveSchema.safeParse(JSON.parse(content));
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }

  return parsed.data;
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

function extractParsedDirective(response: unknown): AiDirective {
  const output = (response as { output?: unknown[] }).output;
  if (!Array.isArray(output)) {
    throw new Error("Responses API result did not contain an output array.");
  }

  for (const item of output) {
    if (!item || typeof item !== "object" || (item as { type?: unknown }).type !== "message") {
      continue;
    }

    const content = (item as { content?: unknown[] }).content;
    if (!Array.isArray(content)) {
      continue;
    }

    for (const contentItem of content) {
      if (!contentItem || typeof contentItem !== "object") {
        continue;
      }

      if ("parsed" in contentItem && contentItem.parsed) {
        return contentItem.parsed as AiDirective;
      }

      if ("refusal" in contentItem && contentItem.refusal) {
        throw new Error(`Model refused to produce a directive: ${String(contentItem.refusal)}`);
      }
    }
  }

  throw new Error("Responses API result did not contain a parsed directive.");
}

function extractOutputText(response: unknown): string {
  const output = (response as { output?: unknown[] }).output;
  if (!Array.isArray(output)) {
    throw new Error("Responses API result did not contain an output array.");
  }

  const parts: string[] = [];
  for (const item of output) {
    const content = (item as { content?: unknown[] } | undefined)?.content;
    if (!Array.isArray(content)) {
      continue;
    }

    for (const contentItem of content) {
      if (!contentItem || typeof contentItem !== "object") {
        continue;
      }

      const text = (contentItem as { text?: unknown }).text;
      if (typeof text === "string") {
        parts.push(text);
      }
    }
  }

  const text = parts.join("\n").trim();
  if (!text) {
    throw new Error("Responses API result did not contain output text.");
  }

  return text;
}

function parseDirectiveText(text: string, structuredError: unknown): AiDirective {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");

  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      `Structured directive parsing failed, and fallback text was not JSON: ${errorMessage(structuredError)}`
    );
  }

  const parsed = AiDirectiveSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }

  return parsed.data;
}

function ttlTicks(): number {
  return Number(process.env.STRATEGIST_TTL_TICKS ?? 300);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
