import { updateAiSnapshot } from "./intel";
import { runScheduler } from "./scheduler";

export function loop(): void {
  updateAiSnapshot();
  runScheduler();
}
