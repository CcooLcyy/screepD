const roles = ["harvester", "hauler", "builder", "upgrader"];
const roleLabels = {
  harvester: "采集者",
  hauler: "搬运者",
  builder: "建造者",
  upgrader: "升级者"
};
const modeLabels = {
  bootstrap: "启动",
  economy: "经济",
  upgrade: "升级",
  build: "建设",
  defense: "防御",
  expand: "扩张"
};
const modeHints = {
  bootstrap: "启动：刚出生或恢复期，优先活下来、出采集者、稳定能量。",
  economy: "经济：优先维持收入、补基础角色和资源循环。",
  upgrade: "升级：优先升级 controller，提高 RCL。",
  build: "建设：有建筑工地时偏向 builder 和建设进度。",
  defense: "防御：有敌人或威胁时优先防御与保命。",
  expand: "扩张：准备新房间、远程房间或扩大控制范围。"
};
const controllerFocusLabels = {
  ignore: "忽略控制器",
  maintain: "维持控制器",
  upgrade: "升级控制器",
  rush: "冲刺升级"
};
const constructionFocusLabels = {
  none: "暂无建设",
  roads: "道路",
  extensions: "扩展",
  towers: "防御塔",
  storage: "仓库",
  urgent: "紧急建设"
};
const threatLabels = {
  none: "安全",
  watch: "观察",
  defend: "防御",
  evacuate: "撤离"
};
const threatHints = {
  none: "安全：当前快照中没有敌人。",
  watch: "观察：存在潜在风险，保持正常运行并关注变化。",
  defend: "防御：出现敌人或明确威胁，优先防御。",
  evacuate: "撤离：高风险状态，减少非必要活动。"
};

const state = {
  snapshot: null,
  directive: null,
  editorDirty: false,
  openAiConfigDirty: false,
  screepsConfigDirty: false,
  activeView: "overview",
  refreshInFlight: false
};

const els = {
  refreshBtn: byId("refreshBtn"),
  analyzeBtn: byId("analyzeBtn"),
  heuristicBtn: byId("heuristicBtn"),
  saveBtn: byId("saveBtn"),
  openAiSaveBtn: byId("openAiSaveBtn"),
  screepsSaveBtn: byId("screepsSaveBtn"),
  codePlanBtn: byId("codePlanBtn"),
  codeSampleBtn: byId("codeSampleBtn"),
  codeApplyBtn: byId("codeApplyBtn"),
  codeDeployToggle: byId("codeDeployToggle"),
  connectionMeta: byId("connectionMeta"),
  overviewRefreshState: byId("overviewRefreshState"),
  tickValue: byId("tickValue"),
  roomsValue: byId("roomsValue"),
  modeValue: byId("modeValue"),
  modeHint: byId("modeHint"),
  ttlValue: byId("ttlValue"),
  loadedAt: byId("loadedAt"),
  roomsGrid: byId("roomsGrid"),
  directiveEditor: byId("directiveEditor"),
  editorState: byId("editorState"),
  openAiKeyState: byId("openAiKeyState"),
  openAiBaseUrl: byId("openAiBaseUrl"),
  openAiApiKey: byId("openAiApiKey"),
  openAiModel: byId("openAiModel"),
  openAiApiMode: byId("openAiApiMode"),
  openAiReasoning: byId("openAiReasoning"),
  codeAgentReasoning: byId("codeAgentReasoning"),
  screepsTokenState: byId("screepsTokenState"),
  screepsToken: byId("screepsToken"),
  screepsHost: byId("screepsHost"),
  screepsProtocol: byId("screepsProtocol"),
  screepsPort: byId("screepsPort"),
  screepsPath: byId("screepsPath"),
  screepsShard: byId("screepsShard"),
  screepsBranch: byId("screepsBranch"),
  codeGoal: byId("codeGoal"),
  codePlanEditor: byId("codePlanEditor"),
  codeAgentState: byId("codeAgentState"),
  codeAgentBusy: byId("codeAgentBusy"),
  codeAgentSteps: byId("codeAgentSteps"),
  statusText: byId("statusText"),
  eventsList: byId("eventsList")
};
const viewTabs = Array.from(document.querySelectorAll("[data-view]"));
const viewPanels = Array.from(document.querySelectorAll("[data-view-panel]"));

