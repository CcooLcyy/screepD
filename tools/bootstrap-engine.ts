import { spawn } from "node:child_process";
import { config } from "dotenv";
import { AiSnapshot } from "../src/domain/strategy";
import { updateScreepsConfig } from "./env-config";
import {
  createScreepsClient,
  ScreepsClient,
  ScreepsMapStats,
  ScreepsTerrain,
  screepsSettings
} from "./screeps-client";
import { deployRuntime } from "./upload";

config({ quiet: true });

const DEFAULT_SHARD_ORDER = ["shard3", "shard2", "shard1", "shard0", "shardX"] as const;
const DEFAULT_MAX_ROOM_CANDIDATES = 1200;
const DEFAULT_TIMEOUT_MS = 180000;
const DEFAULT_POLL_MS = 10000;
const MAP_STATS_BATCH_SIZE = 50;
const TERRAIN_MASK_WALL = 1;

export interface BootstrapOptions {
  shard?: string;
  branch?: string;
  room?: string;
  x?: number;
  y?: number;
  spawnName?: string;
  allowRespawn?: boolean;
  dryRun?: boolean;
  deploy?: boolean;
  waitForSnapshot?: boolean;
  maxRooms?: number;
  timeoutMs?: number;
  pollMs?: number;
  logger?: (message: string) => void;
}

export interface BootstrapResult {
  shard: string;
  branch: string;
  statusBefore: string;
  reusedExistingWorld: boolean;
  respawned: boolean;
  placedSpawn: boolean;
  built: boolean;
  deployed: boolean;
  dryRun: boolean;
  room?: string;
  x?: number;
  y?: number;
  spawnName?: string;
  snapshot?: AiSnapshot;
  notes: string[];
}

interface Placement {
  room: string;
  x: number;
  y: number;
  spawnName: string;
}

interface RoomCandidate {
  room: string;
  score: number;
}

interface CommandResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function bootstrapScreeps(options: BootstrapOptions = {}): Promise<BootstrapResult> {
  const client = createScreepsClient();
  const log = options.logger ?? (() => undefined);
  const branch = options.branch ?? screepsSettings().branch;
  const notes: string[] = [
    "Bootstrap uses Screeps undocumented web endpoints authenticated by SCREEPS_TOKEN."
  ];

  validateCoordinateOptions(options);

  const shard = await selectShard(client, options, log);
  log(`Selected shard ${shard}.`);

  if (!options.dryRun) {
    await updateScreepsConfig({ shard, branch });
  }

  let statusBefore = (await client.getWorldStatus(shard)).status;
  log(`World status on ${shard}: ${statusBefore}.`);

  let respawned = false;
  let reusedExistingWorld = statusBefore === "normal";
  let placement: Placement | undefined;

  if (statusBefore === "lost") {
    if (!options.allowRespawn) {
      throw new Error(
        "Screeps reports this world as lost. Re-run with --allow-respawn if you want bootstrap to perform a respawn."
      );
    }

    if (options.dryRun) {
      log("[dry-run] Would call /api/user/respawn before choosing a new room.");
    } else {
      await client.respawn(shard);
      log("Respawned the lost world.");
    }

    respawned = true;
    statusBefore = "lost";
    reusedExistingWorld = false;
  }

  if (!reusedExistingWorld && statusBefore !== "empty" && !respawned) {
    throw new Error(`Screeps world status "${statusBefore}" is not supported by automatic bootstrap.`);
  }

  if (!reusedExistingWorld) {
    placement = await createInitialSpawn(client, shard, options, log);
    log(`Initial spawn ${placement.spawnName} selected at ${placement.room} ${placement.x},${placement.y}.`);
  } else {
    notes.push("Existing Screeps world detected; bootstrap will not respawn or place another spawn.");
    log("Existing world detected; skipping initial spawn placement.");
  }

  let built = false;
  let deployed = false;
  let minSnapshotTick: number | undefined;

  if (options.deploy !== false && !options.dryRun) {
    minSnapshotTick = (await client.getGameTime(shard)).time;
    await runNpmScript("build", log);
    built = true;
    await deployRuntime(branch);
    deployed = true;
    log(`Uploaded runtime to branch "${branch}".`);
  } else if (options.dryRun) {
    log("[dry-run] Skipping build and deploy.");
  }

  const shouldWait = options.waitForSnapshot !== false && deployed;
  const snapshot = shouldWait
    ? await waitForSnapshot(client, shard, {
        minTick: minSnapshotTick,
        room: placement?.room,
        timeoutMs: options.timeoutMs,
        pollMs: options.pollMs,
        logger: log
      })
    : undefined;

