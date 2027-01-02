"use client";

import { useState, type FormEvent } from "react";

type IndexSummary = {
  name: string;
  key: Record<string, unknown>;
  [option: string]: unknown;
};

type IndexIssue = {
  collection: string;
  name: string;
  kind: "existing" | "missing" | "conflicting" | "unexpected" | "preserved";
  reason: string;
  expected?: IndexSummary;
  actual?: IndexSummary;
};

type RunSummary = {
  id: string;
  status: "prepared" | "running" | "completed" | "failed";
  username: string;
  planDigest: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
};

type InitializationSummary = {
  id: string;
  status: "prepared" | "running" | "completed" | "failed";
  originalPlanDigest: string | null;
  verifiedSchemaDigest: string | null;
  verifiedPlanDigest: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
};

type Plan = {
  readOnly: true;
  target: { database: string };
  generatedAt: string;
  catalogDigest: string;
  planDigest: string;
  schemaDigest: string;
  canInitialize: boolean;
  canCreateOwner: boolean;
  schemaBlockingReasons: string[];
  ownerBlockingReasons: string[];
  expectedCollections: string[];
  actualCollections: string[];
  preservedCollections: string[];
  internalCollections: string[];
  internalDocumentCounts: Record<string, number>;
  missingCollections: string[];
  unexpectedCollections: { name: string; documentCount: number }[];
  documentCounts: Record<string, number>;
  transactionSupport: { supported: boolean; status: string };
  indexes: {
    existing: IndexIssue[];
    missing: IndexIssue[];
    conflicting: IndexIssue[];
    unexpected: IndexIssue[];
    preserved: IndexIssue[];
  };
  owners: {
    activeCount: number;
    activeStatusCount: number;
    inactiveCount: number;
    archivedCount: number;
    totalCount: number;
    accounts: { id: string; username: string; status: string; archived: boolean; mustChangePassword: boolean }[];
  };
  actions: string[];
  blockingReasons: string[];
  run: RunSummary | null;
  initialization: InitializationSummary | null;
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

function indexLabel(issue: IndexIssue): string {
  return `${issue.collection} / ${issue.name}`;
}

function indexComparison(issue: IndexIssue): string {
  return JSON.stringify({ expected: issue.expected ?? null, actual: issue.actual ?? null });
}

function Empty({ children }: { children: string }) {
  return <p className="muted">{children}</p>;
}

export default function BootstrapConsole({ planning, execution }: Props) {
  const [mfaCode, setMfaCode] = useState("");
  const [initializeMfaCode, setInitializeMfaCode] = useState("");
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

  async function initialize(event: FormEvent) {
    event.preventDefault();
    if (!plan) return;
    const initialization = plan.initialization;
    const resume = Boolean(initialization && initialization.status !== "completed");
    if (resume && !initialization?.originalPlanDigest) {
      setError("This initialization run has no valid original plan digest. Manual review is required.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    let completed = false;
    const body = resume
      ? {
          runId: initialization?.id,
          originalPlanDigest: initialization?.originalPlanDigest,
          planDigest: plan.planDigest,
          schemaDigest: plan.schemaDigest,
          catalogDigest: plan.catalogDigest,
          mfaCode: initializeMfaCode,
        }
      : {
          planDigest: plan.planDigest,
          schemaDigest: plan.schemaDigest,
          catalogDigest: plan.catalogDigest,
          mfaCode: initializeMfaCode,
        };
    try {
      const res = await fetch("/api/bootstrap/initialize", {
        method: "POST",
        credentials: "same-origin",
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      const data = await responseJson(res);
      if (!res.ok) throw new Error(errorMessage(data, "Database initialization did not complete."));
      completed = true;
      setNotice("Database initialization completed and passed verification. Review the fresh plan before creating the Owner.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Database initialization did not complete.");
    } finally {
      setInitializeMfaCode("");
      try {
        await loadPlan();
      } catch {
        setNotice(completed
          ? "Initialization completed, but the plan refresh failed. Verify the existing state before continuing."
          : "The result is ambiguous. Refresh the plan and review the initialization run before retrying.");
      }
      setBusy(false);
    }
  }

  async function execute(resume: boolean, event: FormEvent) {
    event.preventDefault();
    if (!plan) return;
    if (resume && !plan.run?.planDigest) {
      setError("This durable run has no valid original plan digest. Manual review is required before recovery.");
      return;
    }
    const initialization = plan.initialization;
    if (
      !initialization || initialization.status !== "completed" ||
      !initialization.verifiedSchemaDigest ||
      plan.schemaDigest !== initialization.verifiedSchemaDigest
    ) {
      setError("Complete and verify database initialization before Owner creation.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    let completed = false;
    const body = resume
      ? {
          runId: plan.run?.id,
          // The original digest binds the durable run; the current digest
          // binds this attempt to the freshly reviewed database state.
          originalPlanDigest: plan.run?.planDigest,
          planDigest: plan.planDigest,
          schemaDigest: initialization.verifiedSchemaDigest,
          initializationId: initialization.id,
          catalogDigest: plan.catalogDigest,
          mfaCode: executeMfaCode,
        }
      : {
          username,
          displayName,
          email,
          password,
          confirmPassword: confirmation,
          planDigest: plan.planDigest,
          schemaDigest: initialization.verifiedSchemaDigest,
          initializationId: initialization.id,
          catalogDigest: plan.catalogDigest,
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
      if (!result.owner || typeof result.owner.id !== "string") {
        throw new Error("The server returned an ambiguous initialization result; review the plan.");
      }
      setOwner(result.owner);
      setNotice("Owner initialization completed. The first login must change the temporary password.");
      completed = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Owner initialization did not complete.");
    } finally {
      // Never leave passwords in component state. Always re-read the durable
      // plan: a lost response may have committed a run or an Owner.
      setPassword("");
      setConfirmation("");
      setExecuteMfaCode("");
      try {
        await loadPlan();
      } catch {
        if (completed) {
          setNotice("Owner initialization completed, but the plan refresh failed. Verify the existing Owner before any retry.");
        } else {
          setNotice("The result is ambiguous. Refresh the plan and review the durable run before retrying.");
        }
      }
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
            <>
              <div className="plan-summary">
                <p><strong>Read-only plan:</strong> {plan.readOnly ? "yes" : "no"}; database <code>{plan.target.database}</code></p>
                <p><strong>Generated:</strong> {plan.generatedAt}</p>
                <p><strong>Catalog digest:</strong> <code>{plan.catalogDigest}</code></p>
                <p><strong>Schema status:</strong> {plan.canInitialize ? "Safe to proceed after review" : "Initialization blocked"}</p>
                <p><strong>Schema digest:</strong> <code>{plan.schemaDigest}</code></p>
                <p><strong>Initialization:</strong> {plan.initialization?.status ?? "not started"}</p>
                {plan.initialization?.verifiedSchemaDigest && <p><strong>Verified schema digest:</strong> <code>{plan.initialization.verifiedSchemaDigest}</code></p>}
                <p><strong>Transactions:</strong> {plan.transactionSupport.supported ? "supported" : `unavailable (${plan.transactionSupport.status})`}</p>
                <p><strong>Missing collections:</strong> {plan.missingCollections.length}</p>
                <p><strong>Missing indexes:</strong> {plan.indexes.missing.length}</p>
                <p><strong>Conflicting indexes:</strong> {plan.indexes.conflicting.length}</p>
                <p><strong>Unexpected collections:</strong> {plan.unexpectedCollections.length}</p>
                <p><strong>Existing Owners:</strong> {plan.owners.totalCount}</p>
                <p><strong>Active Owners:</strong> {plan.owners.activeStatusCount}</p>
                <p><strong>Inactive/non-active Owners:</strong> {plan.owners.inactiveCount}</p>
                <p><strong>Archived Owners:</strong> {plan.owners.archivedCount}</p>
                {plan.blockingReasons.length > 0 && <p><strong>Blocking reasons:</strong> {plan.blockingReasons.join(", ")}</p>}
                {plan.actions.length > 0 && <p><strong>Proposed actions:</strong> {plan.actions.join(", ")}</p>}
                {plan.run && <p><strong>Durable run:</strong> {plan.run.status} ({plan.run.username})</p>}
                {plan.run && <p><strong>Original plan digest:</strong> {plan.run.planDigest ? <code>{plan.run.planDigest}</code> : "unavailable; manual review required"}</p>}
                <p><strong>Current plan digest:</strong> <code>{plan.planDigest}</code></p>
              </div>

              <div className="plan-details">
                <section>
                  <h3>Existing collections</h3>
                  {plan.actualCollections.length === 0 ? <Empty>No application collections exist.</Empty> : (
                    <ul>{plan.actualCollections.map((name) => (
                      <li key={name}>
                        <code>{name}</code>
                        {plan.preservedCollections.includes(name) ? " — preserved; not application schema" : ""}
                      </li>
                    ))}</ul>
                  )}
                </section>
                <section>
                  <h3>Preserved collections</h3>
                  {plan.preservedCollections.length === 0 ? <Empty>None.</Empty> : (
                    <ul>{plan.preservedCollections.map((name) => (
                      <li key={name}>
                        <code>{name}</code> — {plan.documentCounts[name] ?? 0} documents; preserved and not modified.
                      </li>
                    ))}</ul>
                  )}
                  {plan.indexes.preserved.length > 0 && (
                    <ul>{plan.indexes.preserved.map((issue) => <li key={`${issue.collection}/${issue.name}`}>Preserved index: <code>{indexLabel(issue)}</code><pre>{indexComparison(issue)}</pre></li>)}</ul>
                  )}
                </section>
                <section>
                  <h3>Missing collections</h3>
                  {plan.missingCollections.length === 0 ? <Empty>None.</Empty> : (
                    <ul>{plan.missingCollections.map((name) => <li key={name}><code>{name}</code></li>)}</ul>
                  )}
                </section>
                <section>
                  <h3>Existing application indexes</h3>
                  {plan.indexes.existing.length === 0 ? <Empty>No matching catalog indexes.</Empty> : (
                    <ul>{plan.indexes.existing.map((issue) => <li key={`${issue.collection}/${issue.name}`}><code>{indexLabel(issue)}</code><pre>{indexComparison(issue)}</pre></li>)}</ul>
                  )}
                </section>
                <section>
                  <h3>Missing indexes</h3>
                  {plan.indexes.missing.length === 0 ? <Empty>None.</Empty> : (
                    <ul>{plan.indexes.missing.map((issue) => <li key={`${issue.collection}/${issue.name}`}><code>{indexLabel(issue)}</code><pre>{indexComparison(issue)}</pre></li>)}</ul>
                  )}
                </section>
                <section>
                  <h3>Conflicting indexes</h3>
                  {plan.indexes.conflicting.length === 0 ? <Empty>None.</Empty> : (
                    <ul>{plan.indexes.conflicting.map((issue) => (
                      <li key={`${issue.collection}/${issue.name}`}>
                        <code>{indexLabel(issue)}</code> — {issue.reason}
                        <pre>{indexComparison(issue)}</pre>
                      </li>
                    ))}</ul>
                  )}
                </section>
                <section>
                  <h3>Unexpected collections</h3>
                  {plan.unexpectedCollections.length === 0 ? <Empty>None. The preserved test collection is listed separately.</Empty> : (
                    <ul>{plan.unexpectedCollections.map((collection) => (
                      <li key={collection.name}><code>{collection.name}</code> — {collection.documentCount} documents</li>
                    ))}</ul>
                  )}
                </section>
                <section>
                  <h3>Unexpected application indexes</h3>
                  {plan.indexes.unexpected.length === 0 ? <Empty>None.</Empty> : (
                    <ul>{plan.indexes.unexpected.map((issue) => (
                      <li key={`${issue.collection}/${issue.name}`}><code>{indexLabel(issue)}</code> — {issue.reason}<pre>{indexComparison(issue)}</pre></li>
                    ))}</ul>
                  )}
                </section>
                <section>
                  <h3>Document counts</h3>
                  <table>
                    <thead><tr><th>Collection</th><th>Documents</th></tr></thead>
                    <tbody>{Object.entries(plan.documentCounts).map(([name, count]) => (
                      <tr key={name}><td><code>{name}</code>{plan.preservedCollections.includes(name) ? " (preserved)" : ""}</td><td>{count}</td></tr>
                    ))}</tbody>
                  </table>
                  {plan.internalCollections.length > 0 && (
                    <><h4>Bootstrap internal collections (counts only)</h4><ul>{plan.internalCollections.map((name) => (
                      <li key={name}><code>{name}</code> — {plan.internalDocumentCounts[name] ?? 0} documents</li>
                    ))}</ul></>
                  )}
                </section>
                <section>
                  <h3>Owner account details</h3>
                  {plan.owners.accounts.length === 0 ? <Empty>No Owner records, including archived or inactive records.</Empty> : (
                    <ul>{plan.owners.accounts.map((account) => (
                      <li key={account.id}><code>{account.username || account.id}</code> — status: {account.status || "unknown"}; {account.archived ? "archived" : "non-archived"}; password change: {account.mustChangePassword ? "required" : "complete"}</li>
                    ))}</ul>
                  )}
                </section>
              </div>
            </>
          )}

          {execution && plan && (!plan.initialization || plan.initialization.status !== "completed") && (
            <form onSubmit={(event) => void initialize(event)} className="bootstrap-form" autoComplete="off">
              <h3>3. {plan.initialization ? "Resume database initialization" : "Initialize database schema"}</h3>
              <p>
                This stage creates only missing application collections and indexes, preserves existing documents and the exact <code>test</code> collection,
                and verifies the final schema. It does not create an Owner.
              </p>
              {!plan.canInitialize && <p className="form-error">Schema or transaction blockers must be reviewed before initialization.</p>}
              {plan.owners.totalCount > 0 && <p className="form-error">An existing Owner blocks a new initialization run; manual review is required.</p>}
              {plan.initialization && !plan.initialization.originalPlanDigest && <p className="form-error">This initialization run has no valid original digest; recovery is disabled.</p>}
              <label>
                Fresh six-digit authenticator code
                <input
                  value={initializeMfaCode}
                  onChange={(event) => setInitializeMfaCode(event.target.value)}
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
              <button
                type="submit"
                disabled={busy || !plan.canInitialize || plan.owners.totalCount > 0 || Boolean(plan.initialization && !plan.initialization.originalPlanDigest)}
              >
                {plan.initialization ? "Resume initialization" : "Initialize database"}
              </button>
            </form>
          )}
          {execution && plan && plan.initialization?.status === "completed" && (
            <p className="form-notice">Database initialization is complete and verified. Owner creation is a separate step.</p>
          )}
          {execution && plan && plan.initialization?.status === "completed" && plan.run?.status === "completed" && (
            <p className="form-notice">This Owner run is complete. Do not create another Owner.</p>
          )}
          {execution && plan && plan.initialization?.status === "completed" && plan.run && plan.run.status !== "completed" && (
            <form onSubmit={(event) => void execute(true, event)} className="bootstrap-form" autoComplete="off">
              <h3>4. Resume durable Owner run</h3>
              <p>The server retained the recovery state. Enter a fresh MFA code; the password is not requested again. Refresh the plan so the current and original digests are current.</p>
              {!plan.run.planDigest && <p className="form-error">This legacy run has no valid original plan digest. Manual review is required; recovery is disabled.</p>}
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
              <button
                type="submit"
                disabled={busy || !plan.canCreateOwner || !plan.run.planDigest || plan.schemaDigest !== plan.initialization.verifiedSchemaDigest}
              >Resume Owner run</button>
            </form>
          )}
          {execution && plan && plan.initialization?.status === "completed" && !plan.run && plan.owners.totalCount === 0 && (
            <form onSubmit={(event) => void execute(false, event)} className="bootstrap-form" autoComplete="off">
              <h3>4. Create the initial Owner</h3>
              <p>Review the verified plan first. This privately collects one Owner identity and temporary password; no other staff account is created.</p>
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
              <button
                type="submit"
                disabled={busy || !plan.canCreateOwner || plan.schemaDigest !== plan.initialization.verifiedSchemaDigest}
              >Create Owner</button>
            </form>
          )}
          {execution && plan && plan.initialization?.status === "completed" && !plan.run && plan.owners.totalCount > 0 && (
            <p className="form-error">An existing Owner was detected. Do not create another Owner; review the account through the approved procedure.</p>
          )}
          {!execution && <p className="muted">Database initialization and Owner creation are disabled. This console is read-only.</p>}
        </>
      )}
    </div>
  );
}