els.refreshBtn.addEventListener("click", () => refresh());
els.analyzeBtn.addEventListener("click", () => analyze(false));
els.heuristicBtn.addEventListener("click", () => analyze(true));
els.saveBtn.addEventListener("click", () => saveDirective());
els.openAiSaveBtn.addEventListener("click", () => saveOpenAiConfig());
els.screepsSaveBtn.addEventListener("click", () => saveScreepsConfig());
els.codePlanBtn.addEventListener("click", () => planCode(false));
els.codeSampleBtn.addEventListener("click", () => planCode(true));
els.codeApplyBtn.addEventListener("click", () => applyCodePlan());
for (const toggle of document.querySelectorAll(".collapse-toggle")) {
  toggle.addEventListener("click", () => togglePanel(toggle));
}
for (const tab of viewTabs) {
  tab.addEventListener("click", () => setView(tab.dataset.view ?? "overview"));
}
window.addEventListener("hashchange", () => setView(location.hash.slice(1) || "overview", false));
els.directiveEditor.addEventListener("input", () => {
  state.editorDirty = true;
  els.editorState.textContent = "已修改";
});

for (const input of [
  els.openAiBaseUrl,
  els.openAiApiKey,
  els.openAiModel,
  els.openAiApiMode,
  els.openAiReasoning,
  els.codeAgentReasoning
]) {
  input.addEventListener("input", () => {
    state.openAiConfigDirty = true;
    els.openAiKeyState.textContent = "已修改";
  });
}

for (const input of [
  els.screepsToken,
  els.screepsHost,
  els.screepsProtocol,
  els.screepsPort,
  els.screepsPath,
  els.screepsShard,
  els.screepsBranch
]) {
  input.addEventListener("input", () => {
    state.screepsConfigDirty = true;
    els.screepsTokenState.textContent = "已修改";
  });
}

setView(location.hash.slice(1) || "overview", false);
await Promise.all([loadOpenAiConfig(), loadScreepsConfig(), refresh()]);
setInterval(() => {
  if (state.activeView !== "overview" || state.refreshInFlight) {
    return;
  }

  void refresh({ silent: true });
}, 10000);

async function refresh(options = {}) {
  state.refreshInFlight = true;
  updateOverviewRefreshState("正在刷新");
  await withBusy("刷新中", async () => {
    const data = await api("/api/state");
    if (data.errors?.length) {
      for (const error of data.errors) {
        log(translateMessage(error));
      }
    }
    applyData(data);
    if (!options.silent) {
      log("状态已刷新");
    }
  }, { quiet: options.silent === true });
  state.refreshInFlight = false;
  updateOverviewRefreshState("自动刷新中，每 10 秒更新一次");
}

async function loadOpenAiConfig() {
  const data = await api("/api/config/openai");
  applyOpenAiConfig(data.config);
}

async function loadScreepsConfig() {
  const data = await api("/api/config/screeps");
  applyScreepsConfig(data.config);
}

async function saveOpenAiConfig() {
  await withBusy("保存 OpenAI 配置中", async () => {
    const payload = {
      baseUrl: els.openAiBaseUrl.value,
      model: els.openAiModel.value,
      apiMode: els.openAiApiMode.value,
      reasoningEffort: els.openAiReasoning.value,
      codeAgentReasoningEffort: els.codeAgentReasoning.value
    };

    if (els.openAiApiKey.value.trim()) {
      payload.apiKey = els.openAiApiKey.value.trim();
    }

    const data = await api("/api/config/openai", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    state.openAiConfigDirty = false;
    applyOpenAiConfig(data.config);
    log("OpenAI 配置已保存");
  });
}

async function saveScreepsConfig() {
  await withBusy("保存 Screeps 配置中", async () => {
    const payload = {
      host: els.screepsHost.value,
      protocol: els.screepsProtocol.value,
      port: els.screepsPort.value,
      path: els.screepsPath.value,
      shard: els.screepsShard.value,
      branch: els.screepsBranch.value
    };

    if (els.screepsToken.value.trim()) {
      payload.token = els.screepsToken.value.trim();
    }

    const data = await api("/api/config/screeps", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    state.screepsConfigDirty = false;
    applyScreepsConfig(data.config);
    log("Screeps 配置已保存");
    await refresh();
  });
}

async function analyze(offline) {
  await withBusy(offline ? "生成本地策略中" : "GPT 分析中", async () => {
    const data = await api(`/api/analyze${offline ? "?offline=1" : ""}`, { method: "POST" });
    applyData(data);
    state.editorDirty = false;
    log(offline ? "本地策略已写入" : "GPT 策略已写入");
  });
}

async function saveDirective() {
  await withBusy("保存策略中", async () => {
    const directive = JSON.parse(els.directiveEditor.value);
    const data = await api("/api/directive", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ directive })
    });
    applyData(data);
    state.editorDirty = false;
    log("策略已保存");
  });
}

