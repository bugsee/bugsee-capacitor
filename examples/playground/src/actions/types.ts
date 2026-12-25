// One row of a capability tab: the exact call, what to expect, and how to run it. The screen renders these and nothing else,
// so a tab is data plus one generic list component.
export interface Action<Api> {
  readonly id: string;
  readonly title: string;
  /** The call as a developer would write it. A test checks it names the call the action really makes. */
  readonly call: string;
  /** What should happen, in terms of what the Bugsee dashboard or the app will show. */
  readonly expect: string;
  /** Runs the call and returns the text to display (for example a value that was read). */
  readonly run: (api: Api) => Promise<string>;
  /** True when the action ends the app (a crash): the screen asks first. */
  readonly destructive?: boolean;
}

/** Problems with a list of actions, as readable strings (empty when fine). */
export function checkCatalogue(actions: ReadonlyArray<Action<never>>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const a of actions) {
    if (seen.has(a.id)) problems.push(`duplicate id ${a.id}`);
    seen.add(a.id);
    if (a.title.trim() === '') problems.push(`${a.id}: empty title`);
    if (a.call.trim() === '') problems.push(`${a.id}: empty call`);
    if (a.expect.trim() === '') problems.push(`${a.id}: empty expect`);
  }
  return problems;
}
