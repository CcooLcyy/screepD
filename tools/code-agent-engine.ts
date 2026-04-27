import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { AiSnapshot } from "../src/domain/strategy";
import { requiredEnv } from "./screeps-client";

config({ quiet: true });

const VERIFICATION_COMMANDS = ["npm run typecheck", "npm run build", "npm run strategy:sample"] as const;

const CodePatchFileSchema = z.object({
  path: z.string().min(1).max(160),
  patch: z.string().min(1)
});

export const CodePatchPlanSchema = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(120),
  summary: z.string().min(1).max(1200),
  rationale: z.array(z.string().min(1).max(300)).min(1).max(8),
  risk: z.enum(["low", "medium", "high"]),
  deploySafe: z.boolean(),
  files: z.array(CodePatchFileSchema).max(5),
  verification: z.array(z.enum(VERIFICATION_COMMANDS)).min(1).max(3)
});

export type CodePatchPlan = z.infer<typeof CodePatchPlanSchema>;
export type VerificationCommand = (typeof VERIFICATION_COMMANDS)[number];

export interface CodePatchOptions {
  goal?: string;
  offline?: boolean;
  onProgress?: (event: CodeAgentProgressEvent) => void;
}

export interface ApplyCodePatchOptions {
  deploy?: boolean;
  verify?: boolean;
}

export type CodeAgentProgressEvent =
  | { type: "step"; message: string }
  | { type: "model_delta"; text: string }
  | { type: "model_event"; message: string };

export interface CommandResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface ApplyCodePatchResult {
  runDir: string;
  patchPath?: string;
  applied: boolean;
  deployed: boolean;
  checks: CommandResult[];
}

const CONTEXT_FILES = [
  "package.json",
  "tsconfig.json",
  "src/main.ts",
  "src/domain/strategy.ts",
  "src/intel.ts",
  "src/scheduler.ts",
  "src/roles.ts"
] as const;

const CODE_AGENT_INSTRUCTIONS = [
  "You are a cautious code-maintenance agent for a Screeps: World TypeScript bot.",
  "Your job is to propose one small source-code patch that improves the in-game bot based on telemetry.",
  "Only modify files under src/ and only TypeScript files. Do not modify tools/, package files, generated dist output, or secrets.",
  "Return a JSON object matching the schema. Each file patch must be a unified diff that can be applied from the repository root with git apply.",
  "Keep patches small and reviewable. Prefer deterministic game logic over broad abstractions.",
  "Never remove the fallback survival behavior. Preserve at least one harvester in normal operation.",
  "If the telemetry does not justify a code change, return files: [] with a low-risk explanation."
].join("\n");

export async function createCodePatchPlan(snapshot: AiSnapshot, options: CodePatchOptions = {}): Promise<CodePatchPlan> {
  if (options.offline) {
    options.onProgress?.({ type: "step", message: "离线模式：生成 no-op Patch 样例。" });
    return offlineCodePatchPlan(snapshot, options.goal);
  }

  options.onProgress?.({ type: "step", message: "读取本地源码上下文。" });
  const context = await collectCodeContext();
  const mode = process.env.OPENAI_API_MODE ?? "responses";
  const model = process.env.OPENAI_MODEL ?? "gpt-5";
  const client = new OpenAI({
    apiKey: requiredEnv("OPENAI_API_KEY"),
    baseURL: process.env.OPENAI_BASE_URL || undefined
  });
  const input = JSON.stringify({
    goal: options.goal ?? defaultGoal(),
    snapshot,
    allowedPaths: ["src/**/*.ts"],
    verificationCommands: VERIFICATION_COMMANDS,
    files: context
  });

  if (mode === "chat") {
    options.onProgress?.({ type: "step", message: "调用 Chat Completions 生成 Patch 计划。" });
    return createChatPatchPlan(client, model, input);
  }

  options.onProgress?.({ type: "step", message: "调用 Responses API 流式生成 Patch 计划。" });
  return createResponsesPatchPlan(client, model, input, options.onProgress);
}

