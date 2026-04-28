import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { z } from "zod";
import { AiSnapshot } from "../src/domain/strategy";
import { runCodexStructured } from "./codex-exec";

config({ quiet: true });

const VERIFICATION_COMMANDS = ["npm run typecheck", "npm run build", "npm run strategy:sample"] as const;

const CodePatchFileSchema = z.object({
  path: z.string().min(1).max(160),
  patch: z.string().min(1)
});

const CodeConversationMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(5000)
});

const CodeDiscussionOptionSchema = z.object({
  title: z.string().min(1).max(80),
  summary: z.string().min(1).max(600),
  tradeoff: z.string().min(1).max(600),
  risk: z.enum(["low", "medium", "high"])
});

export const CodeChangeDiscussionSchema = z.object({
  version: z.literal(1),
  status: z.enum(["needs_input", "ready", "no_change"]),
  title: z.string().min(1).max(120),
  reply: z.string().min(1).max(2000),
  workLog: z.array(z.string().min(1).max(240)).max(8),
  observations: z.array(z.string().min(1).max(300)).max(8),
  recommendedChange: z.string().min(1).max(1200),
  options: z.array(CodeDiscussionOptionSchema).max(3),
  questions: z.array(z.string().min(1).max(300)).max(4),
  acceptanceCriteria: z.array(z.string().min(1).max(300)).max(8),
  risk: z.enum(["low", "medium", "high"]),
  deploySafe: z.boolean(),
  implementationBrief: z.string().max(2000)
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

export type CodeChangeDiscussion = z.infer<typeof CodeChangeDiscussionSchema>;
export type CodeConversationMessage = z.infer<typeof CodeConversationMessageSchema>;
export type CodePatchPlan = z.infer<typeof CodePatchPlanSchema>;
export type VerificationCommand = (typeof VERIFICATION_COMMANDS)[number];

export interface CodeDiscussionOptions {
  goal?: string;
  messages?: CodeConversationMessage[];
  offline?: boolean;
  onProgress?: (event: CodeAgentProgressEvent) => void;
}

export interface CodePatchOptions {
  goal?: string;
  discussion?: CodeChangeDiscussion;
  messages?: CodeConversationMessage[];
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
  | { type: "model_event"; message: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "reasoning_event"; message: string };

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
  alreadyApplied: boolean;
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

interface SourceContextFile {
  path: string;
  content: string;
}

const CODE_AGENT_INSTRUCTIONS = [
  "You are a cautious code-maintenance agent for a Screeps: World TypeScript bot.",
  "Your job is to propose one small source-code patch that improves the in-game bot based on telemetry.",
  "If a prior plan-mode discussion is provided, treat its implementationBrief as the agreed scope unless the latest user message changes it.",
  "Only modify files under src/ and only TypeScript files. Do not modify tools/, package files, generated dist output, or secrets.",
  "Return a JSON object matching the schema. Each file patch must be a unified diff that can be applied from the repository root with git apply.",
  "Use concise Simplified Chinese for title, summary, and rationale. Keep file paths, code identifiers, and commands unchanged.",
  "The summary must explain the player-visible behavior change, not just the code location.",
  "Keep patches small and reviewable. Prefer deterministic game logic over broad abstractions.",
  "Never remove the fallback survival behavior. Preserve at least one harvester in normal operation.",
  "If the telemetry does not justify a code change, return files: [] with a low-risk explanation."
].join("\n");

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

const CODE_DISCUSSION_INSTRUCTIONS = [
  "You are running in a plan-mode discussion for a Screeps: World TypeScript bot.",
  "Do not produce a patch, diff, or code block. Do not modify files.",
  "Use the snapshot and read-only repository inspection when useful to help the user decide what should change before patch generation.",
  "Respond in Simplified Chinese, but keep file paths, code identifiers, and commands unchanged.",
  "Be concrete about player-visible behavior, likely source files, risk, and acceptance criteria.",
  "The workLog field is a user-visible process log, not hidden chain-of-thought. It may briefly say what was done and why that step mattered.",
  "Keep workLog concise and readable, like a Codex extension progress trace.",
  "Put detailed findings, tradeoffs, and recommendations in observations/recommendedChange/options, not in workLog.",
  "Do not put raw logs, JSON, source snippets, command text, model/provider names, token counts, or config details in workLog.",
  "If the latest user message is only a greeting, small talk, or lacks a Screeps behavior goal, set status to needs_input and ask what in-game behavior they want to improve.",
  "If the request is clear enough, set status to ready and write implementationBrief as the exact brief that a later patch-generation step should follow.",
  "If important direction is missing, set status to needs_input and ask only the few questions needed to proceed.",
  "If telemetry does not justify a code change, set status to no_change and explain why."
].join("\n");

const CODE_DISCUSSION_CONTRACT = [
  "Return exactly one JSON object with this contract:",
  "{",
  '  "version": 1,',
  '  "status": "needs_input" | "ready" | "no_change",',
  '  "title": "short discussion title",',
  '  "reply": "human-readable answer to the user",',
  '  "workLog": ["user-visible steps/actions/decisions taken during this discussion; no hidden reasoning or raw logs"],',
  '  "observations": ["facts from telemetry or repository inspection"],',
  '  "recommendedChange": "the recommended direction, or why no change is recommended",',
  '  "options": [{ "title": "option", "summary": "what it changes", "tradeoff": "tradeoff", "risk": "low" | "medium" | "high" }],',
  '  "questions": ["only unresolved questions"],',
  '  "acceptanceCriteria": ["what must be true after the patch"],',
  '  "risk": "low" | "medium" | "high",',
  '  "deploySafe": true | false,',
  '  "implementationBrief": "brief for later patch generation; empty string if status is needs_input or no_change"',
  "}"
].join("\n");

export async function createCodeChangeDiscussion(
  snapshot: AiSnapshot,
  options: CodeDiscussionOptions = {}
): Promise<CodeChangeDiscussion> {
  const messages = options.messages ?? [];
  if (options.offline) {
    options.onProgress?.({ type: "step", message: "Offline mode: generated a discussion sample." });
    return offlineCodeChangeDiscussion(snapshot, options.goal, messages);
  }

  options.onProgress?.({
    type: "step",
    message: "交给 Codex 进行计划讨论；它会按需要只读检查源码。"
  });

  const discussion = await runCodexStructured({
    taskName: "code-change-discussion",
    schemaName: "screeps_code_change_discussion",
    schema: CodeChangeDiscussionSchema,
    instructions: `${CODE_DISCUSSION_INSTRUCTIONS}\n${CODE_DISCUSSION_CONTRACT}\nUse only read-only inspection commands if you need repository context. Keep the result suitable for a human to confirm or refine before patch generation.`,
    input: {
      goal: options.goal ?? defaultGoal(),
      conversation: messages,
      snapshot,
      allowedPaths: ["src/**/*.ts"],
      sourceFileHints: CONTEXT_FILES
    },
    sandbox: "read-only",
    reasoningEffort: process.env.CODE_AGENT_REASONING_EFFORT ?? process.env.CODEX_REASONING_EFFORT,
    onProgress: (message) => options.onProgress?.({ type: "step", message })
  });
  options.onProgress?.({
    type: "step",
    message: `Codex 给出讨论方案：${discussion.status}，风险等级 ${discussion.risk}。`
  });
  return discussion;
}

export async function createCodePatchPlan(snapshot: AiSnapshot, options: CodePatchOptions = {}): Promise<CodePatchPlan> {
  if (options.offline) {
    options.onProgress?.({ type: "step", message: "Offline mode: generated a no-op patch sample." });
    return offlineCodePatchPlan(snapshot, options.goal);
  }

  options.onProgress?.({ type: "step", message: "准备源码上下文。" });
  const sourceContext = await readSourceContext();
  const contextBytes = sourceContext.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
  options.onProgress?.({
    type: "step",
    message: `已准备 ${sourceContext.length} 个上下文文件，约 ${Math.ceil(contextBytes / 1024)} KB。`
  });
  options.onProgress?.({
    type: "step",
    message: "调用 Codex 生成 Patch 计划；本次不允许执行 shell 命令。"
  });
  const plan = await runCodexStructured({
    taskName: "code-patch-plan",
    schemaName: "screeps_code_patch_plan",
    schema: CodePatchPlanSchema,
    instructions: `${CODE_AGENT_INSTRUCTIONS}\n${CODE_PATCH_PLAN_CONTRACT}\nDo not modify files during planning. Use the provided sourceContext instead of shell commands and return a patch plan only.`,
    input: {
      goal: options.goal ?? defaultGoal(),
      discussion: options.discussion ?? null,
      conversation: options.messages ?? [],
      snapshot,
      allowedPaths: ["src/**/*.ts"],
      verificationCommands: VERIFICATION_COMMANDS,
      sourceContext
    },
    sandbox: "read-only",
    reasoningEffort: process.env.CODE_AGENT_REASONING_EFFORT ?? process.env.CODEX_REASONING_EFFORT,
    disableShellTool: true,
    onProgress: (message) => options.onProgress?.({ type: "step", message })
  });
  options.onProgress?.({
    type: "step",
    message: `Codex 返回 ${plan.files.length} 个文件改动，风险等级 ${plan.risk}。`
  });
  return plan;
}

async function readSourceContext(): Promise<SourceContextFile[]> {
  return Promise.all(
    CONTEXT_FILES.map(async (filePath) => ({
      path: filePath,
      content: await readFile(filePath, "utf8")
    }))
  );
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
      alreadyApplied: false,
      deployed: false,
      checks
    };
  }

  const rawPatch = parsed.files.map((file) => file.patch.trimEnd()).join("\n\n") + "\n";
  const patch = normalizePatchHunkCounts(rawPatch);
  const patchPath = path.join(runDir, "changes.patch");
  await writeFile(patchPath, patch, "utf8");

  const applyCheck = await runCommand("git", ["apply", "--check", patchPath]);
  checks.push(applyCheck);

  let alreadyApplied = false;
  if (applyCheck.exitCode !== 0) {
    const reverseCheck = await runCommand("git", ["apply", "--reverse", "--check", patchPath]);
    checks.push(reverseCheck);

    if (reverseCheck.exitCode !== 0) {
      throw new Error(
        [
          `${applyCheck.command} failed with exit code ${applyCheck.exitCode}`,
          applyCheck.stdout,
          applyCheck.stderr,
          `${reverseCheck.command} failed with exit code ${reverseCheck.exitCode}`,
          reverseCheck.stdout,
          reverseCheck.stderr
        ]
          .filter(Boolean)
          .join("\n")
      );
    }

    alreadyApplied = true;
  }

  if (options.verify === false && !options.deploy) {
    return {
      runDir,
      patchPath,
      applied: alreadyApplied,
      alreadyApplied,
      deployed: false,
      checks
    };
  }

  if (!alreadyApplied) {
    checks.push(await runChecked("git", ["apply", patchPath]));
  }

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
    alreadyApplied,
    deployed: Boolean(options.deploy),
    checks
  };
}