  return {
    shard,
    branch,
    statusBefore,
    reusedExistingWorld,
    respawned,
    placedSpawn: Boolean(placement && !options.dryRun),
    built,
    deployed,
    dryRun: Boolean(options.dryRun),
    room: placement?.room,
    x: placement?.x,
    y: placement?.y,
    spawnName: placement?.spawnName,
    snapshot,
    notes
  };
}

async function selectShard(client: ScreepsClient, options: BootstrapOptions, log: (message: string) => void): Promise<string> {
  const version = await client.getVersion();
  const shards = version.serverData?.shards?.filter((value) => value.length > 0) ?? [screepsSettings().shard];
  const explicitShard = options.shard?.trim();

  if (explicitShard && explicitShard !== "auto") {
    if (!shards.includes(explicitShard)) {
      throw new Error(`Requested shard ${explicitShard} is not listed by the Screeps server: ${shards.join(", ")}.`);
    }
    return explicitShard;
  }

  const envShard = process.env.SCREEPS_SHARD?.trim();
  const ordered = unique([
    ...(envShard ? [envShard] : []),
    ...DEFAULT_SHARD_ORDER,
    ...shards
  ]).filter((value) => shards.includes(value));

  const statuses: Array<{ shard: string; status: string }> = [];
  for (const shard of ordered) {
    try {
      const status = (await client.getWorldStatus(shard)).status;
      statuses.push({ shard, status });
      log(`Shard ${shard} status: ${status}.`);
    } catch (error) {
      log(`Skipping shard ${shard}: ${errorMessage(error)}`);
    }
  }

  const normal = statuses.find((item) => item.status === "normal");
  if (normal) {
    return normal.shard;
  }

  const empty = statuses.find((item) => item.status === "empty");
  if (empty) {
    return empty.shard;
  }

  const lost = statuses.find((item) => item.status === "lost");
  if (lost && options.allowRespawn) {
    return lost.shard;
  }

  throw new Error(
    `No bootstrap-ready shard found. Statuses: ${statuses.map((item) => `${item.shard}=${item.status}`).join(", ")}`
  );
}

async function createInitialSpawn(
  client: ScreepsClient,
  shard: string,
  options: BootstrapOptions,
  log: (message: string) => void
): Promise<Placement> {
  const spawnName = options.spawnName ?? (options.dryRun ? "Spawn1" : await client.generateUniqueObjectName("spawn", shard));

  if (options.room) {
    const position = await choosePositionInRoom(client, shard, options.room, options);
    const placement = { room: options.room, x: position.x, y: position.y, spawnName };
    if (!options.dryRun) {
      await client.placeSpawn(placement.room, placement.x, placement.y, placement.spawnName, shard);
    }
    return placement;
  }

  const candidates = await findAvailableRoomCandidates(client, shard, options, log);
  if (candidates.length === 0) {
    throw new Error("Could not find an available room candidate for initial spawn placement.");
  }

  for (const candidate of candidates) {
    let positions: Array<{ x: number; y: number }>;
    try {
      positions = await spawnPositionsForRoom(client, shard, candidate.room);
    } catch (error) {
      log(`Skipping ${candidate.room}: ${errorMessage(error)}`);
      continue;
    }

    for (const position of positions) {
      const placement = { room: candidate.room, x: position.x, y: position.y, spawnName };
      if (options.dryRun) {
        return placement;
      }

      try {
        await client.placeSpawn(placement.room, placement.x, placement.y, placement.spawnName, shard);
        return placement;
      } catch (error) {
        if (!isRetryablePlacementError(error)) {
          throw error;
        }
      }
    }

    log(`No valid spawn tile found in ${candidate.room}; trying next room.`);
  }

  throw new Error(`Tried ${candidates.length} room candidate(s), but Screeps rejected every spawn placement.`);
}

