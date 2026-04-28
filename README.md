# screepD

Screeps: World 的 TypeScript bot 骨架。核心思路是把 Codex 接成外部“战略调度器”，游戏内代码只执行稳定、可回退的确定性逻辑。

## 架构

- `src/main.ts`：上传到 Screeps 的入口。
- `src/scheduler.ts`：游戏内调度器，负责 spawn、tower、role 执行。
- `src/roles.ts`：基础 creep 行为。
- `src/intel.ts`：每 25 tick 把房间摘要写入 `Memory.ai.snapshot`。
- `tools/strategy-engine.ts`：可复用的策略生成模块。
- `tools/strategist.ts`：命令行策略进程，读取局势、调用 Codex、写回 `Memory.ai.directive`。
- `tools/bootstrap.ts`：token-only 前置初始化入口，自动选择 shard、放置初始 spawn、部署并等待 snapshot。
- `tools/dashboard/server.ts`：本地 Web 控制台。
- `tools/upload.ts`：把 `dist/main.js` 上传到 Screeps branch。

Codex 只负责短期高层策略，例如每个房间的 `roleTargets`、`spawnOrder`、威胁等级、建设重点。即使 Codex 失败、超时或输出不合理，游戏内调度器也会回退到基础生存策略。

## 配置

```powershell
npm install
Copy-Item .env.example .env
```

编辑 `.env`：

```ini
CODEX_API_KEY=你的 Codex API key
CODEX_BASE_URL=https://api.openai.com/v1
CODEX_MODEL=gpt-5.5
CODEX_REASONING_EFFORT=low
CODE_AGENT_REASONING_EFFORT=medium
CODEX_EXEC_TIMEOUT_MS=900000

SCREEPS_TOKEN=你的 Screeps auth token
SCREEPS_SHARD=shard3
SCREEPS_BRANCH=default

DASHBOARD_HOST=127.0.0.1
DASHBOARD_PORT=8787
```

本项目的模型调用统一通过项目依赖里的 `@openai/codex` 执行，内部使用 `codex exec --output-schema` 生成结构化结果；不再维护 Chat Completions/Responses 双接口分支。

## 运行

如果你只想进入 Screeps 生成一次 token，之后让本程序完成 shard/出生点/spawn 前置工作，先填好 `.env` 里的 `SCREEPS_TOKEN`，然后运行：

```powershell
npm run bootstrap -- --shard auto
```

这会：

- 用 token 读取 Screeps 世界状态和 shard 列表
- 账号还没有出生时，自动找一个可用房间和 spawn 坐标
- 放置初始 spawn
- 构建并上传 `dist/main.js`
- 等待 `Memory.ai.snapshot` 出现

先看它会选哪里、不写入也不部署：

```powershell
npm run bootstrap -- --shard auto --dry-run
```

如果 Screeps 返回当前世界是 `lost`，bootstrap 默认不会重生。确认要清掉 lost 状态并重新出生时再加：

```powershell
npm run bootstrap -- --shard auto --allow-respawn
```

这个 bootstrap 依赖 Screeps 网页客户端背后的未文档化 HTTP endpoints。[官方 Auth Tokens 文档](https://docs.screeps.com/auth-tokens.html)说明 token 可用于这类外部工具访问，但路径、参数和返回值没有公开稳定合约；如果 Screeps 改动这些接口，bootstrap 会失败并提示你手动完成前置出生。

构建游戏内代码：

```powershell
npm run build
```

上传到 Screeps：

```powershell
npm run deploy
```

部署后等 `Memory.ai.snapshot` 出现，再运行一次 Codex 策略生成：

```powershell
npm run strategy:once
```

长期运行外部策略进程：

```powershell
npm run strategy:watch
```

打开本地 Web 控制台：

```powershell
npm run dashboard
```

默认地址：

```text
http://127.0.0.1:8787
```

生成一次代码修改计划，不改文件：

```powershell
npm run code-agent:plan -- --goal "根据当前局势优化 spawn 调度"
```

用样例 snapshot 验证 code-agent 管线：

```powershell
npm run code-agent:sample
```

显式应用 patch 并运行验证：

```powershell
npm run code-agent:plan -- --goal "减少 builder 空转" --apply
```

验证通过后自动部署需要额外加 `--deploy`。只有当 patch plan 标记为 `deploySafe` 且风险不是 `high` 时才会执行部署。

## Web 控制台

Dashboard 当前支持：

- 在页面里配置 Codex `baseURL`、API key、模型和推理强度
- 查看 `Memory.ai.snapshot`
- 查看和编辑 `Memory.ai.directive`
- 触发一次 Codex 分析并写回 Screeps Memory
- 使用本地启发式策略写回 Memory
- 显示房间 RCL、能量、controller 进度、hostiles、role 数量和目标数量
- 生成 code-agent patch plan
- 手动应用 patch 并运行 `typecheck/build`

这个服务只跑在本机。API key 和 Screeps token 保留在 Node 进程的 `.env` 中，不会发送给浏览器。
Codex API key 保存后会写入 `.env`，页面只显示是否已配置和一个脱敏预览；输入框留空会保留现有 key。
推理强度用于控制模型思考深度：`minimal < low < medium < high < xhigh`。`xhigh` 是否可用取决于模型和兼容服务，不支持时接口会报错，改回 `high` 或 `medium` 即可。

## Code Agent 闭环

`code-agent` 是受控的反馈调节入口：

```text
读取 Memory.ai.snapshot
读取 src/ 下当前游戏内 bot 源码
调用 Codex 生成 JSON patch plan
检查 unified diff 是否只修改 src/*.ts
git apply --check
显式确认后 git apply
npm run typecheck
npm run build
可选 npm run deploy
```

默认只生成计划，不会改文件。当前允许修改范围限制为 `src/**/*.ts`，也就是 Screeps 游戏内 bot 代码；不会让模型改 `.env`、dashboard、依赖配置或上传产物。

## 调度器边界

游戏内调度器负责执行：

- 保底至少 1 个 harvester
- spawn 数量上限钳制
- directive 过期后自动回退
- tower 自动攻击敌人
- creep 基础采集、运输、建造、升级

下一步可以继续扩展房间经济、远程采矿、建筑规划、市场和战争模块。
