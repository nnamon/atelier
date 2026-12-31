import React, { useState } from "react";
import { firstLines } from "@atelier/shared";
import { Trash2 } from "lucide-react";
import { api } from "../../lib/api.js";
import { errorMessage } from "../../lib/format.js";
import { useServerData } from "../../lib/serverData.js";
import { toast } from "../ui.js";

/** A page can store half a megabyte under one name. */
const MAX_SHOWN_CHARS = 2_000;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const StoredValue: React.FC<{ value: unknown }> = ({ value }) => {
  const text = JSON.stringify(value);
  const shown = firstLines(text, MAX_SHOWN_CHARS);
  return (
    <pre className="mono text-[11px] text-[var(--fg-muted)] whitespace-pre-wrap break-all mt-0.5">
      {shown}
      {shown.length < text.length && `… (${text.length.toLocaleString()} characters)`}
    </pre>
  );
};

/** What the pages of an artifact keep with `atelier.storage`. `changes` counts up whenever some of it changed. */
export const StoredData: React.FC<{ artifactId: string; changes: number }> = ({ artifactId, changes }) => {
  const { data, error, reload } = useServerData(() => api.listKv(artifactId), [artifactId], changes);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");

  const change = async (action: () => Promise<unknown>, whatFailed: string): Promise<boolean> => {
    try {
      await action();
      void reload();
      return true;
    } catch (err) {
      toast(errorMessage(err, whatFailed), { error: true });
      return false;
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !(await change(() => api.setKv(artifactId, name.trim(), parse(value)), "Could not save"))) return;
    setName("");
    setValue("");
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
      <form onSubmit={add} className="flex flex-col gap-1.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="key (e.g. state)"
          className="sp-input !py-1.5 mono text-[16px] md:text-[11px]"
        />
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder='JSON or string value (e.g. {"count":1})'
          className="sp-input !py-1.5 mono text-[16px] md:text-[11px]"
        />
        <button type="submit" className="sp-btn sp-btn-solid !py-1.5">
          Save entry
        </button>
      </form>

      {error && <div className="text-[11.5px] text-[var(--danger)] text-center py-4">{error.message}</div>}
      {data?.entries.length === 0 && (
        <div className="text-[11.5px] text-[var(--fg-muted)] text-center py-4">
          Nothing stored. Apps save state here with <code className="mono">window.atelier.storage</code>.
        </div>
      )}
      {data !== null && data.entries.length > 0 && (
        <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border)]">
          {data.entries.map((entry) => (
            <div key={entry.key} className="p-2.5 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="mono text-[11px] font-semibold break-all">{entry.key}</div>
                <StoredValue value={entry.value} />
              </div>
              <button
                type="button"
                onClick={() => void change(() => api.deleteKv(artifactId, entry.key), "Could not delete")}
                className="shrink-0 -m-1.5 p-1.5 text-[var(--fg-muted)] hover:text-[var(--danger)] cursor-pointer"
                aria-label={`Delete ${entry.key}`}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
