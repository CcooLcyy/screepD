import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export interface CodexStructuredOptions<T> {
  taskName: string;
  schemaName: string;
  schema: z.ZodType<T>;
  instructions: string;
  input: unknown;
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  reasoningEffort?: string;
  disableShellTool?: boolean;
  onProgress?: (message: string) => void;
}

interface CodexCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export async function runCodexStructured<T>(options: CodexStructuredOptions<T>): Promise<T> {
  const runDir = path.join(".screepd", "codex", runId(options.taskName));
  await mkdir(runDir, { recursive: true });

  const schemaPath = path.join(runDir, "schema.json");
  const outputPath = path.join(runDir, "output.json");
  const promptPath = path.join(runDir, "prompt.txt");
  const stdoutPath = path.join(runDir, "stdout.txt");
  const stderrPath = path.join(runDir, "stderr.txt");
  const resultPath = path.join(runDir, "result.json");
  const schema = z.toJSONSchema(options.schema, {
    target: "draft-07",
    unrepresentable: "any"
  });
  const prompt = buildPrompt(options);

  await writeFile(schemaPath, JSON.stringify(schema, null, 2), "utf8");
  await writeFile(promptPath, prompt, "utf8");

  options.onProgress?.(`运行目录已创建：${runDir}`);
  const result = await runCodexExec({
    prompt,
    outputPath,
    stdoutPath,
    stderrPath,
    resultPath,
    schemaPath,
    sandbox: options.sandbox ?? "read-only",
    reasoningEffort: options.reasoningEffort,
    disableShellTool: options.disableShellTool,
    onProgress: options.onProgress
  });

  if (result.exitCode !== 0) {
    throw new Error(
      [
        `codex exec failed with exit code ${result.exitCode}`,
        summarizeFailureOutput(result.stderr),
        `Run directory: ${runDir}`
      ]
        .filter(Boolean)
        .join("\n")
    );
  }

  options.onProgress?.("Codex 已返回结果，正在读取结构化 JSON。");
  const rawOutput = await readFile(outputPath, "utf8").catch(() => result.stdout);
  const parsed = parseJsonObject(rawOutput);
  const validated = options.schema.parse(parsed);
  options.onProgress?.("结构化结果已通过 schema 校验。");
  return validated;
}

function buildPrompt<T>(options: CodexStructuredOptions<T>): string {
  return [
    "You are running inside an automated screepD workflow.",
    "Follow the task instructions exactly and produce the final answer as JSON matching the supplied output schema.",
    "Do not wrap the final JSON in Markdown.",
    `Output schema name: ${options.schemaName}`,
    "",
    "Task instructions:",
    options.instructions,
    "",
    "Task input JSON:",
    JSON.stringify(options.input, null, 2)
  ].join("\n");
}

async function runCodexExec(options: {
  prompt: string;
  outputPath: string;
  stdoutPath: string;
  stderrPath: string;
  resultPath: string;
  schemaPath: string;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  reasoningEffort?: string;
  disableShellTool?: boolean;
  onProgress?: (message: string) => void;
}): Promise<CodexCommandResult> {
  const startedAt = Date.now();
  const { command, shell } = codexCommand();
  let heartbeatCount = 0;
  const args = [
    "exec",
    "--json",
    "--color",
    "never",
    "--sandbox",
    options.sandbox,
    "--output-schema",
    options.schemaPath,
    "--output-last-message",
    options.outputPath,
    "--ephemeral",
    "-c",
    'approval_policy="never"',
    ...codexConfigArgs(options),
    "-"
  ];

  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: process.env,
      shell
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    let timedOut = false;
    const heartbeat = setInterval(() => {
      heartbeatCount += 1;
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      if (heartbeatCount === 1) {
        options.onProgress?.(`Codex 正在生成结构化结果，已等待 ${seconds} 秒。`);
      } else {
        options.onProgress?.(`仍在等待 Codex 返回，已等待 ${seconds} 秒。`);
      }
    }, 30000);
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, codexTimeoutMs());

    child.stdout?.on("data", (chunk) => {
      const buffer = Buffer.from(chunk);
      stdout.push(buffer);
      stdoutBuffer += stripAnsi(buffer.toString("utf8"));
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const message = progressMessageFromJsonEvent(line);
        if (message) {
          options.onProgress?.(message);
        }
      }
    });
    child.stderr?.on("data", (chunk) => {
      const buffer = Buffer.from(chunk);
      stderr.push(buffer);
      stderrBuffer += stripAnsi(buffer.toString("utf8"));
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const message = progressMessageFromStderr(line);
        if (message) {
          options.onProgress?.(message);
        }
      }
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      void persistCodexResult(options, {
        exitCode: 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: [Buffer.concat(stderr).toString("utf8"), error.message].filter(Boolean).join("\n"),
        durationMs: Date.now() - startedAt
      }).then(resolve);
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      const trailing = stderrBuffer.trim();
      const trailingStdout = stdoutBuffer.trim();
      const trailingJsonMessage = progressMessageFromJsonEvent(trailingStdout);
      if (trailingJsonMessage) {
        options.onProgress?.(trailingJsonMessage);
      }
      const trailingMessage = progressMessageFromStderr(trailing);
      if (trailingMessage) {
        options.onProgress?.(trailingMessage);
      }
      void persistCodexResult(options, {
        exitCode: timedOut ? 124 : code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: [
          Buffer.concat(stderr).toString("utf8"),
          timedOut ? `codex exec timed out after ${codexTimeoutMs()}ms` : ""
        ]
          .filter(Boolean)
          .join("\n"),
        durationMs: Date.now() - startedAt
      }).then(resolve);
    });

    child.stdin?.end(options.prompt);
  });
}

