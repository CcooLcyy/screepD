import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parse } from "dotenv";

const ENV_PATH = ".env";

const OPENAI_KEYS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_MODEL",
  "OPENAI_API_MODE",
  "OPENAI_REASONING_EFFORT",
  "CODE_AGENT_REASONING_EFFORT"
] as const;

const SCREEPS_KEYS = [
  "SCREEPS_TOKEN",
  "SCREEPS_HOST",
  "SCREEPS_PROTOCOL",
  "SCREEPS_PORT",
  "SCREEPS_PATH",
  "SCREEPS_SHARD",
  "SCREEPS_BRANCH"
] as const;

type OpenAiKey = (typeof OPENAI_KEYS)[number];
type ScreepsKey = (typeof SCREEPS_KEYS)[number];

export interface OpenAiConfigView {
  apiKeyConfigured: boolean;
  apiKeyPreview: string;
  baseUrl: string;
  model: string;
  apiMode: string;
  reasoningEffort: string;
  codeAgentReasoningEffort: string;
}

export interface OpenAiConfigInput {
  apiKey?: unknown;
  baseUrl?: unknown;
  model?: unknown;
  apiMode?: unknown;
  reasoningEffort?: unknown;
  codeAgentReasoningEffort?: unknown;
}

export interface ScreepsConfigView {
  tokenConfigured: boolean;
  tokenPreview: string;
  host: string;
  protocol: string;
  port: string;
  path: string;
  shard: string;
  branch: string;
}

export interface ScreepsConfigInput {
  token?: unknown;
  host?: unknown;
  protocol?: unknown;
  port?: unknown;
  path?: unknown;
  shard?: unknown;
  branch?: unknown;
}

export async function readOpenAiConfig(): Promise<OpenAiConfigView> {
  const values = await readEnvValues();
  const apiKey = envValue(values, "OPENAI_API_KEY");

  return {
    apiKeyConfigured: apiKey.length > 0,
    apiKeyPreview: previewSecret(apiKey),
    baseUrl: envValue(values, "OPENAI_BASE_URL") || "https://api.openai.com/v1",
    model: envValue(values, "OPENAI_MODEL") || "gpt-5",
    apiMode: envValue(values, "OPENAI_API_MODE") || "responses",
    reasoningEffort: envValue(values, "OPENAI_REASONING_EFFORT") || "low",
    codeAgentReasoningEffort: envValue(values, "CODE_AGENT_REASONING_EFFORT") || "medium"
  };
}

export async function updateOpenAiConfig(input: OpenAiConfigInput): Promise<OpenAiConfigView> {
  const updates: Partial<Record<OpenAiKey, string>> = {};

  const apiKey = optionalString(input.apiKey);
  if (apiKey !== undefined && apiKey.length > 0) {
    updates.OPENAI_API_KEY = apiKey;
  }

  const baseUrl = optionalString(input.baseUrl);
  if (baseUrl !== undefined) {
    validateBaseUrl(baseUrl);
    updates.OPENAI_BASE_URL = baseUrl;
  }

  const model = optionalString(input.model);
  if (model !== undefined) {
    updates.OPENAI_MODEL = model;
  }

  const apiMode = optionalString(input.apiMode);
  if (apiMode !== undefined) {
    if (apiMode !== "responses" && apiMode !== "chat") {
      throw new Error("接口模式必须是 responses 或 chat。");
    }
    updates.OPENAI_API_MODE = apiMode;
  }

  const reasoningEffort = optionalString(input.reasoningEffort);
  if (reasoningEffort !== undefined) {
    updates.OPENAI_REASONING_EFFORT = reasoningEffort;
  }

  const codeAgentReasoningEffort = optionalString(input.codeAgentReasoningEffort);
  if (codeAgentReasoningEffort !== undefined) {
    updates.CODE_AGENT_REASONING_EFFORT = codeAgentReasoningEffort;
  }

  await writeEnvValues(updates);

  for (const [key, value] of Object.entries(updates)) {
    process.env[key] = value;
  }

  return readOpenAiConfig();
}

