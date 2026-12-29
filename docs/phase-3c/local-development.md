# Run the disposable portal integration

Use the backend checkout and a separate temporary frontend tree. Use the current checkout, reconstructed from the preserved layers at `9f9120d8bfd19fb9a727acff86be75f0dd1e44a0`, plus the launch changes. `146dbdc3846375bb3b513ab6ebf2265b29b07e0a` identifies the historical verification only. Extract frontend `LowkeyBoss/staff-portal-dev-v1` at `17b80b96a7df3da76c0e03c99d4c3ae2027c129a` into `$F`. From the backend root, replay the pinned patches **once** into that clean frontend:

```sh
sha256sum -c handoff/phase-3b/evidence/parity/patches.sha256
while read -r digest patch; do
  (cd "$F" && git apply --check --whitespace=error-all "$OLDPWD/$patch" && git apply --whitespace=error-all "$OLDPWD/$patch") || exit 1
done < handoff/phase-3b/evidence/parity/patches.sha256
```

Use Node 22, npm, OpenSSL, an absolute local mongod executable and matching version, Chromium, Playwright Core, NSS `certutil`, and PostgreSQL's `initdb`, `pg_ctl`, and native libraries. Install locked dependencies into **both** checkouts (`npm ci --ignore-scripts`). Do not copy `.env.example`, read a deployed environment, or use real credentials. Neither tree may contain other `.env*` files. Use a clean shell with only local tool paths; for example enter `env -i PATH="$PATH" HOME="$(mktemp -d)" bash --noprofile --norc`, then set the following there:

```sh
export F=/absolute/path/to/disposable/frontend
export PHASE3C_HOME=$(mktemp -d) # private; retain only until evidence is recorded
export TMPDIR="$PHASE3C_HOME" NEXT_TELEMETRY_DISABLED=1
export MONGOMS_SYSTEM_BINARY=/absolute/path/to/mongod MONGOMS_VERSION=6.0.5 MONGOMS_RUNTIME_DOWNLOAD=false
export CHROMIUM_PATH=/absolute/path/to/chromium PGBIN=/absolute/path/to/postgres/bin
export NODE_PATH=/absolute/path/to/test-tools/node_modules # playwright-core
node scripts/phase-3c/frontend-workflows.mjs "$F" # local dashboard, template and CI overlay after the five patches
# Now apply the gateway and checksum-gated replacements per handoff/launch/README.md.
node scripts/phase-3c/local.mjs preflight --frontend "$F"
node --test scripts/phase-3c/local.test.mjs
node scripts/phase-3c/local.mjs build --frontend "$F"
node scripts/phase-3c/local.mjs start --frontend "$F"
```

Keep `start` in the foreground. In a second identically isolated shell with the **same control directory**:

```sh
node scripts/phase-3c/verify.mjs readiness &&
node scripts/phase-3c/verify.mjs contracts &&
node scripts/phase-3c/verify.mjs five-ranks &&
node scripts/phase-3c/verify.mjs failures-and-restart
node scripts/phase-3c/local.mjs stop
node scripts/phase-3c/verify.mjs regression --frontend "$F"
node scripts/phase-3c/verify.mjs migration-rehearsal
```

The supervisor binds to loopback; this is not a hosted preview. DNS overrides and the TLS trust entry are local to the fixture browser. The private Unix control socket accepts named tests, not arbitrary hosts, commands, or credentials. Browser tests provision five fictional ranks only after readiness. Rerunning the provisioning checks requires a **new** run. `stop` shuts down the owned server children and replica set and removes the per-run fixture and browser trust directory. PostgreSQL uses a private socket only during regression. After all processes exit, discard the operator-created temporary frontend, private control and tool directories; never run a generic database drop. Do not publish raw logs or browser profiles.

Historical exposures and remote workflows are not fixed by local changes. Never dispatch the historical hosted probes. See [verification](../../handoff/phase-3c/verification.md) for evidence, limitations and outstanding owner actions.

## Recovery boundary

`handoff/phase-3c/baseline.json` records both frontend digests (before and after the separate dashboard overlay) and the configuration hashes. To recover 3B independently, extract the base again, replay only the original five patches, and use the accepted backend handoff. Never edit the protected patches. A same-origin test uses the API host as the top-level page origin; the gateway serves frontend pages there but routes `/api/*` only to the backend. The second allowed origin is exact, not a wildcard. This is not a deployable gateway configuration.

In the disposable frontend only, the overlay also disables the two historical hosted probes and two legacy seed commands. Those commands return nonzero without reading credentials or making network requests. The private Phase 3C launcher owns account creation. The original frontend remains recoverable independently.
