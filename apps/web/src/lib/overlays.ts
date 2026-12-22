import { useSyncExternalStore } from "react";
import type { ConfirmRequest } from "../components/ui.js";

/** App-wide dialogs. One at a time, openable from any view without threading props. */
export type Overlay =
  | { type: "palette" }
  | { type: "shortcuts" }
  | { type: "new-artifact"; project?: string }
  | { type: "new-project"; onCreated?: (slug: string) => void }
  | ({ type: "confirm" } & ConfirmRequest);

let current: Overlay | null = null;
const listeners = new Set<() => void>();

export function openOverlay(next: Overlay | null): void {
  current = next;
  for (const l of listeners) l();
}

export function useOverlay(): Overlay | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current
  );
}

export interface PaletteCommand {
  id: string;
  label: string;
  section: string;
  hint?: string;
  run: () => void;
}

/** The current page's own commands (studio actions, document headings), read when the palette opens. */
let pageCommands: () => PaletteCommand[] = () => [];
export function setPageCommands(source: (() => PaletteCommand[]) | null): void {
  pageCommands = source ?? (() => []);
}
export const getPageCommands = () => pageCommands();