export async function readScreepsConfig(): Promise<ScreepsConfigView> {
  const values = await readEnvValues();
  const token = screepsValue(values, "SCREEPS_TOKEN");

  return {
    tokenConfigured: token.length > 0,
    tokenPreview: previewSecret(token),
    host: screepsValue(values, "SCREEPS_HOST") || "screeps.com",
    protocol: screepsValue(values, "SCREEPS_PROTOCOL") || "https",
    port: screepsValue(values, "SCREEPS_PORT") || "443",
    path: screepsValue(values, "SCREEPS_PATH") || "/",
    shard: screepsValue(values, "SCREEPS_SHARD") || "shard3",
    branch: screepsValue(values, "SCREEPS_BRANCH") || "default"
  };
}

export async function updateScreepsConfig(input: ScreepsConfigInput): Promise<ScreepsConfigView> {
  const updates: Partial<Record<ScreepsKey, string>> = {};

  const token = optionalString(input.token);
  if (token !== undefined && token.length > 0) {
    updates.SCREEPS_TOKEN = token;
  }

  const host = optionalString(input.host);
  if (host !== undefined) {
    updates.SCREEPS_HOST = host;
  }

  const protocol = optionalString(input.protocol);
  if (protocol !== undefined) {
    if (protocol !== "https" && protocol !== "http") {
      throw new Error("Screeps 协议必须是 https 或 http。");
    }
    updates.SCREEPS_PROTOCOL = protocol;
  }

  const port = optionalString(input.port);
  if (port !== undefined) {
    validatePort(port);
    updates.SCREEPS_PORT = port;
  }

  const apiPath = optionalString(input.path);
  if (apiPath !== undefined) {
    updates.SCREEPS_PATH = apiPath || "/";
  }

  const shard = optionalString(input.shard);
  if (shard !== undefined) {
    updates.SCREEPS_SHARD = shard;
  }

  const branch = optionalString(input.branch);
  if (branch !== undefined) {
    updates.SCREEPS_BRANCH = branch;
  }

  await writeEnvValues(updates);

  for (const [key, value] of Object.entries(updates)) {
    process.env[key] = value;
  }

  return readScreepsConfig();
}

async function readEnvValues(): Promise<Record<string, string>> {
  const file = existsSync(ENV_PATH) ? await readFile(ENV_PATH, "utf8") : "";
  return {
    ...parse(file),
    ...process.env
  } as Record<string, string>;
}

async function writeEnvValues(updates: Partial<Record<OpenAiKey | ScreepsKey, string>>): Promise<void> {
  const existing = existsSync(ENV_PATH) ? await readFile(ENV_PATH, "utf8") : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  const seen = new Set<string>();
  const managedKeys = [...OPENAI_KEYS, ...SCREEPS_KEYS] as const;
  const nextLines = lines.map((line) => {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    if (!match) {
      return line;
    }

    const key = match[1] as OpenAiKey | ScreepsKey;
    if (!managedKeys.includes(key) || updates[key] === undefined) {
      return line;
    }

    seen.add(key);
    return `${key}=${formatEnvValue(updates[key])}`;
  });

  for (const key of managedKeys) {
    if (updates[key] !== undefined && !seen.has(key)) {
      nextLines.push(`${key}=${formatEnvValue(updates[key])}`);
    }
  }

  await writeFile(ENV_PATH, `${trimTrailingBlankLines(nextLines).join("\n")}\n`, "utf8");
}

function envValue(values: Record<string, string>, key: OpenAiKey): string {
  return values[key]?.trim() ?? "";
}

function screepsValue(values: Record<string, string>, key: ScreepsKey): string {
  return values[key]?.trim() ?? "";
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new Error("配置值必须是字符串。");
  }

  return value.trim();
}

function validateBaseUrl(value: string): void {
  if (!value) {
    return;
  }

  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("API Base URL 必须以 http:// 或 https:// 开头。");
  }
}

function validatePort(value: string): void {
  if (!/^\d+$/.test(value)) {
    throw new Error("Screeps 端口必须是数字。");
  }

  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new Error("Screeps 端口必须在 1 到 65535 之间。");
  }
}

function formatEnvValue(value: string | undefined): string {
  const raw = value ?? "";
  if (!raw || /^[A-Za-z0-9_./:@-]+$/.test(raw)) {
    return raw;
  }

  return JSON.stringify(raw);
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const copy = [...lines];
  while (copy.length > 0 && copy[copy.length - 1] === "") {
    copy.pop();
  }

  return copy;
}

function previewSecret(value: string): string {
  if (!value) {
    return "";
  }

  if (value.length <= 8) {
    return "configured";
  }

  return `${value.slice(0, 3)}...${value.slice(-4)}`;
}
