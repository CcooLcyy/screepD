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
  codexConfigDirty: false,
  screepsConfigDirty: false,
  activeView: "overview",
  refreshInFlight: false,
  codeConversation: [],
  lastDiscussion: null,
  lastImplementationBrief: "",
  lastPatchPlan: null
};

const els = {
  refreshBtn: byId("refreshBtn"),
  analyzeBtn: byId("analyzeBtn"),
  heuristicBtn: byId("heuristicBtn"),
  saveBtn: byId("saveBtn"),
  codexSaveBtn: byId("codexSaveBtn"),
  screepsSaveBtn: byId("screepsSaveBtn"),
  codeDiscussBtn: byId("codeDiscussBtn"),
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
  codexKeyState: byId("codexKeyState"),
  codexBaseUrl: byId("codexBaseUrl"),
  codexApiKey: byId("codexApiKey"),
  codexModel: byId("codexModel"),
  codexReasoning: byId("codexReasoning"),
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
  codeDiscussionState: byId("codeDiscussionState"),
  codeDiscussionMessages: byId("codeDiscussionMessages"),
  codePlanSummary: byId("codePlanSummary"),
  codeAgentState: byId("codeAgentState"),
  codeAgentBusy: byId("codeAgentBusy"),
  statusText: byId("statusText"),
  eventsList: byId("eventsList")
};
const viewTabs = Array.from(document.querySelectorAll("[data-view]"));
const viewPanels = Array.from(document.querySelectorAll("[data-view-panel]"));

