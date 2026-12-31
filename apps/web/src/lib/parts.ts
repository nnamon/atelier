import React from "react";

/** Code of this app could not be loaded. Some browsers never ask for it again, so only loading the page anew helps. */
export class PartError extends Error {}

const parts: Array<() => Promise<unknown>> = [];

/** A component whose code is loaded when it is first shown, or earlier by `loadAllParts`. */
export function lazyPart<T extends React.ComponentType<any>>(load: () => Promise<T>): React.LazyExoticComponent<T> {
  const own = () =>
    load().catch((err) => {
      throw new PartError(String(err));
    });
  parts.push(own);
  return React.lazy(async () => ({ default: await own() }));
}

/** Loads all code there is, so that going to another page or opening an editor works while the server is gone. */
export async function loadAllParts(): Promise<void> {
  // Parts bring further parts with them. The loop reaches those too.
  for (const load of parts) await load();
}
