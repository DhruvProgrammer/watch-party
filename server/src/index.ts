import { createWatchApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const { httpServer, close } = createWatchApp(config);

httpServer.listen(config.port, () => {
  console.log(`watch-party listening on http://localhost:${config.port}`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, closing…`);
  await close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