function offlineCodePatchPlan(snapshot: AiSnapshot, goal?: string): CodePatchPlan {
  return {
    version: 1,
    title: "No-op sample code plan",
    summary: `Offline mode inspected ${Object.keys(snapshot.rooms).length} room snapshot(s) and did not request a source change.`,
    rationale: [goal ?? defaultGoal(), "Offline mode is used to verify the code-agent pipeline without calling Codex."],
    risk: "low",
    deploySafe: false,
    files: [],
    verification: ["npm run typecheck", "npm run build"]
  };
}

function offlineCodeChangeDiscussion(
  snapshot: AiSnapshot,
  goal?: string,
  messages: CodeConversationMessage[] = []
): CodeChangeDiscussion {
  const roomCount = Object.keys(snapshot.rooms).length;
  const latestUserMessage = [...messages].reverse().find((message) => message.role === "user")?.content ?? goal ?? defaultGoal();
  return {
    version: 1,
    status: "ready",
    title: "本地讨论样例",
    reply: "这是本地样例讨论结果：建议先确认一个小范围、安全的机器人行为改动，再生成 Patch。",
    workLog: [
      "读取本地样例快照。",
      "确认当前是 offline 样例流程，不会调用 Codex。",
      "整理出一个小范围改动方向供确认。"
    ],
    observations: [`当前快照包含 ${roomCount} 个房间。`, "Offline mode 不会调用 Codex，也不会读取额外上下文。"],
    recommendedChange: "保持改动范围很小，只针对当前目标生成可审查的 Patch。",
    options: [
      {
        title: "小范围改动",
        summary: "只调整一个行为点，并保留现有生存兜底逻辑。",
        tradeoff: "收益有限，但便于验证和回滚。",
        risk: "low"
      }
    ],
    questions: [],
    acceptanceCriteria: ["Patch 只修改 src/*.ts。", "npm run typecheck 和 npm run build 通过。"],
    risk: "low",
    deploySafe: false,
    implementationBrief: latestUserMessage
  };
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

function normalizePatchHunkCounts(patch: string): string {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const normalized: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (!hunk) {
      normalized.push(line);
      continue;
    }

    const hunkLines: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    let cursor = index + 1;

    for (; cursor < lines.length; cursor += 1) {
      let hunkLine = lines[cursor];
      if (hunkLine.startsWith("diff --git ") || hunkLine.startsWith("@@ ")) {
        break;
      }

      if (hunkLine === "") {
        const nextLine = lines[cursor + 1] ?? "";
        if (!isHunkBodyLine(nextLine)) {
          break;
        }
        hunkLine = " ";
      }

      if (!isHunkBodyLine(hunkLine)) {
        break;
      }

      hunkLines.push(hunkLine);
      const marker = hunkLine[0];
      if (marker === " " || marker === "-") {
        oldCount += 1;
      }
      if (marker === " " || marker === "+") {
        newCount += 1;
      }
    }

    normalized.push(`@@ -${hunk[1]},${oldCount} +${hunk[2]},${newCount} @@${hunk[3]}`);
    normalized.push(...hunkLines);
    index = cursor - 1;
  }

  return normalized.join("\n");
}

function isHunkBodyLine(line: string): boolean {
  return Boolean(line) && [" ", "+", "-", "\\"].includes(line[0]);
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
    const commandText = [command, ...args].join(" ");
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: process.cwd(),
        shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)
      });
    } catch (error) {
      resolve({
        command: commandText,
        exitCode: 1,
        stdout: "",
        stderr: errorMessage(error),
        durationMs: Date.now() - startedAt
      });
      return;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout?.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr?.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({
        command: commandText,
        exitCode: 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: [Buffer.concat(stderr).toString("utf8"), errorMessage(error)].filter(Boolean).join("\n"),
        durationMs: Date.now() - startedAt
      });
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({
        command: commandText,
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
