import type { CSSProperties } from 'react';

/** The break rule for a block of text that can hold a long unbroken token (the Expect line, a result or an error code): both properties are inherited. */
export const WRAP_STYLE: CSSProperties = { overflowWrap: 'anywhere', wordBreak: 'break-word' };

/**
 * The style of the line that shows an action's exact call. `pre-wrap` alone breaks at spaces only, and a call such as
 * `Bugsee.setAppearance({"textColor":"#ff0000",...})` has none, so the page grew wider than the screen (a layout viewport
 * wider than the web view, #160). `overflowWrap: 'anywhere'` lets such a line break anywhere; `wordBreak: 'break-word'` is the fallback for
 * web views that do not know `anywhere` (before Safari 15.4, before Chrome 80 in an Android System WebView). `WRAP_STYLE` is repeated here on purpose: the line then breaks wherever it
 * is used, not only inside a section that sets it.
 */
export const CALL_STYLE: CSSProperties = { margin: '4px 0', whiteSpace: 'pre-wrap', ...WRAP_STYLE };
