import { MessageLoop } from "@lumino/messaging";
import { Widget } from "@lumino/widgets";

/**
 * Obsidian may remove a view subtree before its async close hook runs. Deliver
 * the matching Lumino detach lifecycle so the widget can then dispose itself
 * through its normal public contract.
 */
export function reconcileLuminoAttachment(widget: Widget): void {
  if (!widget.isAttached || widget.node.isConnected) {
    return;
  }
  MessageLoop.sendMessage(widget, Widget.Msg.BeforeDetach);
  MessageLoop.sendMessage(widget, Widget.Msg.AfterDetach);
}
