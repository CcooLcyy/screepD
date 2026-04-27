import { config } from "dotenv";
import { bootstrapScreeps, BootstrapOptions } from "./bootstrap-engine";

config({ quiet: true });

const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  printHelp();
  process.exit(0);
}

void main();

async function main(): Promise<void> {
  const options = parseArgs(args);
  const result = await bootstrapScreeps({
    ...options,
    logger: (message) => console.log(message)
  });

  console.log(JSON.stringify(result, null, 2));
}

function parseArgs(values: string[]): BootstrapOptions {
  const options: BootstrapOptions = npmConfigOptions();
  const positional: string[] = [];

  for (let index = 0; index < values.length; index++) {
    const arg = values[index];

    switch (arg) {
      case "--shard":
        options.shard = requireValue(values, ++index, arg);
        break;
      case "--branch":
        options.branch = requireValue(values, ++index, arg);
        break;
      case "--room":
        options.room = requireValue(values, ++index, arg);
        break;
      case "--x":
        options.x = parseInteger(requireValue(values, ++index, arg), arg);
        break;
      case "--y":
        options.y = parseInteger(requireValue(values, ++index, arg), arg);
        break;
      case "--name":
        options.spawnName = requireValue(values, ++index, arg);
        break;
      case "--max-rooms":
        options.maxRooms = parseInteger(requireValue(values, ++index, arg), arg);
        break;
      case "--timeout-ms":
        options.timeoutMs = parseInteger(requireValue(values, ++index, arg), arg);
        break;
      case "--poll-ms":
        options.pollMs = parseInteger(requireValue(values, ++index, arg), arg);
        break;
      case "--allow-respawn":
        options.allowRespawn = true;
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--no-deploy":
        options.deploy = false;
        break;
      case "--no-wait":
        options.waitForSnapshot = false;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        positional.push(arg);
    }
  }

  consumeNpmStrippedValues(options, positional);

  if (positional.length > 0) {
    throw new Error(`Unknown positional argument(s): ${positional.join(", ")}`);
  }

  return options;
}

function npmConfigOptions(): BootstrapOptions {
  const options: BootstrapOptions = {};

  setStringOption(options, "shard", process.env.npm_config_shard);
  setStringOption(options, "branch", process.env.npm_config_branch);
  setStringOption(options, "room", process.env.npm_config_room);
  setStringOption(options, "spawnName", process.env.npm_config_name);
  setIntegerOption(options, "x", process.env.npm_config_x);
  setIntegerOption(options, "y", process.env.npm_config_y);
  setIntegerOption(options, "maxRooms", process.env.npm_config_max_rooms);
  setIntegerOption(options, "timeoutMs", process.env.npm_config_timeout_ms);
  setIntegerOption(options, "pollMs", process.env.npm_config_poll_ms);

  if (isTrue(process.env.npm_config_allow_respawn)) {
    options.allowRespawn = true;
  }
  if (isTrue(process.env.npm_config_dry_run)) {
    options.dryRun = true;
  }
  if (process.env.npm_config_deploy === "false") {
    options.deploy = false;
  }
  if (process.env.npm_config_wait === "false") {
    options.waitForSnapshot = false;
  }

  return options;
}

function setStringOption<K extends "shard" | "branch" | "room" | "spawnName">(
  options: BootstrapOptions,
  key: K,
  value: string | undefined
): void {
  if (value && value !== "true") {
    options[key] = value;
  }
}

function setIntegerOption<K extends "x" | "y" | "maxRooms" | "timeoutMs" | "pollMs">(
  options: BootstrapOptions,
  key: K,
  value: string | undefined
): void {
  if (value && value !== "true") {
    options[key] = parseInteger(value, `--${key}`);
  }
}

function consumeNpmStrippedValues(options: BootstrapOptions, positional: string[]): void {
  consumeStringValue(options, "shard", process.env.npm_config_shard, positional, (value) => value === "auto" || /^shard\w+$/i.test(value));
  consumeStringValue(options, "branch", process.env.npm_config_branch, positional);
  consumeStringValue(options, "room", process.env.npm_config_room, positional, (value) => /^[WE]\d+[NS]\d+$/.test(value));
  consumeStringValue(options, "spawnName", process.env.npm_config_name, positional);
  consumeIntegerValue(options, "x", process.env.npm_config_x, positional);
  consumeIntegerValue(options, "y", process.env.npm_config_y, positional);
  consumeIntegerValue(options, "maxRooms", process.env.npm_config_max_rooms, positional);
  consumeIntegerValue(options, "timeoutMs", process.env.npm_config_timeout_ms, positional);
  consumeIntegerValue(options, "pollMs", process.env.npm_config_poll_ms, positional);
}

function consumeStringValue<K extends "shard" | "branch" | "room" | "spawnName">(
  options: BootstrapOptions,
  key: K,
  npmValue: string | undefined,
  positional: string[],
  predicate: (value: string) => boolean = () => true
): void {
  if (options[key] || npmValue !== "true") {
    return;
  }

  const value = takeFirst(positional, predicate);
  if (!value) {
    throw new Error(`--${key} requires a value.`);
  }
  options[key] = value;
}

function consumeIntegerValue<K extends "x" | "y" | "maxRooms" | "timeoutMs" | "pollMs">(
  options: BootstrapOptions,
  key: K,
  npmValue: string | undefined,
  positional: string[]
): void {
  if (options[key] !== undefined || npmValue !== "true") {
    return;
  }

  const value = takeFirst(positional, (item) => /^\d+$/.test(item));
  if (!value) {
    throw new Error(`--${key} requires an integer value.`);
  }
  options[key] = parseInteger(value, `--${key}`);
}

function takeFirst(values: string[], predicate: (value: string) => boolean): string | undefined {
  const index = values.findIndex(predicate);
  if (index === -1) {
    return undefined;
  }

  const [value] = values.splice(index, 1);
  return value;
}

function isTrue(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

function requireValue(values: string[], index: number, name: string): string {
  const value = values[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

function parseInteger(value: string, name: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer.`);
  }
  return Number(value);
}

function printHelp(): void {
  console.log(`Usage: npm run bootstrap -- [options]

Options:
  --shard <name|auto>       Prefer a shard, or use auto discovery.
  --branch <name>           Screeps branch to deploy. Defaults to SCREEPS_BRANCH/default.
  --room <room>             Force the initial spawn room.
  --x <1-48> --y <1-48>     Force the initial spawn position. Requires --room.
  --name <name>             Initial spawn name.
  --allow-respawn           Allow respawn when Screeps reports status=lost.
  --dry-run                 Discover what would be done without writing or deploying.
  --no-deploy               Place/reuse the world but skip build and upload.
  --no-wait                 Skip waiting for Memory.ai.snapshot after deploy.
  --max-rooms <count>       Maximum automatic room candidates to inspect.
  --timeout-ms <ms>         Snapshot wait timeout.
  --poll-ms <ms>            Snapshot polling interval.
`);
}