async function planCode(offline) {
  const label = offline ? "生成 no-op Patch 计划中" : "生成 Patch 计划中";
  await withBusy(label, async () => {
    beginCodeAgentTask(label);
    const data = await streamCodePlan({
      goal: els.codeGoal.value,
      offline
    });
    els.codePlanEditor.value = JSON.stringify(data.plan, null, 2);
    els.codeAgentState.textContent = offline ? "样例已生成" : "计划已生成";
    log(offline ? "代码 Patch 样例已生成" : "模型代码 Patch 计划已生成");
    endCodeAgentTask(offline ? "样例已生成" : "Patch 计划已生成");
  });
}

async function applyCodePlan() {
  await withBusy("应用 Patch 中", async () => {
    beginCodeAgentTask("应用 Patch 并运行验证");
    const plan = JSON.parse(els.codePlanEditor.value);
    const data = await api("/api/code-agent/apply", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        plan,
        deploy: els.codeDeployToggle.checked
      })
    });
    els.codeAgentState.textContent = data.result.deployed ? "已部署" : data.result.applied ? "已验证" : "无改动";
    log(`代码 Agent 完成：${data.result.runDir}`);
    endCodeAgentTask(data.result.deployed ? "已部署" : data.result.applied ? "已验证" : "无改动");
  });
}

