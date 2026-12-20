import type { FeedbackDispatch } from "@atelier/shared";
import type { AtelierConfig } from "../config.js";

export interface T3DispatchResult {
  delivered: boolean;
  reason?: string;
}

/**
 * Optional outbound webhook bridge to push a FeedbackDispatch directly into
 * an active T3 Code thread when ATELIER_T3_DISPATCH_URL is configured.
 * Even without a webhook configured, the dispatch is persisted in SQLite and
 * immediately surfaced to agents via `read_feedback` MCP tool.
 */
export async function dispatchToT3Bridge(
  dispatch: FeedbackDispatch,
  config: AtelierConfig
): Promise<T3DispatchResult> {
  if (!config.t3DispatchUrl) {
    return {
      delivered: false,
      reason: "Queued for MCP read_feedback (set ATELIER_T3_DISPATCH_URL for direct push)",
    };
  }

  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (config.t3DispatchToken) {
      headers.authorization = `Bearer ${config.t3DispatchToken}`;
    }
    const res = await fetch(config.t3DispatchUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        source: "navuln-atelier",
        dispatchId: dispatch.id,
        artifactId: dispatch.artifactId,
        threadId: dispatch.threadId,
        summary: dispatch.summary,
        message: dispatch.payloadMarkdown,
        annotationIds: dispatch.annotationIds,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return { delivered: false, reason: `Bridge returned HTTP ${res.status}` };
    }
    return { delivered: true };
  } catch (err) {
    return { delivered: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
