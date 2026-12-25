import http from "node:http";
import { createFleetdeck } from "./app";

const port = Number(process.env.PORT ?? 5011);
const dataDir = process.env.DATA_DIR ?? "./data";

const { app, attachWebSocket } = createFleetdeck(dataDir);
const server = http.createServer(app);
attachWebSocket(server);

// Loopback only: remote access is expected to arrive through a tunnel or
// reverse proxy the operator controls, never by exposing this port directly.
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`Fleetdeck listening on http://127.0.0.1:${actualPort}`);
});
