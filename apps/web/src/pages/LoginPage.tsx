import React, { useState } from "react";
import { BrandMark } from "../components/ui.js";
import { api } from "../lib/api.js";

interface LoginPageProps {
  appVersion?: string;
  onSuccess: () => void;
}

/** The secret was right, but the browser didn't keep the cookie. */
function whyNotKept(publicUrl: string): React.ReactNode {
  if (location.protocol === "http:" && publicUrl.startsWith("https://")) {
    return (
      <>
        That's the right secret, but signing in only works at the encrypted address:{" "}
        <a href={publicUrl} className="underline">
          {publicUrl}
        </a>
      </>
    );
  }
  return "That's the right secret, but your browser refused the cookie that keeps you signed in. Allow cookies for this site and try again.";
}

export const LoginPage: React.FC<LoginPageProps> = ({ appVersion, onSuccess }) => {
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<React.ReactNode>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(secret);
      const { authenticated, publicUrl } = await api.session();
      if (authenticated) onSuccess();
      else setError(whyNotKept(publicUrl));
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
          <BrandMark />
          <span className="text-[14px] font-semibold tracking-tight">Navuln Atelier</span>
          {appVersion && (
            <span className="mono text-[11px] px-1.5 py-0.5 border border-[var(--border)] text-[var(--fg-muted)] ml-auto">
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
          aria-label="Owner secret"
          autoComplete="current-password"
          placeholder="ATELIER_OWNER_SECRET"
          className="sp-input"
        />

        {error && <div role="alert" className="text-[12px] text-[var(--danger)]">{error}</div>}

        <button type="submit" disabled={busy} className="sp-btn sp-btn-solid w-full !py-2">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
};
