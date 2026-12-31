import { createApp } from "./app";
import { runWithRequestRuntime } from "./routes/runtime";
import { runScheduled } from "./scheduled";
import type { Env } from "./types";

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    // A cron run is its own I/O context, so it gets its own in-flight promises.
    ctx.waitUntil(runWithRequestRuntime({ env }, () => runScheduled(controller, env)));
  },
};
