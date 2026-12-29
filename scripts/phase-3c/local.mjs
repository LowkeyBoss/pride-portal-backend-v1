/** Local supervisor. No externally supplied URI, cookie, secret or target hostname. */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, fork, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const file = fileURLToPath(import.meta.url);
export const B = path.resolve(path.dirname(file), "../.."),
  require = createRequire(import.meta.url);
export const clientHost = "portal.pride-frontend.test",
  apiHost = "api.pride-backend.test",
  api = `https://${apiHost}`,
  origin = `https://${clientHost}`;
export const fresh = () => randomBytes(32).toString("base64url") + "a1";
const baseline = JSON.parse(
  fs.readFileSync(path.join(B, "handoff/phase-3c/baseline.json")),
);
const hash = (data) => createHash("sha256").update(data).digest("hex");
export function guard(env = process.env) {
  for (const k of Object.keys(env))
    if (
      env[k] &&
      /^(MONGO(DB|_URI)|TEST_(MONGO|DATABASE)|DATABASE_URL|POSTGRES_URL|PG(HOST|PORT|DATABASE|PASSWORD|USER)|AUTH_SECRET|COOKIE_|CORS_|OWNER_PASSWORD|SEED_OWNER|VERCEL|CLOUDINARY_|DISCORD_|NODE_OPTIONS|DEBUG$)/i.test(
        k,
      )
    )
      throw new Error("Refusing inherited service configuration");
}
export function control() {
  const d = fs.realpathSync(process.env.PHASE3C_HOME);
  const s = fs.statSync(d);
  assert(
    d.startsWith(fs.realpathSync(os.tmpdir()) + "/") || d.startsWith("/tmp/"),
  );
  assert(
    !d.startsWith(B + "/") &&
      s.isDirectory() &&
      s.uid === process.getuid() &&
      (s.mode & 0o077) === 0,
    "Private control directory required",
  );
  return d;
}
export function safeEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: control(),
    TMPDIR: control(),
    NEXT_TELEMETRY_DISABLED: "1",
    ...extra,
  };
}
export function tools() {
  return {
    MONGOMS_SYSTEM_BINARY: fs.realpathSync(process.env.MONGOMS_SYSTEM_BINARY),
    MONGOMS_VERSION: process.env.MONGOMS_VERSION,
    MONGOMS_RUNTIME_DOWNLOAD: "false",
  };
}
export function owned(dir, marker) {
  assert(
    path.dirname(dir) === control() &&
      path.basename(dir).startsWith("run-") &&
      fs.realpathSync(dir) === dir &&
      fs.readFileSync(path.join(dir, "owner"), "utf8") === marker,
    "Not this run",
  );
}
export function preflight(frontend, allowBase = false) {
  guard();
  control();
  const f = fs.realpathSync(frontend);
  assert(!f.startsWith(B + "/") && f !== B);
  for (const p of [f, B])
    assert(
      !fs
        .readdirSync(p)
        .some((n) => n.startsWith(".env") && n !== ".env.example"),
      "Unexpected dotenv file",
    );
  const git = (...args) =>
    execFileSync("git", ["-C", B, ...args], { env: safeEnv(), stdio: "pipe" });
  git("merge-base", "--is-ancestor", baseline.reconstructedBackend, "HEAD");
  git(
    "diff",
    "--exit-code",
    baseline.reconstructedBackend,
    "--",
    "src",
    "package.json",
    "package-lock.json",
    "next.config.ts",
    "handoff/phase-3a",
    "handoff/phase-3b",
  );
  for (const p of baseline.patches)
    assert.equal(hash(fs.readFileSync(path.join(B, p.path))), p.sha256);
  const names = fs
    .readdirSync(f, { withFileTypes: true })
    .filter(
      (e) =>
        e.isFile() &&
        !e.name.startsWith(".") &&
        !["next-env.d.ts", "tsconfig.tsbuildinfo"].includes(e.name),
    )
    .map((e) => e.name);
  function walk(d) {
    for (const e of fs.readdirSync(path.join(f, d), { withFileTypes: true })) {
      const n = d + "/" + e.name;
      if (e.isDirectory()) walk(n);
      else {
        assert(e.isFile());
        names.push(n);
      }
    }
  }
  ["drizzle", "src", "tests"].forEach(walk);
  const sum = createHash("sha256");
  for (const n of names.sort())
    sum.update(n + "\0" + hash(fs.readFileSync(path.join(f, n))) + "\n");
  const digest = sum.digest("hex");
  assert(
    digest === baseline.launchFrontendDigest ||
      (allowBase && [baseline.frontendDigest, baseline.phase3cFrontendDigest].includes(digest)),
    "Frontend differs from reconstructed pin",
  );
  if (!allowBase) {
    for (const [n, expected] of Object.entries(
      baseline.frontendConfiguration,
    )) {
      const full = path.join(f, n);
      assert.equal(fs.realpathSync(full), full);
      assert.equal(
        hash(fs.readFileSync(full)),
        expected,
        `Unexpected frontend config: ${n}`,
      );
    }
    assert.deepEqual(fs.readdirSync(path.join(f, ".github/workflows")).sort(), [
      "backend-contract-probe.yml",
      "browser-verification.yml",
    ]);
  }
  return f;
}
export async function run(bin, args, cwd, env, log) {
  const fd = fs.openSync(log, "w", 0o600);
  try {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", fd, fd] });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, `${path.basename(log)} failed`);
  } finally {
    fs.closeSync(fd);
  }
}
const socket = () => path.join(control(), "control.sock");
export async function command(op) {
  guard();
  const s = net.connect(socket());
  s.setEncoding("utf8");
  await once(s, "connect");
  s.write(op + "\n");
  let text = "";
  for await (const chunk of s) text += chunk;
  assert(text.startsWith("OK "), text.trim());
  console.log(text.trim());
}
async function appChild() {
  assert(process.send);
  const hostname = process.argv[3];
  assert([apiHost, clientHost].includes(hostname));
  const next = createRequire(path.join(process.cwd(), "package.json"))("next");
  const app = next({ dev: false, dir: process.cwd(), hostname, port: 443 });
  await app.prepare();
  const server = http.createServer(app.getRequestHandler());
  server.listen(0, "127.0.0.1", () => process.send(server.address().port));
  process.on("disconnect", () => process.exit());
}
async function supervise(f) {
  const dir = fs.mkdtempSync(path.join(control(), "run-")),
    marker = randomUUID();
  fs.writeFileSync(path.join(dir, "owner"), marker, { mode: 0o600 });
  const name = "phase3c_test_" + randomUUID().replaceAll("-", "");
  const resources = { dir, name, f };
  const children = new Set(),
    servers = [];
  let memory,
    mongo,
    done,
    busy = false,
    ready = false,
    used = false;
  const ended = new Promise((r) => (done = r));
  const stop = () => done();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  async function launch(cwd, host, env) {
    const ch = fork(file, ["app", host], {
      cwd,
      env: safeEnv({ NODE_ENV: "production", ...env }),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    children.add(ch);
    ch.once("exit", () => children.delete(ch));
    const [port] = await Promise.race([
      once(ch, "message"),
      once(ch, "exit").then(() => {
        throw new Error("Local app exited");
      }),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("App startup timeout")),
          45000,
        ).unref(),
      ),
    ]);
    return { port, ch };
  }
  try {
    assert(!fs.existsSync(socket()), "Use a fresh private control directory");
    const key = path.join(dir, "tls.key"),
      cert = path.join(dir, "tls.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-days",
        "1",
        "-subj",
        `/CN=${apiHost}`,
        "-addext",
        `subjectAltName=DNS:${apiHost},DNS:${clientHost}`,
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore", env: safeEnv() },
    );
    const ca = fs.readFileSync(cert);
    const { MongoMemoryReplSet } = require("mongodb-memory-server"),
      { MongoClient } = require("mongodb");
    const pwd = fresh(),
      reader = fresh();
    const data = path.join(dir, "mongo");
    fs.mkdirSync(data);
    memory = await MongoMemoryReplSet.create({
      binary: {
        systemBinary: tools().MONGOMS_SYSTEM_BINARY,
        version: tools().MONGOMS_VERSION,
      },
      instanceOpts: [{ dbPath: data }],
      replSet: {
        count: 1,
        ip: "127.0.0.1",
        storageEngine: "wiredTiger",
        auth: {
          enable: true,
          customRootName: "fixture_bootstrap",
          customRootPwd: fresh(),
          keyfileContent: randomBytes(64).toString("hex"),
          extraUsers: [
            {
              database: name,
              createUser: "portal_runtime",
              pwd,
              roles: ["readWrite"],
            },
            {
              database: name,
              createUser: "probe_reader",
              pwd: reader,
              roles: ["read"],
            },
          ],
        },
      },
    });
    const base = new URL(memory.getUri(name));
    assert.equal(base.hostname, "127.0.0.1");
    assert.equal(base.pathname, "/" + name);
    base.searchParams.set("authSource", name);
    const credentials = (u, p) => {
      const v = new URL(base);
      v.username = u;
      v.password = p;
      return v.href;
    };
    const uri = credentials("portal_runtime", pwd);
    mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
    await mongo.connect();
    const db = mongo.db(name);
    resources.db = db;
    const hello = await db.command({ hello: 1 });
    assert(
      hello.isWritablePrimary &&
        hello.hosts.length === 1 &&
        hello.hosts[0] === base.host,
    );
    for (const [u, p, probe] of [
      ["portal_runtime", fresh(), "ping"],
      ["probe_reader", reader, "create"],
    ]) {
      const c = new MongoClient(credentials(u, p), {
        serverSelectionTimeoutMS: 3000,
      });
      try {
        await assert.rejects(
          async () => {
            await c.connect();
            await c.db(name).command(
              probe === "ping"
                ? { ping: 1 }
                : {
                    createIndexes: "restricted_test",
                    indexes: [{ name: "no", key: { a: 1 } }],
                  },
            );
          },
          (e) => [13, 18].includes(e.code),
        );
      } finally {
        await c.close();
      }
    }
    await assert.rejects(
      mongo.db("phase3c_other").collection("test").findOne({}),
      (e) => e.code === 13,
    );
    const probe = db.collection("readiness");
    await probe.insertOne({ _id: marker });
    const session = mongo.startSession();
    try {
      session.startTransaction();
      await probe.insertOne({ _id: "abort" }, { session });
      assert(await probe.findOne({ _id: "abort" }, { session }));
      await session.abortTransaction();
      assert.equal(await probe.findOne({ _id: "abort" }), null);
    } finally {
      await session.endSession();
    }
    const backendEnv = {
      MONGODB_URI: uri,
      MONGODB_DB: name,
      AUTH_SECRET: fresh(),
      CORS_ORIGINS: [origin, api].join(","),
      COOKIE_SAMESITE: "none",
    };
    let back = await launch(B, apiHost, backendEnv);
    const front = await launch(f, clientHost, { NEXT_PUBLIC_API_URL: api });
    const gateway = https.createServer(
      { key: fs.readFileSync(key), cert: ca },
      (req, res) => {
        const host = req.headers.host;
        if (
          ![apiHost, clientHost].includes(host) ||
          req.socket.remoteAddress !== "127.0.0.1"
        ) {
          res.writeHead(403).end();
          return;
        }
        const backend = req.url.split("?")[0].startsWith("/api/");
        if (backend && host !== apiHost) {
          res.writeHead(404).end();
          return;
        }
        const port = backend ? back?.port : front.port;
        if (!port) {
          res.writeHead(503, { "Cache-Control": "no-store" }).end();
          return;
        }
        const proxy = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: req.url,
            method: req.method,
            headers: {
              ...req.headers,
              host,
              "x-forwarded-proto": "https",
              "x-forwarded-host": host,
            },
          },
          (r) => {
            res.writeHead(r.statusCode, r.headers);
            r.pipe(res);
          },
        );
        proxy.on("error", () => {
          if (!res.headersSent) res.writeHead(503);
          res.end();
        });
        req.pipe(proxy);
      },
    );
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    servers.push(gateway);
    resources.port = gateway.address().port;
    resources.request = (url, headers = {}, method = "GET") =>
      new Promise((resolve, reject) => {
        const r = https.request(
          {
            host: "127.0.0.1",
            port: resources.port,
            servername: apiHost,
            ca,
            path: url,
            method,
            headers: { ...headers, host: apiHost },
          },
          (res) => {
            let body = "";
            res.on("data", (s) => (body += s));
            res.on("end", () =>
              resolve({ status: res.statusCode, headers: res.headers, body }),
            );
          },
        );
        r.on("error", reject);
        r.end();
      });
    resources.readiness = async () => {
      const health = await resources.request("/api/health");
      assert.equal(health.status, 200);
      assert.equal(
        (await resources.request("/api/public/applications")).status,
        200,
      );
      const owner = (await db.collection("staffAccounts").indexes()).find(
        (i) => i.name === "active_owner_uq",
      );
      assert(owner.unique && owner.partialFilterExpression.rank === "owner");
      assert(
        (await db.collection("staffSessions").indexes()).some(
          (i) => i.name === "ttl_purge_at" && i.expireAfterSeconds === 0,
        ),
      );
      ready = true;
    };
    resources.restart = async (fn) => {
      const ch = back.ch;
      back = null;
      const exited = once(ch, "exit");
      ch.disconnect();
      await exited;
      try {
        await fn();
      } finally {
        back = await launch(B, apiHost, backendEnv);
      }
    };
    resources.dbOutage = async () => {
      const proc = memory.servers[0].instanceInfo.instance.mongodProcess;
      assert(proc?.pid);
      assert(proc.kill("SIGSTOP"));
      try {
        assert.equal((await resources.request("/api/health")).status, 503);
      } finally {
        proc.kill("SIGCONT");
      }
      assert.equal((await resources.request("/api/health")).status, 200);
    };
    const { verify } = await import("./verify.mjs");
    const ctl = net.createServer((s) => {
      s.once("error", () => {});
      s.once("data", async (data) => {
        const op = data.toString().trim();
        if (
          ![
            "stop",
            "readiness",
            "contracts",
            "five-ranks",
            "failures-and-restart",
          ].includes(op)
        ) {
          s.end("ERROR unknown command");
          return;
        }
        if (busy) {
          s.end("ERROR verification in progress");
          return;
        }
        busy = true;
        try {
          if (op === "stop") {
            s.end("OK stopped");
            stop();
            return;
          }
          if (op === "readiness") await resources.readiness();
          else if (op === "contracts") {
            assert(ready);
            await verify(op, resources);
          } else if (op === "five-ranks") {
            assert(ready && !used, "Requires verified, unused disposable DB");
            used = true;
            await verify(op, resources);
          } else if (op === "failures-and-restart") {
            assert(resources.browserRestartPassed);
            await resources.dbOutage();
          } else throw new Error("Unknown operation");
          s.end("OK " + op);
        } catch (e) {
          console.error(
            "FAIL",
            op,
            e.name,
            String(e.stack)
              .split("\n")
              .filter((l) => l.includes("/phase-3c/"))
              .map((l) => l.match(/(?:local|verify)\.mjs:\d+/)?.[0])
              .filter(Boolean)
              .slice(0, 2),
          );
          s.end("ERROR " + op);
        } finally {
          busy = false;
        }
      });
    });
    ctl.listen(socket());
    await once(ctl, "listening");
    servers.push(ctl);
    console.log(
      "Ready for readiness checks. TLS loopback port",
      resources.port,
      "DB alias",
      name,
    );
    await ended;
  } finally {
    for (const s of servers) s.close();
    for (const ch of children) if (ch.connected) ch.disconnect();
    await mongo?.close();
    await memory?.stop({ doCleanup: true });
    owned(dir, marker);
    fs.rmSync(dir, { recursive: true });
  }
}
async function cli() {
  const op = process.argv[2];
  if (op === "app") return appChild();
  guard();
  if (op === "stop") return command("stop");
  assert.equal(process.argv[3], "--frontend");
  const f = preflight(process.argv[4]);
  if (op === "preflight")
    return console.log("Pinned sources and local-only configuration passed");
  if (op === "build") {
    for (const [prefix, cwd, extra] of [
      ["b", B, {}],
      ["f", f, { NEXT_PUBLIC_API_URL: api, NEXT_PUBLIC_APP_ENV: "production" }],
    ])
      for (const task of ["lint", "typecheck", "build"]) {
        await run(
          "npm",
          ["run", task],
          cwd,
          safeEnv(extra),
          path.join(control(), prefix + "-" + task + ".log"),
        );
        console.log("PASS", prefix, task);
      }
    return;
  }
  assert.equal(op, "start");
  assert(
    fs.existsSync(path.join(f, ".next/BUILD_ID")) &&
      fs.existsSync(path.join(B, ".next/BUILD_ID")),
  );
  await supervise(f);
}
if (path.resolve(process.argv[1] ?? "") === file)
  cli().catch((e) => {
    console.error(
      "Launcher failed:",
      e.name,
      e.codeName || e.code || "",
      String(e.stack)
        .split("\n")
        .find((l) => l.includes("local.mjs:"))
        ?.match(/local\.mjs:\d+/)?.[0],
    );
    process.exitCode = 1;
  });
