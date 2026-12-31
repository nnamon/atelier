import type { AnnotationAnchor, PresenceActor } from "./schemas.js";

/** The server closes a connection that sends a longer message. */
export const MAX_WS_MESSAGE_LENGTH = 64 * 1024 * 1024;

/**
 * WebSocket messages exchanged on `/ws?artifactId=...`
 */
export type ClientWsMessage =
  | { type: "yjs_sync_step1"; stateVectorBase64: string; roomEpoch?: string }
  /** `seq` counts the changes made in the tab. The server confirms the update by sending it back. */
  | { type: "yjs_update"; updateBase64: string; roomEpoch?: string; seq?: number }
  | { type: "awareness_update"; updateBase64: string }
  | {
      type: "presence_update";
      actor: Omit<PresenceActor, "updatedAt" | "actorType">;
    }
  | { type: "ping" };

/** Whether the live text is stored as a version. `error` says why the last attempt failed, for people to read. */
export interface SaveState {
  isSaved: boolean;
  error?: string;
}

export type ServerWsMessage =
  /**
   * Sent on joining, and whenever the client has to start over. `roomEpoch` names the document: with the epoch it already
   * has, a client keeps its copy and sends what the server is missing. With another one, only the text can be merged.
   */
  | ({
      type: "init";
      artifactId: string;
      roomEpoch: string;
      selfActorId?: string;
      yjsStateBase64: string;
      presence: PresenceActor[];
      latestVersion: number;
    } & SaveState)
  /** The server has the sender's changes up to `seq`. They are stored once a `save_state` says so. */
  | { type: "yjs_ack"; seq: number }
  | ({ type: "save_state" } & SaveState)
  | { type: "yjs_update"; updateBase64: string; origin?: string }
  | { type: "awareness_update"; updateBase64: string }
  | { type: "peer_left"; awarenessClientId: number }
  | { type: "presence_state"; presence: PresenceActor[] }
  | {
      type: "artifact_event";
      event:
        | "revision_created"
        | "annotation_updated"
        | "feedback_dispatched"
        | "asset_updated"
        | "kv_updated"
        | "meta_updated"
        | "trashed";
      artifactId: string;
      version?: number;
      actorLabel?: string;
      /** With `kv_updated`: the entry, and what the tab that changed it calls itself. */
      key?: string;
      from?: string;
    }
  | { type: "pong" };

/** Messages on `/ws/workspace`, which tells an open library to refetch. It answers any message with a pong. */
export type WorkspaceWsMessage = { type: "changed" } | { type: "pong" };

export interface SandboxPinItem {
  id: string;
  number: number;
  authorLabel: string;
  shortLabel: string;
  body: string;
  color: string;
  active: boolean;
  anchor: AnnotationAnchor;
}

/** Where somebody is in a sandboxed page. */
export interface PagePlace {
  /** The page's own `location.hash`: the part that was asked for, or what it keeps there itself. */
  hash: string;
  x: number;
  y: number;
  /** Selector, `scrollTop` and `scrollLeft` of each box that scrolls by itself. */
  boxes: Array<[path: string, top: number, left: number]>;
  /** Some texts near the top of the window, the best to look for first. None at the very top of the page. */
  passages: Array<{ text: string; top: number }>;
}

/** What a page is given before it runs, because it can't ask for it: a sandbox has no storage and no memory. */
export interface SandboxState {
  /** Entries of the page's `localStorage` and `sessionStorage`. */
  local: Array<[key: string, value: string]>;
  session: Array<[key: string, value: string]>;
  theme: "light" | "dark";
  /** The part of the page to open, as in an address: "" or `#part`. */
  hash: string;
  /** Where to go instead, if somebody has been here before. */
  place: PagePlace | null;
  /** Room to leave for the studio's bar. */
  insetPx: number;
}

/** Stands in a sandboxed page where the host puts a `SandboxState`. */
export const SANDBOX_STATE_MARK = "/*atelier-state*/null";

