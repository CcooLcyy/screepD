import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createScreepsClient, screepsSettings } from "./screeps-client";

export async function deployRuntime(branch = screepsSettings().branch): Promise<void> {
  const client = createScreepsClient();
  const main = await fs.readFile("dist/main.js", "utf8");

  await client.uploadCode(branch, {
    main
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { branch } = screepsSettings();
  await deployRuntime(branch);
  console.log(`Uploaded dist/main.js to Screeps branch "${branch}".`);
}
