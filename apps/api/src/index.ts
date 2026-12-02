import { startDiscordBot } from "@openstudy/discord-bot/src/index.js";
import { createAppRuntime } from "./runtime.js";
import { createApiServer } from "./server.js";

const runtime = createAppRuntime();
await runtime.initPersistence();
const { port, publicBaseUrl } = runtime.appConfig;

const { server } = createApiServer(
  {
    port,
    publicBaseUrl,
    discordClientId: process.env.DISCORD_CLIENT_ID,
    discordClientSecret: process.env.DISCORD_CLIENT_SECRET,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    microsoftClientId: process.env.MICROSOFT_CLIENT_ID,
    microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET,
    mcpApiKey: process.env.MCP_API_KEY
  },
  { runtime }
);

server.on("clientError", (_err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection:", err);
});

runtime.startSchedulerLoop();

if (process.env.DISCORD_TOKEN) {
  startDiscordBot(process.env.DISCORD_TOKEN, {
    publicBaseUrl,
    brandName: runtime.appConfig.brandName,
    billing: runtime.billing,
    bookmarklets: runtime.bookmarklets,
    flashcardMgr: runtime.flashcardManager,
    perfStore: runtime.perfStore,
    teacher: runtime.revisionTeacher,
    paperGen: runtime.paperGenerator,
    solver: runtime.solver,
    keyPool: runtime.keyPool,
    browserSemaphore: runtime.browserSemaphore,
    onPersist: runtime.persistAll
  });
}

process.on("SIGINT", () => {
  void runtime.persistAll().finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void runtime.persistAll().finally(() => process.exit(0));
});

server.listen(port, () => {
  console.log(`${runtime.appConfig.brandName} unified server listening on ${publicBaseUrl} (port ${port})`);
});
