/**
 * Whether the chat log should follow new text. It follows only while the
 * reader is already at the bottom; once they scroll up to read, the view is
 * left alone (and the panel offers a way back down).
 */
export type ScrollBox = { scrollTop: number; scrollHeight: number; clientHeight: number };

/** How far from the end still counts as the bottom: a line and a bit. */
export const BOTTOM_SLACK_PX = 24;

export function isAtBottom(box: ScrollBox, slack: number = BOTTOM_SLACK_PX): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= slack;
}
