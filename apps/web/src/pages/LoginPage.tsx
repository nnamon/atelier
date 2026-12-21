import React, { useState } from "react";
import { api } from "../lib/api.js";

interface LoginPageProps {
  appVersion?: string;
  onSuccess: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ appVersion, onSuccess }) => {
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(secret);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full h-full flex items-center justify-center p-6 bg-[var(--bg)] text-[var(--fg)]">
      <form
        onSubmit={submit}
        className="w-full max-w-xs border border-[var(--border)] p-6 flex flex-col gap-4"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-5 h-5 rounded-[2px] bg-[var(--accent)] text-[var(--accent-fg)] grid place-items-center">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
              <path
                d="M2.5 13.5L8 2.5L13.5 13.5M4.8 9.5H11.2"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <span className="text-[14px] font-semibold tracking-tight">Navuln Atelier</span>
          {appVersion && (
            <span className="mono text-[10px] px-1.5 py-0.5 border border-[var(--border)] text-[var(--fg-muted)] ml-auto">
              v{appVersion}
            </span>
          )}
        </div>

        <p className="text-[12px] text-[var(--fg-muted)] m-0 leading-relaxed">
          Enter your owner secret to access the studio. Public <code className="mono">/s/:slug</code>{" "}
          links remain accessible without signing in.
        </p>

        <input
          type="password"
          autoFocus
          required
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder="ATELIER_OWNER_SECRET"
          className="sp-input"
        />

        {error && <div className="mono text-[11px] text-[var(--danger)]">{error}</div>}

        <button type="submit" disabled={busy} className="sp-btn sp-btn-solid w-full !py-2">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
};
