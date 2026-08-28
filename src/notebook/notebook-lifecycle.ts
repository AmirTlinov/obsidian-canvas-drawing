const NOTEBOOK_LIFECYCLE_KEY = Symbol.for(
  "obsidian-canvas-drawing.notebook-lifecycle"
);

interface NotebookLifecycleState {
  pendingTeardown: Promise<void> | null;
}

type NotebookLifecycleErrorReporter = (error: unknown) => void;

/**
 * Serializes plugin generations. The shared state may live on globalThis so a
 * freshly evaluated bundle still observes teardown started by the old bundle.
 */
export class NotebookLifecycleFence {
  constructor(
    private readonly state: NotebookLifecycleState = {
      pendingTeardown: null
    }
  ) {}

  async waitForPreviousTeardown(): Promise<void> {
    const pending = this.state.pendingTeardown;
    if (pending === null) {
      return;
    }
    await pending;
    if (this.state.pendingTeardown === pending) {
      this.state.pendingTeardown = null;
    }
  }

  publishTeardown(
    teardown: Promise<void>,
    reportError: NotebookLifecycleErrorReporter
  ): void {
    const pending = teardown;
    this.state.pendingTeardown = pending;
    void pending.catch((error: unknown) => {
      reportError(error);
    });
  }
}

export function waitForPreviousNotebookTeardown(): Promise<void> {
  return sharedNotebookLifecycleFence().waitForPreviousTeardown();
}

export function publishNotebookTeardown(
  teardown: Promise<void>,
  reportError: NotebookLifecycleErrorReporter
): void {
  sharedNotebookLifecycleFence().publishTeardown(
    teardown,
    reportError
  );
}

function sharedNotebookLifecycleFence(): NotebookLifecycleFence {
  const registry = globalThis as typeof globalThis & {
    [key: symbol]: NotebookLifecycleState | undefined;
  };
  let state = registry[NOTEBOOK_LIFECYCLE_KEY];
  if (state === undefined) {
    state = { pendingTeardown: null };
    registry[NOTEBOOK_LIFECYCLE_KEY] = state;
  }
  return new NotebookLifecycleFence(state);
}
