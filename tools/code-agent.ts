import fs from "node:fs/promises";
import { config } from "dotenv";
import { AiSnapshot } from "../src/domain/strategy";
import { applyCodePatchPlan, createCodePatchPlan } from "./code-agent-engine";
import { loadLiveSnapshot } from "./strategy-engine";

config({ quiet: true });

const args = process.argv.slice(2);
const snapshotPath = getArg("--snapshot");
const offline = args.includes("--offline");
const apply = args.includes("--apply");
const deploy = args.includes("--deploy");
const goal = getArg("--goal") ?? remainingGoal();

void main();

async function main(): Promise<void> {
  const snapshot = await loadSnapshot();
  const plan = await createCodePatchPlan(snapshot, { goal, offline });
  console.log(JSON.stringify(plan, null, 2));

  if (!apply && !deploy) {
    return;
  }

  const result = await applyCodePatchPlan(plan, {
    deploy,
    verify: true
  });
  console.log(JSON.stringify(result, null, 2));
}

async function loadSnapshot(): Promise<AiSnapshot> {
  if (snapshotPath) {
    return JSON.parse(await fs.readFile(snapshotPath, "utf8")) as AiSnapshot;
  }

  return loadLiveSnapshot();
}

function getArg(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }

  return args[index + 1];
}

function remainingGoal(): string | undefined {
  const consumed = new Set<number>();
  for (const name of ["--snapshot", "--goal"]) {
    const index = args.indexOf(name);
    if (index !== -1) {
      consumed.add(index);
      consumed.add(index + 1);
    }
  }

  return args
    .filter((arg, index) => !consumed.has(index) && !arg.startsWith("--"))
    .join(" ")
    .trim() || undefined;
}
