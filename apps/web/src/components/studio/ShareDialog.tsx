import React, { useState } from "react";
import type { ArtifactDetail, Visibility } from "@atelier/shared";
import { Copy, ExternalLink, Globe, Link2, Lock } from "lucide-react";
import { api } from "../../lib/api.js";
import { copyText } from "../../lib/clipboard.js";
import { errorMessage } from "../../lib/format.js";
import { Dialog, toast } from "../ui.js";

const OPTIONS: Array<[Visibility, string, string, React.ComponentType<{ size?: number; className?: string }>]> = [
  ["private", "Private", "Only you and your agents.", Lock],
  ["unlisted", "Anyone with the link", "Not indexed by search engines.", Link2],
  ["public", "Public", "Anyone, including search engines.", Globe],
];

export const ShareDialog: React.FC<{
  artifact: ArtifactDetail;
  /** Called with the saved artifact; its slug may have changed. Resolves once `artifact` is up to date. */
  onSaved: (artifact: ArtifactDetail) => Promise<void>;
  onClose: () => void;
}> = ({ artifact, onSaved, onClose }) => {
  const [slug, setSlug] = useState(artifact.slug);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `${location.origin}/s/${artifact.slug}`;
  const shared = artifact.visibility !== "private";

  const save = async (change: { visibility?: Visibility; slug?: string; shareHistory?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      const { artifact: saved } = await api.setShare(artifact.id, { visibility: artifact.visibility, ...change });
      setSlug(saved.slug);
      await onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, "Could not update sharing"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog label="Share" title="Share" onClose={onClose}>
      <div className="px-5 pb-5 pt-2 flex flex-col gap-4">
        <div role="radiogroup" aria-label="Who can view" className="border border-[var(--border)] divide-y divide-[var(--border-subtle)]">
          {OPTIONS.map(([value, label, hint, Icon]) => {
            const active = artifact.visibility === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy}
                onClick={() => !active && void save({ visibility: value })}
                className={`w-full px-3 py-2.5 text-left cursor-pointer flex items-center gap-3 ${
                  active ? "bg-[var(--bg-subtle)]" : "hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Icon size={15} className="shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-semibold">{label}</span>
                  <span className="block text-[12px] text-[var(--fg-muted)]">{hint}</span>
                </span>
                <span
                  className={`w-3.5 h-3.5 rounded-full border shrink-0 ${
                    active ? "border-[4px] border-[var(--fg)]" : "border-[var(--border)]"
                  }`}
                />
              </button>
            );
          })}
        </div>

        {shared && (
          <div className="flex gap-1.5">
            <input
              readOnly
              value={url}
              aria-label="Public link"
              onFocus={(e) => e.target.select()}
              className="sp-input mono"
            />
            <button
              type="button"
              onClick={() =>
                void copyText(url).then((ok) => toast(ok ? "Copied link" : "Your browser blocked the clipboard", { error: !ok }))
              }
              className="sp-btn sp-btn-solid !px-3"
            >
              <Copy size={13} />
              Copy
            </button>
            <a
              href={url}
              target="_blank"
              rel="noopener"
              aria-label="Open public page"
              title="Open public page"
              className="sp-btn sp-btn-ghost !px-2.5"
            >
              <ExternalLink size={13} />
            </a>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save({ slug: slug.trim() });
          }}
          className="flex flex-col gap-1.5"
        >
          <label htmlFor="share-slug" className="sp-label">
            Link name
          </label>
          <div className="flex gap-1.5">
            <input id="share-slug" value={slug} onChange={(e) => setSlug(e.target.value)} className="sp-input mono" />
            <button
              type="submit"
              disabled={busy || !slug.trim() || slug.trim() === artifact.slug}
              className="sp-btn sp-btn-ghost !px-3"
            >
              Rename
            </button>
          </div>
          {shared && slug.trim() !== artifact.slug && (
            <span className="text-[12px] text-[var(--fg-muted)]">The current public link will stop working.</span>
          )}
        </form>

        {shared && (
          <label className="flex items-start gap-2.5 text-[13px] cursor-pointer">
            <input
              type="checkbox"
              checked={artifact.shareHistory}
              disabled={busy}
              onChange={(e) => void save({ shareHistory: e.target.checked })}
              className="mt-0.5 accent-[var(--fg)]"
            />
            <span>
              Let viewers open older versions
              <span className="block text-[12px] text-[var(--fg-muted)]">
                Otherwise the link only ever shows the latest version.
              </span>
            </span>
          </label>
        )}

        {error && (
          <div role="alert" className="text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}
      </div>
    </Dialog>
  );
};
