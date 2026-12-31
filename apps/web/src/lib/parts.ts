import React from "react";

/** Code of this app could not be loaded. Some browsers never ask for it again, so only loading the page anew helps. */
export class PartError extends Error {}

const parts: Array<() => Promise<unknown>> = [];

interface Loading {
  load: () => Promise<unknown>;
  isLoaded: () => boolean;
}

/** A component whose code is loaded when it is first shown, or earlier by `load` or `loadAllParts`. */
export function lazyPart<T extends React.ComponentType<any>>(load: () => Promise<T>): T & Loading {
  let loaded: T | undefined;
  const own = async () => {
    try {
      return (loaded = await load());
    } catch (err) {
      throw new PartError(String(err));
    }
  };
  parts.push(own);
  const Later = React.lazy(async () => ({ default: await own() }));
  /** What React has to wait for is replaced by something else for a third of a second, even if the code is there already. */
  const Part = (props: React.ComponentProps<T>) => {
    const [Component] = React.useState<React.ElementType>(() => loaded ?? Later);
    return React.createElement(Component, props);
  };
  return Object.assign(Part as unknown as T, { load: own, isLoaded: () => loaded !== undefined });
}

/** Loads all code there is, so that going to another page or opening an editor works while the server is gone. */
export async function loadAllParts(): Promise<void> {
  // Parts bring further parts with them. The loop reaches those too.
  for (const load of parts) await load();
}