export async function applyCodePatchPlan(
  plan: unknown,
  options: ApplyCodePatchOptions = {}
): Promise<ApplyCodePatchResult> {
  const parsed = CodePatchPlanSchema.parse(plan);
  validatePatchPlan(parsed);

  const runDir = path.join(".screepd", "runs", runId());
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, "plan.json"), JSON.stringify(parsed, null, 2), "utf8");

  const checks: CommandResult[] = [];
  if (parsed.files.length === 0) {
    return {
      runDir,
      applied: false,
      deployed: false,
      checks
    };
  }

  const patch = parsed.files.map((file) => file.patch.trimEnd()).join("\n\n") + "\n";
  const patchPath = path.join(runDir, "changes.patch");
  await writeFile(patchPath, patch, "utf8");

  checks.push(await runChecked("git", ["apply", "--check", "--recount", patchPath]));

  if (options.verify === false && !options.deploy) {
    return {
      runDir,
      patchPath,
      applied: false,
      deployed: false,
      checks
    };
  }

  checks.push(await runChecked("git", ["apply", "--recount", patchPath]));

  for (const command of ensureVerificationCommands(parsed.verification)) {
    checks.push(await runVerification(command));
  }

  if (options.deploy) {
    if (!parsed.deploySafe || parsed.risk === "high") {
      throw new Error("Refusing to deploy: plan is not marked deploySafe or risk is high.");
    }
    checks.push(await runNpmScript("deploy"));
  }

  return {
    runDir,
    patchPath,
    applied: true,
    deployed: Boolean(options.deploy),
    checks
  };
}

async function createResponsesPatchPlan(
  client: OpenAI,
  model: string,
  input: string,
  onProgress?: (event: CodeAgentProgressEvent) => void
): Promise<CodePatchPlan> {
  const reasoningEffort = process.env.CODE_AGENT_REASONING_EFFORT ?? process.env.OPENAI_REASONING_EFFORT;
  const request = {
    model,
    ...(reasoningEffort
      ? { reasoning: { effort: reasoningEffort as "minimal" | "low" | "medium" | "high" | "xhigh" } }
      : {}),
    instructions: CODE_AGENT_INSTRUCTIONS,
    input
  };

  if (!onProgress) {
    try {
      const response = await client.responses.parse({
        ...request,
        text: {
          format: zodTextFormat(CodePatchPlanSchema, "screeps_code_patch_plan")
        }
      });

      return extractParsedPlan(response);
    } catch {
      // Fall through to text streaming for OpenAI-compatible gateways that do not support structured output.
    }
  }

  onProgress?.({ type: "model_event", message: "模型开始流式输出 Patch JSON。" });
  const stream = client.responses.stream({
    ...request,
    instructions: `${CODE_AGENT_INSTRUCTIONS}\n${CODE_PATCH_PLAN_CONTRACT}\nReturn JSON only. Do not wrap it in markdown.`,
    text: {
      format: { type: "text" }
    }
  });

  const parts: string[] = [];
  for await (const event of stream) {
    if (event.type === "response.created") {
      onProgress?.({ type: "model_event", message: "模型已开始生成。" });
    } else if (event.type === "response.output_text.delta") {
      parts.push(event.delta);
      onProgress?.({ type: "model_delta", text: event.delta });
    } else if (event.type === "response.completed") {
      onProgress?.({ type: "model_event", message: "模型生成完成，正在校验 JSON。" });
    } else if (event.type === "error") {
      onProgress?.({ type: "model_event", message: `模型流错误：${String(event.message)}` });
    }
  }

  await stream.finalResponse();
  return parsePlanText(parts.join(""));
}

async function createChatPatchPlan(client: OpenAI, model: string, input: string): Promise<CodePatchPlan> {
  const completion = await client.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content: `${CODE_AGENT_INSTRUCTIONS}\nReturn JSON only.`
      },
      {
        role: "user",
        content: input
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

  return CodePatchPlanSchema.parse(JSON.parse(content));
}

async function collectCodeContext(): Promise<Array<{ path: string; content: string }>> {
  const files: Array<{ path: string; content: string }> = [];

  for (const filePath of CONTEXT_FILES) {
    files.push({
      path: filePath,
      content: await readFile(filePath, "utf8")
    });
  }

  return files;
}

function offlineCodePatchPlan(snapshot: AiSnapshot, goal?: string): CodePatchPlan {
  return {
    version: 1,
    title: "No-op sample code plan",
    summary: `Offline mode inspected ${Object.keys(snapshot.rooms).length} room snapshot(s) and did not request a source change.`,
    rationale: [goal ?? defaultGoal(), "Offline mode is used to verify the code-agent pipeline without calling a model."],
    risk: "low",
    deploySafe: false,
    files: [],
    verification: ["npm run typecheck", "npm run build"]
  };
}

