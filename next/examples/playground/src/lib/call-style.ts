import type { CSSProperties } from 'react';

/**
 * The style of the line that shows an action's exact call. `pre-wrap` alone breaks at spaces only, and a call such as
 * `Bugsee.setAppearance({"textColor":"#ff0000",...})` has none, so the page grew wider than the screen (a layout viewport
 * wider than the web view, #160). `overflowWrap: 'anywhere'` lets such a line break anywhere.
 */
export const CALL_STYLE: CSSProperties = { margin: '4px 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
