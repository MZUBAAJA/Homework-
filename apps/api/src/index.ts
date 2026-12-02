import { loadAppConfig } from "@openstudy/core";
import { createApiServer } from "./server.js";

const appCfg = loadAppConfig();
const port = appCfg.port;
const publicBaseUrl = appCfg.publicBaseUrl;

const { server } = createApiServer({
  port,
  publicBaseUrl,
  sessionSecret: process.env.SESSION_SECRET,
  credentialKey: process.env.CREDENTIAL_ENCRYPTION_KEY,
  discordClientId: process.env.DISCORD_CLIENT_ID,
  discordClientSecret: process.env.DISCORD_CLIENT_SECRET,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  microsoftClientId: process.env.MICROSOFT_CLIENT_ID,
  microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET
});

server.on("clientError", (_err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection:", err);
});

server.listen(port, () => {
  console.log(`OpenStudy API & Web Dashboard listening on ${publicBaseUrl} (port ${port})`);
});