async function findAvailableRoomCandidates(
  client: ScreepsClient,
  shard: string,
  options: BootstrapOptions,
  log: (message: string) => void
): Promise<RoomCandidate[]> {
  const maxRooms = options.maxRooms ?? Number(process.env.BOOTSTRAP_MAX_ROOMS ?? DEFAULT_MAX_ROOM_CANDIDATES);
  const size = await client.getWorldSize(shard);
  const startRooms = await safeWorldStartRooms(client, shard);
  const generatedRooms = generateRoomNames(size.width, size.height)
    .filter((room) => isLikelyControllerRoom(room))
    .sort((a, b) => roomDiscoveryScore(a) - roomDiscoveryScore(b))
    .slice(0, maxRooms);
  const roomNames = unique([...startRooms, ...generatedRooms]);
  const candidates: RoomCandidate[] = [];

  for (const batch of chunks(roomNames, MAP_STATS_BATCH_SIZE)) {
    let stats: ScreepsMapStats;
    try {
      stats = await client.getMapStats(batch, shard);
    } catch (error) {
      log(`Map stats batch failed: ${errorMessage(error)}`);
      continue;
    }

    for (const room of batch) {
      const stat = stats.stats[room];
      if (!stat || !isOpenRoom(stat) || stat.own) {
        continue;
      }

      candidates.push({
        room,
        score: roomBaseScore(room) + statusScore(stat)
      });
    }
  }

  return candidates.sort((a, b) => a.score - b.score).slice(0, maxRooms);
}

async function safeWorldStartRooms(client: ScreepsClient, shard: string): Promise<string[]> {
  try {
    const response = await client.getWorldStartRoom(shard);
    return response.room.filter((room) => roomPattern().test(room));
  } catch {
    return [];
  }
}

async function choosePositionInRoom(
  client: ScreepsClient,
  shard: string,
  room: string,
  options: BootstrapOptions
): Promise<{ x: number; y: number }> {
  if (options.x !== undefined && options.y !== undefined) {
    const terrain = await client.getRoomTerrain(room, shard);
    assertPassableSpawnTile(terrain, options.x, options.y);
    return { x: options.x, y: options.y };
  }

  const positions = await spawnPositionsForRoom(client, shard, room);
  const position = positions[0];
  if (!position) {
    throw new Error(`No passable spawn position found in ${room}.`);
  }
  return position;
}

async function spawnPositionsForRoom(client: ScreepsClient, shard: string, room: string): Promise<Array<{ x: number; y: number }>> {
  const terrain = await client.getRoomTerrain(room, shard);
  const positions: Array<{ x: number; y: number }> = [];

  for (let radius = 0; radius <= 20; radius++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) {
          continue;
        }

        const x = 25 + dx;
        const y = 25 + dy;
        if (isPassableSpawnTile(terrain, x, y)) {
          positions.push({ x, y });
        }
      }
    }

    if (positions.length >= 30) {
      return positions;
    }
  }

  return positions;
}

async function waitForSnapshot(
  client: ScreepsClient,
  shard: string,
  options: {
    minTick?: number;
    room?: string;
    timeoutMs?: number;
    pollMs?: number;
    logger?: (message: string) => void;
  }
): Promise<AiSnapshot> {
  const timeoutMs = options.timeoutMs ?? Number(process.env.BOOTSTRAP_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const pollMs = options.pollMs ?? Number(process.env.BOOTSTRAP_POLL_MS ?? DEFAULT_POLL_MS);
  const deadline = Date.now() + timeoutMs;
  let lastError = "no snapshot read yet";

  while (Date.now() < deadline) {
    try {
      const snapshot = await client.getMemoryPath<AiSnapshot | undefined>("ai.snapshot", shard);
      if (snapshot && isUsableSnapshot(snapshot, options.minTick, options.room)) {
        options.logger?.(`Snapshot ready at tick ${snapshot.tick}.`);
        return snapshot;
      }
      lastError = snapshot ? `snapshot tick ${snapshot.tick} is not ready yet` : "Memory.ai.snapshot is empty";
    } catch (error) {
      lastError = errorMessage(error);
    }

    options.logger?.(`Waiting for Memory.ai.snapshot (${lastError}).`);
    await sleep(pollMs);
  }

  throw new Error(`Timed out waiting for Memory.ai.snapshot on ${shard}: ${lastError}`);
}

function isUsableSnapshot(snapshot: AiSnapshot, minTick?: number, room?: string): boolean {
  if (typeof snapshot.tick !== "number" || !snapshot.rooms || Object.keys(snapshot.rooms).length === 0) {
    return false;
  }

  if (minTick !== undefined && snapshot.tick < minTick) {
    return false;
  }

  return room ? Boolean(snapshot.rooms[room]) : true;
}

function validateCoordinateOptions(options: BootstrapOptions): void {
  if ((options.x === undefined) !== (options.y === undefined)) {
    throw new Error("--x and --y must be provided together.");
  }

  if ((options.x !== undefined || options.y !== undefined) && !options.room) {
    throw new Error("--x and --y require --room.");
  }

  if (options.x !== undefined && !isSpawnCoordinate(options.x)) {
    throw new Error("--x must be an integer between 1 and 48.");
  }

  if (options.y !== undefined && !isSpawnCoordinate(options.y)) {
    throw new Error("--y must be an integer between 1 and 48.");
  }

  if (options.room && !roomPattern().test(options.room)) {
    throw new Error(`Invalid room name: ${options.room}`);
  }
}

function assertPassableSpawnTile(terrain: ScreepsTerrain, x: number, y: number): void {
  if (!isPassableSpawnTile(terrain, x, y)) {
    throw new Error(`Requested spawn coordinate ${terrain.room} ${x},${y} is not passable.`);
  }
}

function isPassableSpawnTile(terrain: ScreepsTerrain, x: number, y: number): boolean {
  if (!isSpawnCoordinate(x) || !isSpawnCoordinate(y)) {
    return false;
  }

  const code = Number(terrain.terrain.charAt(y * 50 + x));
  if ((code & TERRAIN_MASK_WALL) !== 0) {
    return false;
  }

  return hasPassableNeighborhood(terrain, x, y);
}

function hasPassableNeighborhood(terrain: ScreepsTerrain, x: number, y: number): boolean {
  let passable = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const code = Number(terrain.terrain.charAt((y + dy) * 50 + x + dx));
      if ((code & TERRAIN_MASK_WALL) === 0) {
        passable++;
      }
    }
  }
  return passable >= 5;
}

