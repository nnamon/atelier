import React, { useCallback, useEffect, useState } from "react";
import { formatBytes, type BackupStatus } from "@atelier/shared";
import { api } from "../../lib/api.js";
import { errorMessage, plural, relativeTime } from "../../lib/format.js";
import { Dialog, toast } from "../ui.js";

type Enabled = Extract<BackupStatus, { enabled: true }>;

const POLL_MS = 60_000;

/** What needs the owner's attention, or null while backups are healthy. */
function problem(s: Enabled): string | null {
  if (s.error) return "Backup failed";
  if (s.lowDisk) return "Disk almost full";
  if (s.missing.length > 0) return `${plural(s.missing.length, "upload")} missing`;
  return null;
}

/** Sidebar line about backups. Renders nothing on servers that have not turned them on. */
export const BackupLine: React.FC = () => {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    // Offline is already obvious elsewhere; keep showing the last known state.
    api.backups().then(setStatus, () => {});
  }, []);

  const enabled = status?.enabled !== false;
  useEffect(() => {
    if (!enabled) return;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, load]);

  if (!status?.enabled) return null;
  const warning = problem(status);
  const label =
    warning ?? (status.lastBackupAt ? `Backed up ${relativeTime(status.lastBackupAt)}` : "Backing up…");

  return (
    <>
      <button
        type="button"
        data-testid="backup-status"
        onClick={() => {
          load();
          setOpen(true);
        }}
        className="sp-nav-item cursor-pointer text-[11.5px]"
        style={warning ? { color: "var(--danger)" } : undefined}
      >
        <span className="flex-1 text-left truncate">{label}</span>
      </button>
      {open && <BackupDialog status={status} onChange={setStatus} onClose={() => setOpen(false)} />}
    </>
  );
};

const BackupDialog: React.FC<{
  status: Enabled;
  onChange: (next: BackupStatus) => void;
  onClose: () => void;
}> = ({ status, onChange, onClose }) => {
  const [busy, setBusy] = useState(false);

  const backUp = async () => {
    setBusy(true);
    try {
      const next = await api.backUpNow();
      onChange(next);
      if (next.enabled && !next.error) toast("Backed up");
    } catch (err) {
      toast(errorMessage(err, "Could not back up"), { error: true });
    } finally {
      setBusy(false);
    }
  };

  const every =
    status.intervalMinutes === 60
      ? "Every hour"
      : status.intervalMinutes % 60 === 0
        ? `Every ${status.intervalMinutes / 60} hours`
        : `Every ${plural(status.intervalMinutes, "minute")}`;
  const rows: Array<[string, string]> = [
    ["Last backup", status.lastBackupAt ? new Date(status.lastBackupAt).toLocaleString() : "Not yet"],
    ["Runs", `${every}, when something changed`],
    [
      "Kept",
      status.oldestAt
        ? `${plural(status.snapshots, "snapshot")}, back to ${new Date(status.oldestAt).toLocaleDateString()}`
        : "None yet",
    ],
    ["Folder", status.folder],
    ...(status.freeBytes === null ? [] : [["Free space", formatBytes(status.freeBytes)] as [string, string]]),
  ];

  return (
    <Dialog label="Backups" title="Backups" onClose={onClose}>
      <div className="px-5 pb-5 flex flex-col gap-4 text-[13px]">
        {status.error && (
          <p role="alert" className="text-[var(--danger)] leading-relaxed break-words">
            The last backup failed: {status.error}
          </p>
        )}
        {status.lowDisk && (
          <p role="alert" className="text-[var(--danger)] leading-relaxed">
            The disk is almost full. Free some space so edits and backups can still be saved.
          </p>
        )}
        {status.missing.length > 0 && (
          <p role="alert" className="text-[var(--danger)] leading-relaxed break-words">
            Missing or corrupt uploads (not in any backup): {status.missing.join(", ")}. Re-upload them to restore.
          </p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
          {rows.map(([term, value]) => (
            <React.Fragment key={term}>
              <dt className="text-[var(--fg-muted)]">{term}</dt>
              <dd className="break-words min-w-0">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
        <div className="flex justify-end">
          <button type="button" data-autofocus disabled={busy} onClick={() => void backUp()} className="sp-btn sp-btn-solid sp-btn-lg">
            {busy ? "Backing up…" : "Back up now"}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
