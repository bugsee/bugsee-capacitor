import type { CSSProperties } from 'react';

/**
 * The style of the line that shows an action's exact call. `pre-wrap` alone breaks at spaces only, and a call such as
 * `Bugsee.setAppearance({"textColor":"#ff0000",...})` has none, so the page grew wider than the screen (a layout viewport
 * wider than the web view, #160). `overflowWrap: 'anywhere'` lets such a line break anywhere; `wordBreak: 'break-word'` is the fallback for
 * web views older than Safari 15.4, which do not know `anywhere`.
 */
export const CALL_STYLE: CSSProperties = { margin: '4px 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word' };

/** The same break rule for a block of text that can hold a long unbroken token (the Expect line, a result or an error code): both properties are inherited. */
export const WRAP_STYLE: CSSProperties = { overflowWrap: 'anywhere', wordBreak: 'break-word' };