/** What a sandboxed page tells its host through `postMessage`. */
export type SandboxToHostPayload =
  | { type: "ready" }
  /** It looks as it should, so it can take the place of the version before it. */
  | { type: "settled" }
  /** It reloads or goes to another address. Neither can work in a sandbox, so it needs to be opened again. */
  | { type: "leaving" }
  | { type: "kv_request"; requestId: string; op: "get" | "set" | "delete" | "list"; key?: string; value?: unknown }
  /** It wants a `kv_changed` whenever somebody else changes an entry. */
  | { type: "kv_watch" }
  /** Null means removed. */
  | { type: "storage"; area: "local" | "session"; changes: Array<[key: string, value: string | null]> }
  | { type: "runtime_error"; message: string }
  | { type: "annotate_pick"; anchor: AnnotationAnchor }
  /** Answers `show_anchor`. */
  | { type: "anchor_shown"; isThere: boolean }
  | { type: "select_annotation"; annotationId: string }
  | { type: "pointer_move"; xPct: number; yPct: number }
  | { type: "top_edge" }
  /** `isReturning` when the page goes back to a place by itself. */
  | { type: "scroll_top"; scrollTop: number; maxScrollTop?: number; isReturning?: boolean }
  | { type: "place"; place: PagePlace }
  /** Somebody follows a link to a part of the page, away from `place`. */
  | { type: "jump"; hash: string; place: PagePlace }
  /** A link to another page of the studio. */
  | { type: "open"; url: string }
  /** A link to a file that isn't there. */
  | { type: "missing"; href: string }
  /** A shortcut the page has no use for. */
  | { type: "key"; key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }
  /** Whether the studio's bar can float over the page without ever covering something for good. */
  | { type: "shape"; floatsBar: boolean }
  /** The page takes on a `set_chrome_inset` as soon as its frame is resized. */
  | { type: "inset_ready"; topPx: number }
  | { type: "capture_response"; requestId: string; dataUrl?: string; error?: string }
  | {
      type: "picture";
      theme: "light" | "dark";
      bytes: ArrayBuffer;
      mimeType: string;
      viewportWidth: number;
      /** The page may still have been loading, so another picture may follow. */
      isDraft: boolean;
    };
export type SandboxToHostMessage = { channel: "atelier-sandbox"; nonce: string } & SandboxToHostPayload;

/** What the host tells a sandboxed page. */
export type HostToSandboxPayload =
  | { type: "kv_response"; requestId: string; ok: boolean; result?: unknown; error?: string }
  /** Somebody else changed this entry. Undefined means they removed it. */
  | { type: "kv_changed"; key: string; value: unknown }
  | { type: "set_theme"; theme: "light" | "dark" }
  | { type: "set_annotate_mode"; enabled: boolean }
  /** Go to what a comment is about. */
  | { type: "show_anchor"; anchor: AnnotationAnchor }
  | { type: "sync_pins"; pins: SandboxPinItem[] }
  | { type: "set_chrome_inset"; topPx: number }
  /** Answered with `settled`. */
  | { type: "go_to"; hash: string; place: PagePlace | null }
  | { type: "print" }
  | { type: "capture_request"; requestId: string };
export type HostToSandboxMessage = { channel: "atelier-host"; nonce: string } & HostToSandboxPayload;

/** `GET /api/backups`. Backups are optional, so most fields exist only once they are turned on. */
export type BackupStatus =
  | { enabled: false }
  | {
      enabled: true;
      running: boolean;
      /** When the newest backup was last known to match the live data. */
      lastBackupAt: string | null;
      /** Why the latest attempt failed; null once one succeeds. */
      error: string | null;
      snapshots: number;
      oldestAt: string | null;
      folder: string;
      intervalMinutes: number;
      freeBytes: number | null;
      lowDisk: boolean;
      /** Uploads that are gone or damaged, and that no backup has either, as `<artifact or project>/<file>`. */
      missing: string[];
    };