function isSpawnCoordinate(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 48;
}

function generateRoomNames(width: number, height: number): string[] {
  const minX = -Math.floor(width / 2);
  const maxX = minX + width - 1;
  const minY = -Math.floor(height / 2);
  const maxY = minY + height - 1;
  const rooms: string[] = [];

  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      rooms.push(roomNameFromXY(x, y));
    }
  }

  return rooms;
}

function roomNameFromXY(x: number, y: number): string {
  const horizontal = x < 0 ? `W${-x - 1}` : `E${x}`;
  const vertical = y < 0 ? `N${-y - 1}` : `S${y}`;
  return `${horizontal}${vertical}`;
}

function roomNameToVisibleCoordinates(room: string): { x: number; y: number } {
  const match = room.match(/^([WE])(\d+)([NS])(\d+)$/);
  if (!match) {
    throw new Error(`Invalid room name: ${room}`);
  }

  return {
    x: Number(match[2]),
    y: Number(match[4])
  };
}

function isLikelyControllerRoom(room: string): boolean {
  const { x, y } = roomNameToVisibleCoordinates(room);
  const modX = x % 10;
  const modY = y % 10;

  if (modX === 0 || modY === 0) {
    return false;
  }

  return !(modX >= 4 && modX <= 6 && modY >= 4 && modY <= 6);
}

function roomBaseScore(room: string): number {
  const { x, y } = roomNameToVisibleCoordinates(room);
  const modX = x % 10;
  const modY = y % 10;
  const centerBias = Math.abs(modX - 3) + Math.abs(modY - 3);
  return x + y + centerBias * 20;
}

function roomDiscoveryScore(room: string): number {
  return stableHash(room) % 100000;
}

function statusScore(stat: ScreepsMapStats["stats"][string]): number {
  const now = Date.now();
  if ((stat.novice && stat.novice > now) || (stat.respawnArea && stat.respawnArea > now)) {
    return -100000;
  }
  return 0;
}

function isOpenRoom(stat: ScreepsMapStats["stats"][string]): boolean {
  if (stat.status && stat.status !== "normal") {
    return false;
  }

  return !(stat.openTime && stat.openTime > Date.now());
}

function isRetryablePlacementError(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return (
    message.includes("invalid room") ||
    message.includes("out of borders") ||
    message.includes("room busy") ||
    message.includes("invalid location")
  );
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function runNpmScript(script: string, log: (message: string) => void): Promise<CommandResult> {
  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  log(`Running npm run ${script}.`);
  const result = await runCommand(command, ["run", script]);

  if (result.exitCode !== 0) {
    throw new Error(`${result.command} failed with exit code ${result.exitCode}\n${result.stdout}\n${result.stderr}`);
  }

  return result;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      shell: process.platform === "win32"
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
        stderr: Buffer.concat(stderr).toString("utf8")
      });
    });
  });
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.length > 0)));
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function roomPattern(): RegExp {
  return /^[WE]\d+[NS]\d+$/;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
