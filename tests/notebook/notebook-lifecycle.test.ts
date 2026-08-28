import { describe, expect, it, vi } from "vitest";

import {
  NotebookLifecycleFence
} from "../../src/notebook/notebook-lifecycle";

function deferred(): {
  readonly promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
} {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("NotebookLifecycleFence", () => {
  it("holds the next plugin generation until teardown completes", async () => {
    const teardown = deferred();
    const fence = new NotebookLifecycleFence();
    fence.publishTeardown(teardown.promise, vi.fn());
    let started = false;
    const startup = fence.waitForPreviousTeardown().then(() => {
      started = true;
    });
    await Promise.resolve();

    expect(started).toBe(false);
    teardown.resolve();
    await startup;
    expect(started).toBe(true);
  });

  it("reports teardown failure and keeps the next generation closed", async () => {
    const teardown = deferred();
    const reportError = vi.fn();
    const fence = new NotebookLifecycleFence();
    fence.publishTeardown(teardown.promise, reportError);
    const failure = new Error("provider shutdown failed");
    teardown.reject(failure);

    await expect(
      fence.waitForPreviousTeardown()
    ).rejects.toBe(failure);
    expect(reportError).toHaveBeenCalledWith(failure);
    await expect(
      fence.waitForPreviousTeardown()
    ).rejects.toBe(failure);
  });
});
