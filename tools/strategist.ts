import fs from "node:fs/promises";
import { config } from "dotenv";
import { AiSnapshot } from "../src/domain/strategy";
import { createDirectiveFromSnapshot, loadLiveSnapshot, writeLiveDirective } from "./strategy-engine";

config({ quiet: true });

const args = process.argv.slice(2);
const shouldWatch = hasFlag("watch");
const offline = hasFlag("offline");
const snapshotPath = getArg("--snapshot") ?? positionalSnapshotPath();

void main();

async function main(): Promise<void> {
  do {
    try {
      await runOnce();
    } catch (error) {
      if (!shouldWatch) {
        throw error;
      }
      console.error(`Strategy loop failed: ${errorMessage(error)}`);
    }

    if (shouldWatch) {
      const interval = Number(process.env.STRATEGIST_INTERVAL_MS ?? 300000);
      await sleep(interval);
    }
  } while (shouldWatch);
}

async function runOnce(): Promise<void> {
  const snapshot = await loadSnapshot();
  const directive = await createDirectiveFromSnapshot(snapshot, { offline });

  if (snapshotPath || offline) {
    console.log(JSON.stringify(directive, null, 2));
    return;
  }

  await writeLiveDirective(directive);
  console.log(`Wrote AI directive for ${Object.keys(snapshot.rooms).length} room(s) at tick ${snapshot.tick}.`);
}

async function loadSnapshot(): Promise<AiSnapshot> {
  if (snapshotPath) {
    return JSON.parse(await fs.readFile(snapshotPath, "utf8")) as AiSnapshot;
  }

  return loadLiveSnapshot();
}

function getArg(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index !== -1) {
    return args[index + 1];
  }

  return npmConfigValue(name);
}

function positionalSnapshotPath(): string | undefined {
  return args.find((arg) => !arg.startsWith("--") && arg.endsWith(".json"));
}

function hasFlag(name: string): boolean {
  return args.includes(`--${name}`) || args.includes(name) || truthyEnv(process.env[`npm_config_${name}`]);
}

function npmConfigName(name: string): string {
  return `npm_config_${name.replace(/^--/, "").replace(/-/g, "_")}`;
}

function npmConfigValue(name: string): string | undefined {
  const value = process.env[npmConfigName(name)];
  return value && value !== "true" && value !== "1" ? value : undefined;
}

function truthyEnv(value: string | undefined): boolean {
  return value === "true" || value === "1" || value === "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
