import { ServerConnection } from "@jupyterlab/services/lib/serverconnection";

import type { JupyterServerConnection } from "./jupyter-server";

/** Turns one owned Jupyter endpoint into the canonical services transport. */
export function createJupyterServerSettings(
  server: JupyterServerConnection
): ServerConnection.ISettings {
  const base = new URL(server.identity.baseUrl);
  const webSocket = new URL(base);
  webSocket.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  return ServerConnection.makeSettings({
    baseUrl: base.toString(),
    wsUrl: webSocket.toString(),
    token: server.authorizationToken(),
    appendToken: true
  });
}
