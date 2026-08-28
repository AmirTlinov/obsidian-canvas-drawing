import type { ServerConnection } from "@jupyterlab/services";
import type {
  JupyterRuntimeEnvironmentPort,
  JupyterRuntimeServerPort,
  JupyterServicesFactory
} from "./jupyter-runtime";
import type { JupyterServerConnection } from "./jupyter-server";
import type { ProjectEnvironmentStatus } from "./project-environment-contract";

export interface NotebookRuntimeEnvironmentPort
  extends JupyterRuntimeEnvironmentPort {
  inspect(notebookPath: string): Promise<ProjectEnvironmentStatus>;
}

/** Process/network boundary consumed by the platform-neutral notebook UI. */
export interface NotebookRuntimeHost {
  readonly vaultRoot: string;
  readonly server: JupyterRuntimeServerPort;
  readonly environments: NotebookRuntimeEnvironmentPort;
  readonly servicesFactory?: JupyterServicesFactory;
  createServerSettings(
    server: JupyterServerConnection,
    defaults: ServerConnection.ISettings
  ): ServerConnection.ISettings;
}