async function persistCodexResult(
  options: { stdoutPath: string; stderrPath: string; resultPath: string },
  result: CodexCommandResult
): Promise<CodexCommandResult> {
  await Promise.all([
    writeFile(options.stdoutPath, result.stdout, "utf8"),
    writeFile(options.stderrPath, result.stderr, "utf8"),
    writeFile(
      options.resultPath,
      JSON.stringify(
        {
          exitCode: result.exitCode,
          durationMs: result.durationMs
        },
        null,
        2
      ),
      "utf8"
    )
  ]);
  return result;
}

function codexCommand(): { command: string; shell: boolean } {
  const configured = process.env.CODEX_BIN;
  if (configured) {
    return {
      command: configured,
      shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(configured)
    };
  }

  const localCommand = path.join(
    process.cwd(),
    "node_modules",
    ".bin",
    process.platform === "win32" ? "codex.cmd" : "codex"
  );
  if (existsSync(localCommand)) {
    return {
      command: localCommand,
      shell: process.platform === "win32"
    };
  }

  return {
    command: process.platform === "win32" ? "codex.cmd" : "codex",
    shell: process.platform === "win32"
  };
}

function progressMessageFromStderr(line: string): string | undefined {
  const message = stripAnsi(line).trim();
  if (!message) {
    return undefined;
  }

  if (isNoisyCodexLine(message)) {
    return undefined;
  }

  if (message.startsWith("OpenAI Codex")) {
    return undefined;
  }

  if (message.startsWith("ERROR") || message.includes(" failed ")) {
    return compactProgressMessage(message);
  }

  return undefined;
}

function progressMessageFromJsonEvent(line: string): string | undefined {
  const text = stripAnsi(line).trim();
  if (!text || !text.startsWith("{")) {
    return undefined;
  }

  let event: unknown;
  try {
    event = JSON.parse(text);
  } catch {
    return undefined;
  }

  if (!event || typeof event !== "object") {
    return undefined;
  }

  const record = event as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "turn.started") {
    return "Codex 已开始处理这轮对话。";
  }
  if (type === "turn.completed") {
    return "Codex 已完成这轮分析。";
  }
  if (type === "turn.failed") {
    return "Codex 这轮分析失败。";
  }
  if (type === "error") {
    const message = typeof record.message === "string" ? record.message : "Codex 返回错误。";
    return compactProgressMessage(`Codex 错误：${message}`);
  }

  const item = record.item;
  if (!item || typeof item !== "object") {
    return undefined;
  }

  const itemRecord = item as Record<string, unknown>;
  const itemType = typeof itemRecord.type === "string" ? itemRecord.type : "";
  if (itemType === "agent_message") {
    return visibleAgentMessage(itemRecord.text);
  }
  if (itemType === "command_execution") {
    return commandExecutionMessage(type, itemRecord);
  }
  if (itemType.includes("reasoning")) {
    return visibleReasoningSummary(itemRecord);
  }

  return undefined;
}

function visibleAgentMessage(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const message = sanitizeVisibleText(value);
  if (!message || looksLikeStructuredPayload(message)) {
    return undefined;
  }

  return `Codex：${compactProgressMessage(message)}`;
}

function commandExecutionMessage(eventType: string, item: Record<string, unknown>): string | undefined {
  const command = typeof item.command === "string" ? item.command : "";
  const summary = summarizeCommand(command);
  if (!summary) {
    return undefined;
  }

  if (eventType === "item.started") {
    return `正在执行：${summary}`;
  }

  if (eventType === "item.completed") {
    const exitCode = typeof item.exit_code === "number" ? item.exit_code : undefined;
    if (exitCode === 0) {
      return `已完成：${summary}`;
    }
    if (exitCode !== undefined) {
      return `执行失败：${summary}（退出码 ${exitCode}）`;
    }
  }

  return undefined;
}

