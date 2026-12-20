import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { initCoworkingWS } from "./coworking-ws";

afterEach(() => vi.unstubAllEnvs());

describe("development WebSocket upgrade isolation", () => {
  it("leaves non-coworking upgrades for Vite instead of sending an invalid frame", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const server = createServer();
    const coworking = initCoworkingWS(server);
    const vite = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      if (request.url !== "/vite-test") return;
      vite.handleUpgrade(request, socket, head, ws => vite.emit("connection", ws, request));
    });
    vite.on("connection", socket => socket.send("vite-ready"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/vite-test`);
    try {
      const [message] = await once(socket, "message");
      expect(String(message)).toBe("vite-ready");
      socket.close();
      await once(socket, "close");
    } finally {
      socket.terminate();
      coworking.close();
      vite.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("still handles its own development path and rejects a socket without a member cookie", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const server = createServer();
    const coworking = initCoworkingWS(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws/coworking`);
    try {
      const [code] = await once(socket, "close");
      expect(code).toBe(4401);
    } finally {
      socket.terminate();
      coworking.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
