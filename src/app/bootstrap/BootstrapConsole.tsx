"use client";

import { useState, type FormEvent } from "react";

type RunSummary = {
  id: string;
  status: "prepared" | "running" | "completed" | "failed";
  username: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
};

type Plan = {
  planDigest: string;
  canInitialize: boolean;
  missingCollections: string[];
  unexpectedCollections: { name: string; documentCount: number }[];
  indexes: {
    missing: { collection: string; name: string }[];
    conflicting: { collection: string; name: string }[];
    unexpected: { collection: string; name: string }[];
  };
  owners: { activeCount: number; archivedCount: number };
  actions: string[];
  blockingReasons: string[];
  run: RunSummary | null;
};

type Props = { planning: boolean; execution: boolean };

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "X-Requested-With": "XMLHttpRequest",
};

async function responseJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return await res.json() as Record<string, unknown>;
  } catch {
    return {};
  }
}

function errorMessage(data: Record<string, unknown>, fallback: string): string {
  return typeof data.error === "string" ? data.error : fallback;
}

export default function BootstrapConsole({ planning, execution }: Props) {
  const [mfaCode, setMfaCode] = useState("");
  const [executeMfaCode, setExecuteMfaCode] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [owner, setOwner] = useState<{ id: string; staffCode: string; username: string } | null>(null);

  if (!planning) {
    return (
      <div role="status">
        <h2>Initialization is disabled</h2>
        <p>
          No database connection or initialization request was made. Production routes remain
          unavailable until MFA, durable execution, testing, and explicit approval are complete.
        </p>
      </div>
    );
  }

  async function loadPlan(): Promise<Plan> {
    const res = await fetch("/api/bootstrap/plan", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    const data = await responseJson(res);
    if (!res.ok) {
      if (res.status === 401) setUnlocked(false);
      throw new Error(errorMessage(data, "The initialization plan could not be loaded."));
    }
    const next = data as unknown as Plan;
    setPlan(next);
    return next;
  }

  async function unlock(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/bootstrap/access", {
        method: "POST",
        credentials: "same-origin",
        headers: JSON_HEADERS,
        body: JSON.stringify({ mfaCode }),
      });
      const data = await responseJson(res);
      if (!res.ok) throw new Error(errorMessage(data, "MFA access was refused."));
      setMfaCode("");
      setUnlocked(true);
      await loadPlan();
      setNotice("Private access unlocked. Review the read-only plan before continuing.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "MFA access was refused.");
    } finally {
      setBusy(false);
    }
  }

  async function execute(resume: boolean, event: FormEvent) {
    event.preventDefault();
    if (!plan) return;
    setBusy(true);
    setError("");
    setNotice("");
    const body = resume
      ? { runId: plan.run?.id, mfaCode: executeMfaCode }
      : {
          username,
          displayName,
          email,
          password,
          confirmPassword: confirmation,
          planDigest: plan.planDigest,
          mfaCode: executeMfaCode,
        };
    try {
      const res = await fetch("/api/bootstrap/execute", {
        method: "POST",
        credentials: "same-origin",
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      const data = await responseJson(res);
      if (!res.ok) throw new Error(errorMessage(data, "Owner initialization did not complete."));
      const result = data as unknown as { owner: { id: string; staffCode: string; username: string } };
      setOwner(result.owner);
      setNotice("Owner initialization completed. The first login must change the temporary password.");
      await loadPlan();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Owner initialization did not complete.");
      // Do not leave credentials in component state after a failed attempt.
      setPassword("");
      setConfirmation("");
    } finally {
      setPassword("");
      setConfirmation("");
      setExecuteMfaCode("");
      setBusy(false);
    }
  }

  return (
    <div className="bootstrap-console">
      <p className="muted">
        Private, same-origin initialization console. Passwords are never placed in URLs or browser
        storage. Use HTTPS in Production.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-notice" role="status">{notice}</p>}
      {owner && (
        <p className="form-notice">
          Created {owner.username} ({owner.staffCode}); account id {owner.id}. Keep the temporary
          password in your approved password manager.
        </p>
      )}

      {!unlocked ? (
        <form onSubmit={unlock} className="bootstrap-form" autoComplete="off">
          <h2>1. Unlock with MFA</h2>
          <label>
            Six-digit authenticator code
            <input
              value={mfaCode}
              onChange={(event) => setMfaCode(event.target.value)}
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              autoFocus
            />
          </label>
          <button type="submit" disabled={busy}>{busy ? "Checking…" : "Unlock private console"}</button>
        </form>
      ) : (
        <>
          <div className="bootstrap-actions">
            <h2>2. Read-only reconciliation plan</h2>
            <button type="button" onClick={() => void loadPlan().catch((err) => setError(err.message))} disabled={busy}>
              Refresh plan
            </button>
          </div>
          {!plan ? <p>Loading plan…</p> : (
            <div className="plan-summary">
              <p><strong>Status:</strong> {plan.canInitialize ? "Ready for review" : "Review required"}</p>
              <p><strong>Missing collections:</strong> {plan.missingCollections.length}</p>
              <p><strong>Missing indexes:</strong> {plan.indexes.missing.length}</p>
              <p><strong>Conflicting indexes:</strong> {plan.indexes.conflicting.length}</p>
              <p><strong>Unexpected collections:</strong> {plan.unexpectedCollections.length}</p>
              <p><strong>Existing Owners:</strong> {plan.owners.activeCount + plan.owners.archivedCount}</p>
              {plan.blockingReasons.length > 0 && <p><strong>Blocking reasons:</strong> {plan.blockingReasons.join(", ")}</p>}
              {plan.actions.length > 0 && <p><strong>Proposed actions:</strong> {plan.actions.join(", ")}</p>}
              {plan.run && <p><strong>Durable run:</strong> {plan.run.status} ({plan.run.username})</p>}
            </div>
          )}

          {execution && plan && plan.run?.status === "completed" && (
            <p className="form-notice">This run is complete. Do not create another Owner.</p>
          )}
          {execution && plan && plan.run && plan.run.status !== "completed" && (
            <form onSubmit={(event) => void execute(true, event)} className="bootstrap-form" autoComplete="off">
              <h2>3. Resume durable run</h2>
              <p>The server retained the recovery state. Enter a fresh MFA code; the password is not requested again.</p>
              <label>
                Fresh six-digit authenticator code
                <input
                  value={executeMfaCode}
                  onChange={(event) => setExecuteMfaCode(event.target.value)}
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
              <button type="submit" disabled={busy}>Resume run</button>
            </form>
          )}
          {execution && plan && !plan.run && (
            <form onSubmit={(event) => void execute(false, event)} className="bootstrap-form" autoComplete="off">
              <h2>3. Create the initial Owner</h2>
              <p>Review the plan first. Creation is refused if an Owner, unexpected data, or a conflicting index exists.</p>
              <label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={64} autoComplete="off" /></label>
              <label>Display name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} required maxLength={120} autoComplete="off" /></label>
              <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} autoComplete="off" /></label>
              <label>
                Temporary password
                <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={24} maxLength={200} autoComplete="new-password" />
              </label>
              <label>
                Confirm temporary password
                <input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required minLength={24} maxLength={200} autoComplete="new-password" />
              </label>
              <label>
                Fresh six-digit authenticator code
                <input
                  value={executeMfaCode}
                  onChange={(event) => setExecuteMfaCode(event.target.value)}
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
              <button type="submit" disabled={busy || !plan.canInitialize}>Create Owner</button>
            </form>
          )}
          {!execution && <p className="muted">Owner creation is disabled. This console is read-only.</p>}
        </>
      )}
    </div>
  );
}