function extractParsedPlan(response: unknown): CodePatchPlan {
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
        return CodePatchPlanSchema.parse(contentItem.parsed);
      }

      if ("refusal" in contentItem && contentItem.refusal) {
        throw new Error(`Model refused to produce a patch plan: ${String(contentItem.refusal)}`);
      }
    }
  }

  throw new Error("Responses API result did not contain a parsed patch plan.");
}

const CODE_PATCH_PLAN_CONTRACT = [
  "Return exactly one JSON object with this contract:",
  "{",
  '  "version": 1,',
  '  "title": "short title",',
  '  "summary": "what changes and why",',
  '  "rationale": ["1-8 short reasons"],',
  '  "risk": "low" | "medium" | "high",',
  '  "deploySafe": true | false,',
  '  "files": [{ "path": "src/file.ts", "patch": "unified diff from repo root" }],',
  '  "verification": ["npm run typecheck" | "npm run build" | "npm run strategy:sample"]',
  "}",
  "If no source change is justified, use files: [] and deploySafe: false."
].join("\n");

function parsePlanText(text: string): CodePatchPlan {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");

  if (start === -1 || end === -1 || end < start) {
    throw new Error("Model output did not contain a JSON patch plan.");
  }

  return CodePatchPlanSchema.parse(JSON.parse(text.slice(start, end + 1)));
}

function validatePatchPlan(plan: CodePatchPlan): void {
  for (const file of plan.files) {
    const normalizedPath = normalizePlanPath(file.path);
    if (!isAllowedSourcePath(normalizedPath)) {
      throw new Error(`Patch path is not allowed: ${file.path}`);
    }

    for (const patchPath of extractPatchPaths(file.patch)) {
      if (patchPath !== "/dev/null" && !isAllowedSourcePath(patchPath)) {
        throw new Error(`Patch touches a path outside src/*.ts: ${patchPath}`);
      }
    }
  }
}

function extractPatchPaths(patch: string): string[] {
  const paths = new Set<string>();

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      const parts = line.split(/\s+/).slice(2);
      for (const part of parts) {
        paths.add(stripDiffPrefix(part));
      }
    } else if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const part = line.slice(4).trim().split(/\s+/)[0];
      paths.add(stripDiffPrefix(part));
    }
  }

  return Array.from(paths).filter(Boolean);
}

function stripDiffPrefix(value: string): string {
  if (value === "/dev/null") {
    return value;
  }

  return normalizePlanPath(value.replace(/^[ab]\//, ""));
}

function normalizePlanPath(value: string): string {
  const clean = value.replace(/\\/g, "/");
  if (clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) {
    throw new Error(`Absolute paths are not allowed in patch plans: ${value}`);
  }

  const normalized = path.posix.normalize(clean);
  if (normalized === "." || normalized.startsWith("../")) {
    throw new Error(`Path traversal is not allowed in patch plans: ${value}`);
  }

  return normalized;
}

function isAllowedSourcePath(value: string): boolean {
  return value.startsWith("src/") && value.endsWith(".ts");
}

function ensureVerificationCommands(commands: VerificationCommand[]): VerificationCommand[] {
  return Array.from(new Set<VerificationCommand>([...commands, "npm run typecheck", "npm run build"]));
}

async function runVerification(command: VerificationCommand): Promise<CommandResult> {
  switch (command) {
    case "npm run typecheck":
      return runNpmScript("typecheck");
    case "npm run build":
      return runNpmScript("build");
    case "npm run strategy:sample":
      return runNpmScript("strategy:sample");
  }
}

async function runNpmScript(script: string): Promise<CommandResult> {
  return runChecked(process.platform === "win32" ? "npm.cmd" : "npm", ["run", script]);
}

async function runChecked(command: string, args: string[]): Promise<CommandResult> {
  const result = await runCommand(command, args);
  if (result.exitCode !== 0) {
    throw new Error(`${result.command} failed with exit code ${result.exitCode}\n${result.stdout}\n${result.stderr}`);
  }

  return result;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      shell: false
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.on("close", (code) => {
      resolve({
        command: [command, ...args].join(" "),
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        durationMs: Date.now() - startedAt
      });
    });
  });
}

function runId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function defaultGoal(): string {
  return "Improve the Screeps bot based on the current telemetry while keeping the change small and safe.";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
