import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import type { CodeChangeDiscussion, CodeConversationMessage } from "../code-agent-engine";
import {
  applyCodePatchPlan,
  createCodeChangeDiscussion,
  createCodePatchPlan
} from "../code-agent-engine";
import { readCodexConfig, readScreepsConfig, updateCodexConfig, updateScreepsConfig } from "../env-config";
import {
  createDirectiveFromSnapshot,
  loadLiveDirective,
  loadLiveSnapshot,
  normalizeManualDirective,
  writeLiveDirective
} from "../strategy-engine";
import { screepsSettings } from "../screeps-client";

config({ quiet: true });

const dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.join(dirname, "static");
const host = process.env.DASHBOARD_HOST ?? "127.0.0.1";
const port = Number(process.env.DASHBOARD_PORT ?? 8787);

createServer((request, response) => {
  void route(request, response);
}).listen(port, host, () => {
  console.log(`Dashboard running at http://${host}:${port}`);
});

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);

    if (request.method === "GET" && url.pathname === "/api/state") {
      await state(response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/analyze") {
      await analyze(response, url.searchParams.get("offline") === "1");
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/directive") {
      await saveDirective(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/code-agent/discuss") {
      await codeAgentDiscuss(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/code-agent/discuss-stream") {
      await codeAgentDiscussStream(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/code-agent/plan") {
      await codeAgentPlan(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/code-agent/plan-stream") {
      await codeAgentPlanStream(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/code-agent/apply") {
      await codeAgentApply(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/config/codex") {
      await codexConfig(response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/config/codex") {
      await saveCodexConfig(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/config/screeps") {
      await screepsConfig(response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/config/screeps") {
      await saveScreepsConfig(request, response);
      return;
    }

    if (request.method === "GET") {
      await staticFile(url.pathname, response);
      return;
    }

    json(response, 405, { ok: false, error: "不支持的请求方法。" });
  } catch (error) {
    console.error(`[dashboard] ${request.method ?? "UNKNOWN"} ${request.url ?? "/"} failed: ${errorMessage(error)}`);
    json(response, 500, { ok: false, error: errorMessage(error) });
  }
}

async function state(response: ServerResponse): Promise<void> {
  const screepsConfigView = await readScreepsConfig();

  if (!screepsConfigView.tokenConfigured) {
    json(response, 200, {
      ok: false,
      errors: ["尚未配置 Screeps Token。"],
      settings: {
        ...screepsSettings(),
        model: process.env.CODEX_MODEL ?? "gpt-5.5",
        agent: "codex",
        baseUrl: process.env.CODEX_BASE_URL ? redactBaseUrl(process.env.CODEX_BASE_URL) : "default",
        host: process.env.SCREEPS_HOST ?? "screeps.com"
      },
      loadedAt: new Date().toISOString()
    });
    return;
  }

  const [snapshotResult, directiveResult] = await Promise.allSettled([loadLiveSnapshot(), loadLiveDirective()]);
  const snapshot = snapshotResult.status === "fulfilled" ? snapshotResult.value : undefined;
  const directive = directiveResult.status === "fulfilled" ? directiveResult.value : undefined;
  const errors = [snapshotResult, directiveResult]
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => errorMessage(result.reason));

  json(response, 200, {
    ok: errors.length === 0 || Boolean(snapshot),
    errors,
    snapshot,
    directive,
    settings: {
      ...screepsSettings(),
      model: process.env.CODEX_MODEL ?? "gpt-5.5",
      agent: "codex",
      baseUrl: process.env.CODEX_BASE_URL ? redactBaseUrl(process.env.CODEX_BASE_URL) : "default",
      host: process.env.SCREEPS_HOST ?? "screeps.com"
    },
    loadedAt: new Date().toISOString()
  });
}

async function analyze(response: ServerResponse, offline: boolean): Promise<void> {
  const snapshot = await loadLiveSnapshot();
  const directive = await createDirectiveFromSnapshot(snapshot, { offline });
  await writeLiveDirective(directive);
  json(response, 200, { ok: true, snapshot, directive });
}

async function saveDirective(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  const snapshot = await loadLiveSnapshot();
  const directive = normalizeManualDirective(body.directive ?? body, snapshot);
  await writeLiveDirective(directive);
  json(response, 200, { ok: true, snapshot, directive });
}

async function codeAgentDiscuss(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  console.log(`[code-agent] discuss started at ${new Date().toISOString()}`);
  const snapshot = await loadLiveSnapshot();
  const discussion = await createCodeChangeDiscussion(snapshot, {
    goal: typeof body.goal === "string" ? body.goal : undefined,
    messages: conversationMessages(body.messages),
    offline: body.offline === true
  });
  console.log(`[code-agent] discuss finished at ${new Date().toISOString()}`);
  json(response, 200, { ok: true, snapshot, discussion });
}

async function codeAgentDiscussStream(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  response.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive"
  });

  const send = (payload: unknown): void => {
    response.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    console.log(`[code-agent] stream discuss started at ${new Date().toISOString()}`);
    send({ type: "step", message: "读取 Screeps 房间快照。" });
    const snapshot = await loadLiveSnapshot();
    send({ type: "step", message: `读取到 ${Object.keys(snapshot.rooms).length} 个房间，tick ${snapshot.tick}。` });
    const discussion = await createCodeChangeDiscussion(snapshot, {
      goal: typeof body.goal === "string" ? body.goal : undefined,
      messages: conversationMessages(body.messages),
      offline: body.offline === true,
      onProgress: send
    });
    send({ type: "step", message: "讨论方案已生成，正在发送最终结果。" });
    send({ type: "result", snapshot, discussion });
    console.log(`[code-agent] stream discuss finished at ${new Date().toISOString()}`);
  } catch (error) {
    send({ type: "error", error: errorMessage(error) });
    console.error(`[code-agent] stream discuss failed: ${errorMessage(error)}`);
  } finally {
    response.end();
  }
}

async function codeAgentPlan(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  console.log(`[code-agent] plan started at ${new Date().toISOString()}`);
  const snapshot = await loadLiveSnapshot();
  const plan = await createCodePatchPlan(snapshot, {
    goal: typeof body.goal === "string" ? body.goal : undefined,
    discussion: codeChangeDiscussion(body.discussion),
    messages: conversationMessages(body.messages),
    offline: body.offline === true
  });
  console.log(`[code-agent] plan finished at ${new Date().toISOString()}`);
  json(response, 200, { ok: true, snapshot, plan });
}

async function codeAgentPlanStream(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  response.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive"
  });

  const send = (payload: unknown): void => {
    response.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    console.log(`[code-agent] stream plan started at ${new Date().toISOString()}`);
    send({ type: "step", message: "读取 Screeps 房间快照。" });
    const snapshot = await loadLiveSnapshot();
    send({ type: "step", message: `读取到 ${Object.keys(snapshot.rooms).length} 个房间，tick ${snapshot.tick}。` });
    const plan = await createCodePatchPlan(snapshot, {
      goal: typeof body.goal === "string" ? body.goal : undefined,
      discussion: codeChangeDiscussion(body.discussion),
      messages: conversationMessages(body.messages),
      offline: body.offline === true,
      onProgress: send
    });
    send({ type: "step", message: "Patch 计划已生成，正在发送最终结果。" });
    send({ type: "result", snapshot, plan });
    console.log(`[code-agent] stream plan finished at ${new Date().toISOString()}`);
  } catch (error) {
    send({ type: "error", error: errorMessage(error) });
    console.error(`[code-agent] stream plan failed: ${errorMessage(error)}`);
  } finally {
    response.end();
  }
}

async function codeAgentApply(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  console.log(`[code-agent] apply started at ${new Date().toISOString()}`);
  const result = await applyCodePatchPlan(body.plan, {
    deploy: body.deploy === true,
    verify: true
  });
  console.log(`[code-agent] apply finished at ${new Date().toISOString()}`);
  json(response, 200, { ok: true, result });
}

async function codexConfig(response: ServerResponse): Promise<void> {
  json(response, 200, { ok: true, config: await readCodexConfig() });
}

async function saveCodexConfig(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  json(response, 200, { ok: true, config: await updateCodexConfig(body) });
}

async function screepsConfig(response: ServerResponse): Promise<void> {
  json(response, 200, { ok: true, config: await readScreepsConfig() });
}

async function saveScreepsConfig(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  json(response, 200, { ok: true, config: await updateScreepsConfig(body) });
}

async function staticFile(urlPath: string, response: ServerResponse): Promise<void> {
  const fileName = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const resolved = path.resolve(staticDir, fileName);

  if (!resolved.startsWith(staticDir)) {
    json(response, 403, { ok: false, error: "禁止访问。" });
    return;
  }

  try {
    const data = await readFile(resolved);
    response.writeHead(200, {
      "Content-Type": contentType(resolved),
      "Cache-Control": "no-store"
    });
    response.end(data);
  } catch {
    json(response, 404, { ok: false, error: "未找到。" });
  }
}

function json(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function conversationMessages(value: unknown): CodeConversationMessage[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((message): message is Record<string, unknown> => message !== null && typeof message === "object")
    .map((message): CodeConversationMessage => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: String(message.content ?? "").trim().slice(0, 5000)
    }))
    .filter((message) => message.content.length > 0)
    .slice(-16);
}

function codeChangeDiscussion(value: unknown): CodeChangeDiscussion | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  return value as CodeChangeDiscussion;
}

function contentType(filePath: string): string {
  if (filePath.endsWith(".html")) {
    return "text/html; charset=utf-8";
  }
  if (filePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (filePath.endsWith(".js")) {
    return "text/javascript; charset=utf-8";
  }
  return "application/octet-stream";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redactBaseUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "configured";
  }
}