function visibleReasoningSummary(item: Record<string, unknown>): string | undefined {
  const summary = firstString(item.summary) ?? firstString(item.text) ?? firstString(item.message);
  const message = sanitizeVisibleText(summary ?? "");
  if (!message || looksLikeStructuredPayload(message)) {
    return undefined;
  }

  return `Codex：${compactProgressMessage(message)}`;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item);
      if (found) {
        return found;
      }
    }
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
      const found = firstString(item);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function sanitizeVisibleText(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim();
}

function looksLikeStructuredPayload(message: string): boolean {
  const trimmed = message.trim();
  return (
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    trimmed.includes('"sourceContext"') ||
    trimmed.includes('"content"') ||
    trimmed.includes('"files"') ||
    trimmed.includes("Task input JSON:")
  );
}

function summarizeCommand(command: string): string | undefined {
  const cleaned = command.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return undefined;
  }
  const lower = cleaned.toLowerCase();

  if (/\bnpm(?:\.cmd)?\s+run\s+(typecheck|build|strategy:sample)\b/i.test(cleaned) || lower.includes("tsc --noemit")) {
    return "运行验证";
  }
  if (/\bgit(?:\.exe)?\s+(status|diff|show)\b/i.test(cleaned)) {
    return "检查工作区改动";
  }
  if (/\brg(?:\.exe)?\b\s+--files\b/i.test(cleaned) || lower.includes("get-childitem")) {
    return "查看项目文件";
  }
  if (/\brg(?:\.exe)?\b/i.test(cleaned) || lower.includes("select-string")) {
    return "搜索相关源码";
  }
  if (lower.includes("get-content") || lower.includes("type ")) {
    return "读取相关源码";
  }
  if (lower.includes("get-location") || /\bpwd\b/i.test(cleaned)) {
    return "确认工作目录";
  }
  if (/\bgit(?:\.exe)?\s+apply\b/i.test(cleaned)) {
    return "检查 Patch";
  }

  return "检查相关上下文";
}

function isNoisyCodexLine(message: string): boolean {
  return (
    message.startsWith("<") ||
    message.startsWith("{") ||
    message.startsWith("[") ||
    message.startsWith("--------") ||
    message === "user" ||
    message === "codex" ||
    message === "succeeded" ||
    message.startsWith("workdir:") ||
    message.startsWith("exec ") ||
    message.includes("chatgpt authentication required to sync remote plugins") ||
    message.includes("failed to warm featured plugin ids cache") ||
    message.includes("codex_core_plugins::manifest") ||
    message.includes("codex_core::shell_snapshot") ||
    message.includes("Cloudflare") ||
    message.includes("challenge-platform") ||
    message.includes("Task instructions:") ||
    message.includes("Task input JSON:")
  );
}

function compactProgressMessage(message: string): string {
  return message.length > 360 ? `${message.slice(0, 360)} ...[truncated]` : message;
}

function summarizeFailureOutput(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => stripAnsi(line).trim())
    .filter(Boolean)
    .filter((line) => !isNoisyCodexLine(line))
    .filter((line) => line.startsWith("ERROR") || line.includes(" failed ") || line.includes("timed out"))
    .slice(-4);
  return lines.length > 0 ? lines.map(compactProgressMessage).join("\n") : "";
}

function codexConfigArgs(options: { reasoningEffort?: string; disableShellTool?: boolean }): string[] {
  const args: string[] = [];
  const model = process.env.CODEX_MODEL;
  const baseUrl = process.env.CODEX_BASE_URL || "https://api.openai.com/v1";
  const effort = options.reasoningEffort || process.env.CODEX_REASONING_EFFORT;

  if (model) {
    args.push("--model", model);
  }
  args.push(
    "-c",
    'model_provider="screepd"',
    "-c",
    'model_providers.screepd.name="screepD Codex"',
    "-c",
    `model_providers.screepd.base_url=${JSON.stringify(baseUrl)}`,
    "-c",
    'model_providers.screepd.env_key="CODEX_API_KEY"',
    "-c",
    'model_providers.screepd.wire_api="responses"'
  );
  if (effort) {
    args.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
  }
  if (options.disableShellTool) {
    args.push("-c", "features.shell_tool=false");
  }

  return args;
}

function codexTimeoutMs(): number {
  const value = Number(process.env.CODEX_EXEC_TIMEOUT_MS ?? 900000);
  return Number.isFinite(value) && value > 0 ? value : 900000;
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start === -1 || end === -1 || end < start) {
      throw new Error("Codex final output did not contain a JSON object.");
    }
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

function runId(taskName: string): string {
  const safeTaskName = taskName.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${safeTaskName}`;
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}
