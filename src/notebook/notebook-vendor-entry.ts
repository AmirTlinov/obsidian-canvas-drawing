import pluginManifest from "../../manifest.json";
import { NotebookFeature } from "./notebook-feature";
import {
  publishNotebookTeardown,
  waitForPreviousNotebookTeardown
} from "./notebook-lifecycle";

/** Stable identity proves that one Electron process evaluates this bundle once. */
export const NOTEBOOK_VENDOR_IDENTITY = Object.freeze({});
export const NOTEBOOK_VENDOR_BUILD_ID = pluginManifest.version;

export {
  NotebookFeature,
  publishNotebookTeardown,
  waitForPreviousNotebookTeardown
};
