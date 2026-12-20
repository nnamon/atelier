import type { AuthorType, PresenceActor } from "@atelier/shared";

/**
 * Google Docs-style distinct collaborator colors (high contrast in both Light & Dark Swiss Pure themes).
 */
export const COLLAB_PALETTE = [
  "#2563EB", // Cobalt
  "#D97706", // Amber
  "#9333EA", // Violet
  "#E11D48", // Crimson
  "#0891B2", // Cyan
  "#EA580C", // Orange
  "#0D9488", // Teal
  "#4F46E5", // Indigo
] as const;

export const AGENT_COLOR = "#16A34A";

const ANONYMOUS_ANIMALS = [
  "Narwhal",
  "Otter",
  "Lynx",
  "Crane",
  "Fox",
  "Falcon",
  "Badger",
  "Heron",
  "Puffin",
  "Marten",
  "Orca",
  "Ibis",
] as const;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function getOrCreateSessionActor(): {
  sessionId: string;
  label: string;
  color: string;
} {
  const sidKey = "atelier_tab_session_id";
  let sessionId = sessionStorage.getItem(sidKey);
  if (!sessionId) {
    sessionId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID().slice(0, 12)
        : Math.random().toString(36).slice(2, 12);
    sessionStorage.setItem(sidKey, sessionId);
  }

  const hash = hashString(sessionId);
  const color = COLLAB_PALETTE[hash % COLLAB_PALETTE.length]!;
  const savedName = localStorage.getItem("atelier_actor_name")?.trim();
  const defaultName = `Anonymous ${ANONYMOUS_ANIMALS[hash % ANONYMOUS_ANIMALS.length]!}`;
  const label = savedName || defaultName;

  return { sessionId, label, color };
}

/**
 * Deterministic color for any comment pin, highlight, or collaborator badge.
 */
export function colorForAuthor(
  authorLabel: string,
  authorType: AuthorType = "human",
  presence?: PresenceActor[]
): string {
  if (authorType === "agent") return AGENT_COLOR;
  const live = presence?.find(
    (p) => p.actorType === authorType && p.label.toLowerCase() === authorLabel.toLowerCase()
  );
  if (live?.color) return live.color;
  return COLLAB_PALETTE[hashString(authorLabel || "Human") % COLLAB_PALETTE.length]!;
}

/**
 * Short display label for compact margin pills & badges:
 * "Anonymous Narwhal" -> "Narwhal", "T3 Agent" -> "Agent", "Amon" -> "Amon".
 */
export function shortActorLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "Guest";
  if (/^anonymous\s+/i.test(trimmed)) {
    return trimmed.replace(/^anonymous\s+/i, "").slice(0, 14);
  }
  if (/^t3\s+agent$/i.test(trimmed)) return "Agent";
  return trimmed.split(/\s+/)[0]!.slice(0, 14);
}

/**
 * 1-2 character avatar monogram for Google Docs-style presence circles.
 */
export function actorInitials(label: string, actorType: AuthorType = "human"): string {
  if (actorType === "agent") return "AI";
  const short = shortActorLabel(label);
  const parts = label.trim().split(/\s+/);
  if (/^anonymous\s+/i.test(label.trim())) {
    return short.slice(0, 2).toUpperCase();
  }
  if (parts.length >= 2) {
    return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  }
  return short.slice(0, 2).toUpperCase();
}