async function streamCodePlan(payload) {
  let streamedText = "";
  const response = await fetch("/api/code-agent/plan-stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok || !response.body) {
    const text = await response.text();
    throw new Error(text || `请求失败：${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }

      const event = JSON.parse(line);
      if (event.type === "step") {
        addCodeAgentStep(event.message);
      } else if (event.type === "model_event") {
        addCodeAgentStep(event.message, "model");
      } else if (event.type === "model_delta") {
        streamedText += event.text;
        els.codePlanEditor.value = streamedText;
      } else if (event.type === "result") {
        addCodeAgentStep("Patch 计划已完成并通过本地解析。", "done");
        return event;
      } else if (event.type === "error") {
        addCodeAgentStep(translateMessage(event.error), "error");
        throw new Error(event.error);
      }
    }
  }

  throw new Error("代码 Agent 流结束，但没有返回最终 Patch 计划。");
}

function applyOpenAiConfig(config) {
  if (!config || state.openAiConfigDirty) {
    return;
  }

  els.openAiBaseUrl.value = config.baseUrl ?? "";
  els.openAiModel.value = config.model ?? "";
  els.openAiApiMode.value = config.apiMode ?? "responses";
  els.openAiReasoning.value = config.reasoningEffort ?? "";
  els.codeAgentReasoning.value = config.codeAgentReasoningEffort ?? "";
  els.openAiApiKey.value = "";
  els.openAiApiKey.placeholder = config.apiKeyConfigured ? `已配置：${config.apiKeyPreview}` : "粘贴 API Key";
  els.openAiKeyState.textContent = config.apiKeyConfigured ? `密钥 ${config.apiKeyPreview}` : "未配置密钥";
}

function applyScreepsConfig(config) {
  if (!config || state.screepsConfigDirty) {
    return;
  }

  els.screepsHost.value = config.host ?? "";
  els.screepsProtocol.value = config.protocol ?? "https";
  els.screepsPort.value = config.port ?? "443";
  els.screepsPath.value = config.path ?? "/";
  els.screepsShard.value = config.shard ?? "shard3";
  els.screepsBranch.value = config.branch ?? "default";
  els.screepsToken.value = "";
  els.screepsToken.placeholder = config.tokenConfigured ? `已配置：${config.tokenPreview}` : "粘贴 Screeps Auth Token";
  els.screepsTokenState.textContent = config.tokenConfigured ? `Token ${config.tokenPreview}` : "未配置 Token";
}

function applyData(data) {
  state.snapshot = data.snapshot ?? state.snapshot;
  state.directive = data.directive ?? state.directive;
  renderSummary(data);
  renderRooms();

  if (!state.editorDirty) {
    els.directiveEditor.value = state.directive ? JSON.stringify(state.directive, null, 2) : "";
    els.editorState.textContent = state.directive ? "已加载" : "空";
  }
}

function renderSummary(data) {
  const snapshot = state.snapshot;
  const directive = state.directive;
  const roomCount = snapshot?.rooms ? Object.keys(snapshot.rooms).length : 0;
  const ttl = snapshot && directive ? directive.expiresAt - snapshot.tick : null;

  els.tickValue.textContent = snapshot?.tick ?? "-";
  els.roomsValue.textContent = String(roomCount || "-");
  els.modeValue.textContent = labelFor(modeLabels, directive?.globalMode);
  els.modeHint.textContent = labelFor(modeHints, directive?.globalMode, "当前策略的全局运行目标");
  els.ttlValue.textContent = ttl === null ? "-" : `${ttl} ticks`;
  els.loadedAt.textContent = data.loadedAt ? new Date(data.loadedAt).toLocaleTimeString() : "-";

  const settings = data.settings;
  if (settings) {
    els.connectionMeta.textContent = `Host ${settings.host} / Shard ${settings.shard} / Branch ${settings.branch} / 模型 ${settings.model} / API ${apiModeLabel(settings.apiMode)}`;
  }
}

function renderRooms() {
  els.roomsGrid.replaceChildren();
  const rooms = state.snapshot?.rooms;

  if (!rooms || Object.keys(rooms).length === 0) {
    const empty = div("empty");
    empty.textContent = "暂无房间快照";
    els.roomsGrid.append(empty);
    return;
  }

  for (const room of Object.values(rooms)) {
    els.roomsGrid.append(roomCard(room));
  }
}

function roomCard(room) {
  const directive = state.directive?.rooms?.[room.name] ?? {};
  const card = document.createElement("article");
  card.className = "room-card";

  const head = div("room-head");
  const titleWrap = document.createElement("div");
  const title = document.createElement("h3");
  title.className = "room-name";
  title.textContent = room.name;
  const subtitle = div("room-subtitle");
  subtitle.textContent = `控制器等级 ${room.rcl} / 能量 ${room.energyAvailable}/${room.energyCapacityAvailable}`;
  titleWrap.append(title, subtitle);
  const threat = span(`pill ${directive.threatLevel ?? "none"}`, labelFor(threatLabels, directive.threatLevel));
  head.append(titleWrap, threat);
  const threatHelp = div("room-status-help");
  threatHelp.textContent = labelFor(threatHints, directive.threatLevel, "当前房间威胁等级");

  const bars = div("bars");
  bars.append(
    barRow("能量", room.energyAvailable, room.energyCapacityAvailable, "energy"),
    barRow("控制器", room.controllerProgress, room.controllerProgressTotal, "controller")
  );

  const roleGrid = div("role-grid");
  for (const role of roles) {
    const current = room.creeps?.[role] ?? 0;
    const target = directive.roleTargets?.[role];
    const roleEl = div("role");
    roleEl.append(span("", roleLabels[role] ?? role), strong(`${current}${target === undefined ? "" : ` / ${target}`}`));
    roleGrid.append(roleEl);
  }

  const notes = div("room-notes");
  const focus = [
    labelFor(controllerFocusLabels, directive.controllerFocus, ""),
    labelFor(constructionFocusLabels, directive.constructionFocus, "")
  ]
    .filter(Boolean)
    .join(" / ");
  const roomNotes = directive.notes?.join("；");
  notes.textContent = [focus, roomNotes].filter(Boolean).join(" - ");

  card.append(head, threatHelp, bars, roleGrid, notes);
  return card;
}

function barRow(label, value, max, kind) {
  const row = div("bar-row");
  const labelEl = span("", label);
  const bar = div("bar");
  const fill = div(`bar-fill ${kind}`);
  fill.style.width = `${percent(value, max)}%`;
  bar.append(fill);
  const valueEl = span("bar-value", `${shortNumber(value)} / ${shortNumber(max)}`);
  row.append(labelEl, bar, valueEl);
  return row;
}

function percent(value, max) {
  if (!max || max <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((value / max) * 100)));
}

function shortNumber(value) {
  if (typeof value !== "number") {
    return "-";
  }
  if (Math.abs(value) >= 1000000) {
    return `${(value / 1000000).toFixed(1)}百万`;
  }
  if (Math.abs(value) >= 10000) {
    return `${(value / 10000).toFixed(1)}万`;
  }
  return String(value);
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const payload = await response.json();

  if (!response.ok || payload.ok === false) {
    throw new Error(translateMessage(payload.error ?? payload.errors?.join("；") ?? `请求失败：${response.status}`));
  }

  return payload;
}

async function withBusy(label, action, options = {}) {
  if (!options.quiet) {
    setBusy(true, label);
  }
  try {
    await action();
    if (!options.quiet) {
      els.statusText.textContent = "空闲";
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!options.quiet) {
      els.statusText.textContent = "错误";
    }
    if (codeAgentTimer) {
      endCodeAgentTask("失败");
    }
    log(translateMessage(message));
  } finally {
    if (!options.quiet) {
      setBusy(false);
    }
  }
}

function setBusy(isBusy, label = "忙碌中") {
  for (const button of [
    els.refreshBtn,
    els.analyzeBtn,
    els.heuristicBtn,
    els.saveBtn,
    els.openAiSaveBtn,
    els.screepsSaveBtn,
    els.codePlanBtn,
    els.codeSampleBtn,
    els.codeApplyBtn
  ]) {
    button.disabled = isBusy;
  }
  if (isBusy) {
    els.statusText.textContent = label;
  }
}

let codeAgentTimer = null;
let codeAgentStartedAt = 0;

function beginCodeAgentTask(label) {
  codeAgentStartedAt = Date.now();
  clearCodeAgentSteps();
  els.codeAgentBusy.classList.remove("hidden");
  els.codeAgentBusy.textContent = `${label} · 0 秒`;
  els.codeAgentState.textContent = label;
  log(`${label}，请等待模型或验证命令返回`);
  addCodeAgentStep(label);

  if (codeAgentTimer) {
    clearInterval(codeAgentTimer);
  }

  codeAgentTimer = setInterval(() => {
    const seconds = Math.floor((Date.now() - codeAgentStartedAt) / 1000);
    els.codeAgentBusy.textContent = `${label} · ${seconds} 秒`;
  }, 1000);
}

function endCodeAgentTask(label) {
  if (codeAgentTimer) {
    clearInterval(codeAgentTimer);
    codeAgentTimer = null;
  }

  const seconds = Math.floor((Date.now() - codeAgentStartedAt) / 1000);
  els.codeAgentBusy.textContent = `${label} · 用时 ${seconds} 秒`;
  els.codeAgentState.textContent = label;
}

function clearCodeAgentSteps() {
  els.codeAgentSteps.replaceChildren();
}

function addCodeAgentStep(message, className = "") {
  const item = document.createElement("li");
  if (className) {
    item.className = className;
  }
  item.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  els.codeAgentSteps.append(item);
  els.codeAgentSteps.scrollTop = els.codeAgentSteps.scrollHeight;
}

function log(message) {
  const item = document.createElement("li");
  item.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  els.eventsList.prepend(item);

  while (els.eventsList.children.length > 30) {
    els.eventsList.lastElementChild?.remove();
  }
}

function byId(id) {
  return document.getElementById(id);
}

function div(className) {
  const element = document.createElement("div");
  if (className) {
    element.className = className;
  }
  return element;
}

function span(className, text) {
  const element = document.createElement("span");
  if (className) {
    element.className = className;
  }
  element.textContent = text;
  return element;
}

function strong(text) {
  const element = document.createElement("strong");
  element.textContent = text;
  return element;
}

function togglePanel(toggle) {
  const panel = toggle.closest(".collapsible");
  if (!panel) {
    return;
  }

  const expanded = panel.classList.toggle("collapsed") === false;
  toggle.setAttribute("aria-expanded", String(expanded));
}

function setView(view, updateHash = true) {
  const target = viewPanels.some((panel) => panel.dataset.viewPanel === view) ? view : "overview";
  state.activeView = target;

  for (const tab of viewTabs) {
    tab.classList.toggle("active", tab.dataset.view === target);
  }

  for (const panel of viewPanels) {
    panel.classList.toggle("active", panel.dataset.viewPanel === target);
  }

  if (updateHash && location.hash.slice(1) !== target) {
    history.replaceState(null, "", `#${target}`);
  }

  updateOverviewRefreshState(target === "overview" ? "自动刷新中，每 10 秒更新一次" : "切到总览后继续自动刷新");
}

function updateOverviewRefreshState(text) {
  els.overviewRefreshState.textContent = text;
}

function labelFor(labels, value, fallback = "-") {
  if (!value) {
    return fallback;
  }
  return labels[value] ?? value;
}

function apiModeLabel(value) {
  if (value === "responses") {
    return "响应接口";
  }
  if (value === "chat") {
    return "聊天补全接口";
  }
  return value ?? "-";
}

function translateMessage(message) {
  const text = String(message);
  const exact = {
    "SCREEPS_TOKEN is not configured.": "尚未配置 Screeps Token。",
    "Method not allowed": "不支持的请求方法。",
    Forbidden: "禁止访问。",
    "Not found": "未找到。",
    idle: "空闲",
    error: "错误"
  };

  if (exact[text]) {
    return exact[text];
  }

  if (text.startsWith("Missing required environment variable: ")) {
    return `缺少必要环境变量：${text.slice("Missing required environment variable: ".length)}`;
  }

  if (text.startsWith("Screeps API ")) {
    return text.replace("Screeps API", "Screeps API").replace(" failed: ", " 失败：");
  }

  if (text.startsWith("OpenAI API")) {
    return text;
  }

  return text;
}