els.refreshBtn.addEventListener("click", () => refresh());
els.analyzeBtn.addEventListener("click", () => analyze(false));
els.heuristicBtn.addEventListener("click", () => analyze(true));
els.saveBtn.addEventListener("click", () => saveDirective());
els.codexSaveBtn.addEventListener("click", () => saveCodexConfig());
els.screepsSaveBtn.addEventListener("click", () => saveScreepsConfig());
els.codeDiscussBtn.addEventListener("click", () => discussCodeChange(false));
els.codePlanBtn.addEventListener("click", () => planCode(false));
els.codeSampleBtn.addEventListener("click", () => planCode(true));
els.codeApplyBtn.addEventListener("click", () => applyCodePlan());
els.codeGoal.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void discussCodeChange(false);
  }
});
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
  els.codexBaseUrl,
  els.codexApiKey,
  els.codexModel,
  els.codexReasoning,
  els.codeAgentReasoning
]) {
  input.addEventListener("input", () => {
    state.codexConfigDirty = true;
    els.codexKeyState.textContent = "已修改";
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
renderCodeDiscussion();
clearCodePlanSummary("尚未讨论修改方案。");
await Promise.all([loadCodexConfig(), loadScreepsConfig(), refresh()]);
setInterval(() => {
  if (state.activeView !== "overview" || state.refreshInFlight) {
    return;
  }

  void refresh({ silent: true });
}, 5000);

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
  updateOverviewRefreshState("自动刷新中，每 5 秒更新一次");
}

async function loadCodexConfig() {
  const data = await api("/api/config/codex");
  applyCodexConfig(data.config);
}

async function loadScreepsConfig() {
  const data = await api("/api/config/screeps");
  applyScreepsConfig(data.config);
}

async function saveCodexConfig() {
  await withBusy("保存 Codex 配置中", async () => {
    const payload = {
      baseUrl: els.codexBaseUrl.value,
      model: els.codexModel.value,
      reasoningEffort: els.codexReasoning.value,
      codeAgentReasoningEffort: els.codeAgentReasoning.value
    };

    if (els.codexApiKey.value.trim()) {
      payload.apiKey = els.codexApiKey.value.trim();
    }

    const data = await api("/api/config/codex", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    state.codexConfigDirty = false;
    applyCodexConfig(data.config);
    log("Codex 配置已保存");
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
  await withBusy(offline ? "生成本地策略中" : "Codex 分析中", async () => {
    const data = await api(`/api/analyze${offline ? "?offline=1" : ""}`, { method: "POST" });
    applyData(data);
    state.editorDirty = false;
    log(offline ? "本地策略已写入" : "Codex 策略已写入");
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

async function discussCodeChange(offline) {
  const userText = els.codeGoal.value.trim();
  if (!userText) {
    throw new Error("请先输入要讨论的修改目标。");
  }

  const label = offline ? "生成本地讨论样例中" : "讨论修改方案中";
  await withBusy(label, async () => {
    beginCodeAgentTask(label, "正在讨论修改方案。");
    const userMessage = { role: "user", content: userText };
    state.codeConversation.push(userMessage);
    state.lastPatchPlan = null;
    els.codeGoal.value = "";
    const payloadMessages = state.codeConversation.slice();
    const assistantMessage = {
      role: "assistant",
      content: "正在思考...",
      pending: true,
      thoughts: [{ text: "正在思考", status: "running" }]
    };
    state.codeConversation.push(assistantMessage);
    renderCodeDiscussion();

    let data;
    try {
      data = await streamCodeDiscussion(
        {
          goal: userText,
          messages: payloadMessages,
          offline
        },
        (message) => appendAssistantThought(assistantMessage, message)
      );
    } catch (error) {
      assistantMessage.pending = false;
      assistantMessage.error = true;
      assistantMessage.content = translateMessage(error instanceof Error ? error.message : String(error));
      renderCodeDiscussion();
      throw error;
    }

    state.lastDiscussion = data.discussion;
    state.lastImplementationBrief = data.discussion.implementationBrief || "";
    assistantMessage.pending = false;
    assistantMessage.content = "思考完成，已整理出方案。";
    assistantMessage.discussion = data.discussion;
    assistantMessage.thoughts = finalThoughts(assistantMessage.thoughts, data.discussion);
    renderCodeDiscussion();
    renderCodeDiscussionSummary(data.discussion);

    const finalLabel = discussionStateLabel(data.discussion.status);
    els.codeAgentState.textContent = finalLabel;
    log(`方案讨论已更新：${finalLabel}`);
    endCodeAgentTask(finalLabel);
  });
}

async function planCode(offline) {
  const label = offline ? "生成 no-op Patch 计划中" : "生成 Patch 计划中";
  await withBusy(label, async () => {
    if (!offline && !state.lastImplementationBrief) {
      throw new Error("请先在左侧对话里敲定方案，再生成 Patch。");
    }

    beginCodeAgentTask(label, "正在生成 Patch 计划。");
    const data = await streamCodePlan({
      goal: state.lastImplementationBrief || els.codeGoal.value.trim() || undefined,
      discussion: state.lastDiscussion,
      messages: state.codeConversation,
      offline
    });
    state.lastPatchPlan = data.plan;
    renderCodePlanSummary(data.plan);
    els.codeAgentState.textContent = offline ? "样例已生成" : "计划已生成";
    log(offline ? "代码 Patch 样例已生成" : "模型代码 Patch 计划已生成");
    endCodeAgentTask(offline ? "样例已生成" : "Patch 计划已生成");
  });
}

async function applyCodePlan() {
  await withBusy("应用 Patch 中", async () => {
    if (!state.lastPatchPlan) {
      throw new Error("请先生成 Patch，再应用并验证。");
    }

    beginCodeAgentTask("应用 Patch 并运行验证", "正在应用 Patch 并运行验证。");
    const plan = state.lastPatchPlan;
    renderCodePlanSummary(plan);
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
    const label = data.result.deployed ? "已部署" : data.result.applied ? "已验证" : "无改动";
    if (data.result.alreadyApplied) {
      log("Patch 已经存在，已直接运行验证。");
    }
    els.codeAgentState.textContent = label;
    log(`代码 Agent 完成：${data.result.runDir}`);
    endCodeAgentTask(label);
  });
}

async function streamCodeDiscussion(payload, onStage) {
  const response = await fetch("/api/code-agent/discuss-stream", {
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
      if (event.type === "result") {
        return event;
      } else if (event.type === "error") {
        throw new Error(event.error);
      } else if (event.type === "step") {
        onStage?.(event.message);
      }
    }
  }

  throw new Error("代码 Agent 流结束，但没有返回最终讨论方案。");
}

async function streamCodePlan(payload) {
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
      if (event.type === "result") {
        return event;
      } else if (event.type === "error") {
        throw new Error(event.error);
      }
    }
  }

  throw new Error("代码 Agent 流结束，但没有返回最终 Patch 计划。");
}

function applyCodexConfig(config) {
  if (!config || state.codexConfigDirty) {
    return;
  }

  els.codexBaseUrl.value = config.baseUrl ?? "";
  els.codexModel.value = config.model ?? "";
  els.codexReasoning.value = config.reasoningEffort ?? "";
  els.codeAgentReasoning.value = config.codeAgentReasoningEffort ?? "";
  els.codexApiKey.value = "";
  els.codexApiKey.placeholder = config.apiKeyConfigured ? `已配置：${config.apiKeyPreview}` : "粘贴 API Key";
  els.codexKeyState.textContent = config.apiKeyConfigured ? `密钥 ${config.apiKeyPreview}` : "未配置密钥";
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
    els.connectionMeta.textContent = `Host ${settings.host} / Shard ${settings.shard} / Branch ${settings.branch} / Agent Codex / 模型 ${settings.model}`;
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
    els.codexSaveBtn,
    els.screepsSaveBtn,
    els.codeDiscussBtn,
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

function beginCodeAgentTask(label, summaryMessage = "正在生成 Patch 计划。") {
  codeAgentStartedAt = Date.now();
  clearCodePlanSummary(summaryMessage);
  els.codeAgentBusy.classList.remove("hidden");
  els.codeAgentBusy.textContent = `${label} · 0 秒`;
  els.codeAgentState.textContent = label;
  log(`${label}，请等待模型或验证命令返回`);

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

function clearCodePlanSummary(message) {
  els.codePlanSummary.className = "patch-summary empty";
  els.codePlanSummary.textContent = message;
}

function renderCodeDiscussion() {
  els.codeDiscussionMessages.replaceChildren();

  if (state.codeConversation.length === 0) {
    const empty = document.createElement("li");
    empty.className = "discussion-empty";
    empty.textContent = "还没有对话。";
    els.codeDiscussionMessages.append(empty);
    els.codeDiscussionState.textContent = "尚未开始";
    return;
  }

  for (const message of state.codeConversation) {
    const item = document.createElement("li");
    item.className = `discussion-message ${message.role}${message.pending ? " pending" : ""}${message.error ? " error" : ""}`;
    const role = div("discussion-role");
    role.textContent = message.role === "assistant" ? "Codex" : "你";
    const body = div("discussion-body");
    if (message.role === "assistant" && (message.pending || message.discussion || message.thoughts)) {
      body.append(assistantDiscussionCard(message));
    } else {
      body.textContent = message.content;
    }
    item.append(role, body);
    els.codeDiscussionMessages.append(item);
  }

  els.codeDiscussionMessages.scrollTop = els.codeDiscussionMessages.scrollHeight;
  els.codeDiscussionState.textContent = state.lastDiscussion
    ? discussionStateLabel(state.lastDiscussion.status)
    : "讨论中";
}

function assistantDiscussionCard(message) {
  const card = div("assistant-card");
  if (message.error) {
    card.classList.add("error");
  }

  const title = div("assistant-card-title");
  const heading = document.createElement("strong");
  heading.textContent = message.discussion?.title || (message.pending ? "正在思考" : "方案讨论");
  title.append(heading);

  const status = span("assistant-card-status", message.error ? "失败" : message.pending ? "正在思考" : statusLabel(message.discussion?.status));
  title.append(status);
  card.append(title);

  if (message.content) {
    const reply = document.createElement("p");
    reply.className = "assistant-card-reply";
    reply.textContent = message.discussion?.reply || message.content;
    card.append(reply);
  }

  if (Array.isArray(message.thoughts) && message.thoughts.length > 0) {
    card.append(thoughtList(message.thoughts, message.pending));
  }

  const discussion = message.discussion;
  if (discussion) {
    if (Array.isArray(discussion.observations) && discussion.observations.length > 0) {
      card.append(chatSection("观察依据", discussion.observations));
    }

    if (discussion.recommendedChange) {
      card.append(chatSection("推荐方案", [discussion.recommendedChange]));
    }

    if (Array.isArray(discussion.options) && discussion.options.length > 0) {
      card.append(chatSection("可选方向", discussion.options.map(optionSummary)));
    }

    if (Array.isArray(discussion.questions) && discussion.questions.length > 0) {
      card.append(chatSection("需要确认", discussion.questions));
    }

    if (Array.isArray(discussion.acceptanceCriteria) && discussion.acceptanceCriteria.length > 0) {
      card.append(chatSection("验收标准", discussion.acceptanceCriteria));
    }
  }

  return card;
}

function thoughtList(thoughts, pending) {
  const wrap = div("assistant-thoughts");
  const title = div("assistant-thoughts-title");
  title.textContent = pending ? "思考中" : "思考过程";
  const list = document.createElement("ol");
  list.className = "assistant-thought-list";

  for (const thought of thoughts) {
    const item = document.createElement("li");
    item.className = thought.status || "done";
    item.append(span("thought-dot", ""), span("thought-label", thought.text));
    list.append(item);
  }

  wrap.append(title, list);
  return wrap;
}

function chatSection(title, items) {
  const section = div("assistant-card-section");
  const label = div("assistant-card-section-title");
  label.textContent = title;
  const list = document.createElement("ul");
  list.className = "assistant-card-list";

  for (const item of items.length ? items : ["无"]) {
    const li = document.createElement("li");
    li.textContent = item;
    list.append(li);
  }

  section.append(label, list);
  return section;
}

function renderCodeDiscussionSummary(discussion) {
  if (!discussion || typeof discussion !== "object") {
    clearCodePlanSummary("讨论方案为空。");
    return;
  }

  els.codePlanSummary.className = "patch-summary";
  els.codePlanSummary.replaceChildren();

  const title = div("patch-summary-title");
  const heading = document.createElement("h3");
  heading.textContent = discussion.title || "修改方案";
  const chips = div("patch-chip-row");
  chips.append(
    chip(statusLabel(discussion.status), discussion.status === "ready" ? "safe" : "blocked"),
    chip(`风险：${riskLabel(discussion.risk)}`, discussion.risk),
    chip(discussion.deploySafe ? "可部署" : "先验证", discussion.deploySafe ? "safe" : "blocked")
  );
  title.append(heading, chips);

  const reply = document.createElement("p");
  reply.className = "patch-summary-text";
  reply.textContent = discussion.reply || "Codex 没有提供讨论说明。";
  els.codePlanSummary.append(title, reply);

  if (Array.isArray(discussion.observations) && discussion.observations.length > 0) {
    els.codePlanSummary.append(summarySection("观察依据", discussion.observations));
  }

  if (discussion.recommendedChange) {
    els.codePlanSummary.append(summarySection("建议方向", [discussion.recommendedChange]));
  }

  if (Array.isArray(discussion.options) && discussion.options.length > 0) {
    els.codePlanSummary.append(summarySection("可选方案", discussion.options.map(optionSummary)));
  }

  if (Array.isArray(discussion.questions) && discussion.questions.length > 0) {
    els.codePlanSummary.append(summarySection("需要确认", discussion.questions));
  }

  if (Array.isArray(discussion.acceptanceCriteria) && discussion.acceptanceCriteria.length > 0) {
    els.codePlanSummary.append(summarySection("验收标准", discussion.acceptanceCriteria));
  }

  if (discussion.implementationBrief) {
    els.codePlanSummary.append(summarySection("生成 Patch 将使用", [discussion.implementationBrief]));
  }
}

function appendAssistantThought(message, rawStage) {
  const text = normalizeThought(rawStage);
  if (!text) {
    return;
  }

  const thoughts = Array.isArray(message.thoughts) ? message.thoughts : [];
  if (thoughts.some((thought) => thought.text === text)) {
    return;
  }

  message.thoughts = [
    ...thoughts.map((thought) => (thought.status === "running" ? { ...thought, status: "done" } : thought)),
    { text, status: "running" }
  ].slice(-12);
  renderCodeDiscussion();
}

function finalThoughts(thoughts, discussion) {
  const liveThoughts = (Array.isArray(thoughts) ? thoughts : [])
    .filter((thought) => thought?.text && thought.text !== "正在思考")
    .map((thought) => ({ ...thought, status: "done" }));
  const workLogThoughts = Array.isArray(discussion.workLog)
    ? discussion.workLog
        .map((item) => normalizeWorkLog(item))
        .filter(Boolean)
        .map((text) => ({ text, status: "done" }))
    : [];
  const finalText =
    discussion.status === "needs_input"
      ? "需要你补充确认信息"
      : discussion.status === "no_change"
        ? "判断当前不需要源码改动"
        : "已整理出可生成 Patch 的方案";
  const doneThoughts = dedupeThoughts([...liveThoughts, ...workLogThoughts]);

  if (!doneThoughts.some((thought) => thought.text === finalText)) {
    doneThoughts.push({ text: finalText, status: discussion.status === "needs_input" ? "running" : "done" });
  }

  return doneThoughts.slice(-12);
}

function dedupeThoughts(thoughts) {
  const seen = new Set();
  const result = [];
  for (const thought of thoughts) {
    if (!thought?.text || seen.has(thought.text)) {
      continue;
    }
    seen.add(thought.text);
    result.push(thought);
  }
  return result;
}

function normalizeThought(message) {
  const text = String(message).trim();
  if (!text) {
    return "";
  }

  if (isUnsafeThoughtText(text)) {
    return "";
  }

  if (text.includes("读取 Screeps 房间快照")) {
    return "读取当前 Screeps 快照";
  }
  if (text.startsWith("读取到")) {
    return text.replace(/。$/, "");
  }
  if (text.includes("交给 Codex 进行计划讨论")) {
    return "交给 Codex 进入计划讨论";
  }
  if (text.startsWith("Codex 已开始处理")) {
    return "开始处理这轮对话";
  }
  if (text.includes("正在确认工作目录")) {
    return "正在确认工作目录";
  }
  if (text.includes("正在查看项目文件")) {
    return "正在查看项目文件";
  }
  if (text.includes("正在搜索相关源码")) {
    return "正在搜索相关源码";
  }
  if (text.includes("正在读取相关源码")) {
    return "正在读取相关源码";
  }
  if (text.includes("正在查看相关上下文")) {
    return "正在查看相关上下文";
  }
  if (text.includes("正在检查工作区改动")) {
    return "正在检查工作区改动";
  }
  if (text.includes("正在检查 Patch")) {
    return "正在检查 Patch";
  }
  if (text.includes("正在运行验证")) {
    return "正在运行验证";
  }
  if (text.includes("正在整理修改方案")) {
    return "正在整理修改方案";
  }
  if (text.includes("正在生成结构化结果")) {
    return "正在整理结构化结果";
  }
  if (text.includes("仍在等待 Codex 返回")) {
    return "正在等待 Codex 返回结果";
  }
  if (text.includes("Codex 已返回结果")) {
    return "Codex 已返回方案，正在解析";
  }
  if (text.includes("结构化结果已通过")) {
    return "方案结构已校验通过";
  }
  if (text.includes("Codex 给出讨论方案")) {
    return "Codex 已整理出讨论结果";
  }
  if (text.includes("讨论方案已生成")) {
    return "讨论方案已生成";
  }

  if (text.startsWith("Codex：")) {
    return compactThought(text);
  }
  if (text.startsWith("正在执行：") || text.startsWith("已完成：") || text.startsWith("执行失败：")) {
    return compactThought(text);
  }

  return "";
}

function normalizeWorkLog(message) {
  const text = String(message).trim();
  if (!text || isUnsafeThoughtText(text) || !isLikelyWorkLog(text)) {
    return "";
  }
  return workActionLabel(text) || "";
}

function workActionLabel(text) {
  if (/subagent|委派/i.test(text)) {
    return "";
  }
  if (/快照|snapshot|房间状态/i.test(text)) {
    return "检查当前 Screeps 快照";
  }
  if (/scheduler|调度|孵化|spawn/i.test(text)) {
    return "查看调度相关源码";
  }
  if (/roles|角色|harvester|hauler|builder|upgrader/i.test(text)) {
    return "查看角色行为源码";
  }
  if (/搜索|查找|rg|grep|相关源码/i.test(text)) {
    return "搜索相关源码";
  }
  if (/验证|typecheck|build|测试/i.test(text)) {
    return "运行验证检查";
  }
  if (/brief|方案|推荐|整理|生成/i.test(text)) {
    return "整理修改方案";
  }
  if (/patch|diff|补丁/i.test(text)) {
    return "检查 Patch 范围";
  }
  if (/确认|判断|识别|需要补充|目标/i.test(text)) {
    return "整理用户输入";
  }
  return compactThought(text.replace(/。$/, ""));
}

function isUnsafeThoughtText(text) {
  const lower = text.toLowerCase();
  return (
    text.startsWith("{") ||
    text.startsWith("[") ||
    text.includes('"content"') ||
    text.includes('"sourceContext"') ||
    text.includes("Task input JSON") ||
    text.includes("Task instructions") ||
    lower.includes("model:") ||
    text.includes("使用模型") ||
    text.includes("推理强度") ||
    text.includes("运行沙箱") ||
    text.includes("provider") ||
    text.includes("运行目录已创建") ||
    /\bimport\s+/.test(text) ||
    /\bexport\s+/.test(text)
  );
}

function isLikelyWorkLog(text) {
  return (
    text.length <= 240 &&
    !/[{}\[\]]/.test(text) &&
    !text.includes(";") &&
    !text.includes("=>") &&
    !text.includes("```")
  );
}

function compactThought(text) {
  const cleaned = text.replace(/\s+/g, " ").replace(/。$/, "").trim();
  return cleaned.length > 180 ? `${cleaned.slice(0, 180)} ...` : cleaned;
}

function renderCodePlanSummary(plan) {
  if (!plan || typeof plan !== "object") {
    clearCodePlanSummary("Patch 计划为空。");
    return;
  }

  els.codePlanSummary.className = "patch-summary";
  els.codePlanSummary.replaceChildren();

  const files = Array.isArray(plan.files) ? plan.files : [];
  const title = div("patch-summary-title");
  const heading = document.createElement("h3");
  heading.textContent = plan.title || "Patch 计划";
  const chips = div("patch-chip-row");
  chips.append(
    chip(`风险：${riskLabel(plan.risk)}`, plan.risk),
    chip(plan.deploySafe ? "可部署" : "仅验证", plan.deploySafe ? "safe" : "blocked"),
    chip(`${files.length} 个文件`)
  );
  title.append(heading, chips);

  const summary = document.createElement("p");
  summary.className = "patch-summary-text";
  summary.textContent = plan.summary || "模型没有提供摘要。";

  els.codePlanSummary.append(title, summary);

  els.codePlanSummary.append(summarySection("影响文件", fileSummaryItems(files)));

  if (Array.isArray(plan.rationale) && plan.rationale.length > 0) {
    els.codePlanSummary.append(summarySection("改动原因", plan.rationale));
  }

  if (Array.isArray(plan.verification) && plan.verification.length > 0) {
    els.codePlanSummary.append(summarySection("验证命令", plan.verification));
  }
}

function summarySection(title, items) {
  const section = div("patch-summary-section");
  const label = div("patch-summary-section-title");
  label.textContent = title;
  const list = document.createElement("ul");
  list.className = "patch-summary-list";

  for (const item of items.length ? items : ["无"]) {
    const li = document.createElement("li");
    li.textContent = item;
    list.append(li);
  }

  section.append(label, list);
  return section;
}

function fileSummaryItems(files) {
  if (!files.length) {
    return ["无源码改动。"];
  }

  return files.map((file) => {
    const stats = diffStats(file.patch || "");
    const location = diffLocation(file.patch || "");
    const suffix = location ? `，位置：${location}` : "";
    return `${file.path || "未知文件"}（+${stats.added}/-${stats.removed}${suffix}）`;
  });
}

function diffStats(patch) {
  let added = 0;
  let removed = 0;

  for (const line of String(patch).split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) {
      continue;
    }
    if (line.startsWith("+")) {
      added += 1;
    } else if (line.startsWith("-")) {
      removed += 1;
    }
  }

  return { added, removed };
}

function diffLocation(patch) {
  for (const line of String(patch).split(/\r?\n/)) {
    const match = line.match(/^@@.*@@\s*(.+)$/);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return "";
}

function chip(text, className = "") {
  const element = span(`patch-chip ${className}`.trim(), text);
  return element;
}

function formatDiscussionMessage(discussion) {
  const lines = [discussion.reply || "已给出讨论方案。"];

  if (discussion.recommendedChange) {
    lines.push("", `建议方向：${discussion.recommendedChange}`);
  }

  if (Array.isArray(discussion.questions) && discussion.questions.length > 0) {
    lines.push("", "需要确认：", ...discussion.questions.map((question) => `- ${question}`));
  }

  if (discussion.implementationBrief) {
    lines.push("", `生成 Patch brief：${discussion.implementationBrief}`);
  }

  return lines.join("\n");
}

function optionSummary(option) {
  const risk = riskLabel(option.risk);
  return `${option.title}：${option.summary} 取舍：${option.tradeoff} 风险：${risk}`;
}

function discussionStateLabel(status) {
  if (status === "ready") {
    return "方案待确认";
  }
  if (status === "needs_input") {
    return "等待补充";
  }
  if (status === "no_change") {
    return "建议不改";
  }
  return "方案已更新";
}

function statusLabel(status) {
  if (status === "ready") {
    return "可生成 Patch";
  }
  if (status === "needs_input") {
    return "需补充";
  }
  if (status === "no_change") {
    return "不建议改";
  }
  return status ?? "-";
}

function riskLabel(value) {
  if (value === "low") {
    return "低";
  }
  if (value === "medium") {
    return "中";
  }
  if (value === "high") {
    return "高";
  }
  return value ?? "-";
}

function log(message) {
  const item = document.createElement("li");
  item.textContent = `${new Date().toLocaleTimeString()}  ${compactMessage(message)}`;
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

  updateOverviewRefreshState(target === "overview" ? "自动刷新中，每 5 秒更新一次" : "切到总览后继续自动刷新");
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

  if (text.startsWith("Codex")) {
    return text;
  }

  return text;
}

function compactMessage(message) {
  const text = String(message);
  const htmlStart = text.search(/<!doctype html|<html[\s>]/i);
  const withoutHtml =
    htmlStart >= 0 ? `${text.slice(0, htmlStart).trim()}\n[HTML response omitted]` : text;
  return withoutHtml.length > 1600 ? `${withoutHtml.slice(0, 1600)}\n...[truncated]` : withoutHtml;
}
