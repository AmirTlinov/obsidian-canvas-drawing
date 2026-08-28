export interface NotebookPathLifecycleOptions {
  readonly detachSurfaces: (notebookPath: string) => void;
  readonly closeSession: (notebookPath: string) => Promise<void>;
  readonly stopRuntime: (notebookPath: string) => Promise<void>;
  readonly onError: (message: string, error: unknown) => void;
}

/**
 * Retires both owners keyed by a notebook path when that path is renamed away
 * or deleted. Surfaces stop observing the model before its final save and
 * disposal; kernel retention settings never override path invalidation.
 */
export class NotebookPathLifecycle {
  private readonly retirements = new Map<string, Promise<boolean>>();

  constructor(private readonly options: NotebookPathLifecycleOptions) {}

  retireIfNotebook(filePath: string): Promise<boolean> {
    if (!filePath.toLowerCase().endsWith(".ipynb")) {
      return Promise.resolve(false);
    }
    const active = this.retirements.get(filePath);
    if (active !== undefined) {
      return active;
    }
    const retirement = this.retireNotebook(filePath).finally(() => {
      if (this.retirements.get(filePath) === retirement) {
        this.retirements.delete(filePath);
      }
    });
    this.retirements.set(filePath, retirement);
    return retirement;
  }

  async settle(): Promise<void> {
    await Promise.all(this.retirements.values());
  }

  private async retireNotebook(filePath: string): Promise<boolean> {
    try {
      this.options.detachSurfaces(filePath);
    } catch (error) {
      this.options.onError(
        `Notebook surfaces for ${filePath} could not be detached after the file path was retired.`,
        error
      );
    }
    try {
      await this.options.closeSession(filePath);
    } catch (error) {
      this.options.onError(
        `Notebook session for ${filePath} could not be saved and closed after the file path was retired.`,
        error
      );
    }
    try {
      await this.options.stopRuntime(filePath);
    } catch (error) {
      this.options.onError(
        `Notebook runtime for ${filePath} could not be stopped after the file path was retired.`,
        error
      );
    }
    return true;
  }
}
