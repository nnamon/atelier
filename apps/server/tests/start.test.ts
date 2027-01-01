import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAtelierApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { storageProblem } from "../src/db/errors.js";
import { holdDataFolder } from "../src/start.js";

const root = mkdtempSync(join(tmpdir(), "atelier-start-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (name: string) => {
  mkdirSync(join(root, name), { recursive: true });
  return join(root, name);
};

describe("settings", () => {
  it("does not start with less than somebody asked for", () => {
    const cases: Array<[Record<string, string>, string]> = [
      // Without this, a typo here means a server that anybody can use.
      [{ ATELIER_MODE: "prod" }, 'ATELIER_MODE must be local or production, not "prod".'],
      [{ ATELIER_MODE: "production" }, "ATELIER_OWNER_SECRET is required when ATELIER_MODE=production"],
      [{ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "replace-with-long-random-secret" }, "ATELIER_OWNER_SECRET is still set to the example placeholder"],
      [{ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s", ATELIER_API_KEY: "replace-with-agent-key" }, "ATELIER_API_KEY is still set to the example placeholder"],
      [{ ATELIER_SANDBOX_OFFLINE: "maybe" }, "ATELIER_SANDBOX_OFFLINE must be true or false"],
      [{ ATELIER_PORT: "abc" }, 'ATELIER_PORT must be an integer from 0 to 65535, not "abc".'],
      [{ ATELIER_PORT: "4173.5" }, 'ATELIER_PORT must be an integer from 0 to 65535, not "4173.5".'],
      [{ ATELIER_PORT: "65536", PORT: "80" }, 'ATELIER_PORT must be an integer from 0 to 65535, not "65536".'],
      [{ ATELIER_PUBLIC_URL: "atelier.test:4173" }, "ATELIER_PUBLIC_URL must start with http:// or https://"],
      [{ ATELIER_PUBLIC_URL: "https://atelier.test/tools/" }, "ATELIER_PUBLIC_URL must be an origin URL without a path"],
      [{ ATELIER_ALLOWED_ORIGINS: "http://a.test, b.test:4173" }, 'must start with http:// or https://, not "b.test:4173".'],
      [{ ATELIER_ALLOWED_CDNS: `https://esm.sh "https://b.test"` }, 'must be space-separated CSP origins or schemes (e.g. https://esm.sh), not ""https://b.test"".'],
      [{ ATELIER_T3_DISPATCH_URL: "bridge.test/hook" }, "ATELIER_T3_DISPATCH_URL must start with http:// or https://"],
      [{ ATELIER_MAX_ASSET_BYTES: "200MB" }, "ATELIER_MAX_ASSET_BYTES must be a positive integer in bytes"],
      [{ ATELIER_MAX_ASSET_BYTES: "Infinity" }, "ATELIER_MAX_ASSET_BYTES must be a positive integer in bytes"],
      [{ ATELIER_MAX_ASSET_BYTES: "1000.5" }, "ATELIER_MAX_ASSET_BYTES must be a positive integer in bytes"],
      [{ ATELIER_BACKUP_INTERVAL_MINUTES: "0" }, "ATELIER_BACKUP_INTERVAL_MINUTES must be an integer from 1 to 10080"],
      [{ ATELIER_BACKUP_INTERVAL_MINUTES: "1.5" }, "ATELIER_BACKUP_INTERVAL_MINUTES must be an integer from 1 to 10080"],
    ];
    for (const [env, message] of cases) expect(() => loadConfig(env)).toThrow(message);
    for (const PORT of ["abc", "4173.5", "Infinity", "-1"]) {
      expect(() => loadConfig({ PORT })).toThrow(new RegExp(`^PORT must be an integer from 0 to 65535, not "${PORT}"\\.$`));
    }
  });

  it("accepts the example secrets in local mode, which doesn't use them", () => {
    expect(loadConfig({ ATELIER_OWNER_SECRET: "replace-with-long-random-secret", ATELIER_API_KEY: "replace-with-agent-key" }).mode).toBe("local");
  });

  it("understands the usual ways to write them", () => {
    const secret = { ATELIER_OWNER_SECRET: "s" };
    for (const env of [{ PORT: "8080" }, { ATELIER_PORT: "", PORT: " 8080 " }, { ATELIER_PORT: "8080", PORT: "abc" }]) expect(loadConfig(env).port).toBe(8080);
    expect(loadConfig({ ATELIER_MODE: " Production ", ...secret }).mode).toBe("production");
    expect(loadConfig({ ATELIER_MODE: "" }).mode).toBe("local");
    for (const yes of ["true", "TRUE", "1", "yes", "on"]) expect(loadConfig({ ATELIER_SANDBOX_OFFLINE: yes }).sandboxOffline).toBe(true);
    for (const no of ["", "false", "0", "no", "Off"]) expect(loadConfig({ ATELIER_SANDBOX_OFFLINE: no }).sandboxOffline).toBe(false);
    for (const url of ["http://Atelier.test/", " http://atelier.test:80 "]) {
      expect(loadConfig({ ATELIER_PUBLIC_URL: url }).publicUrl).toBe("http://atelier.test");
    }
    const { allowedOrigins } = loadConfig({ ATELIER_MODE: "production", ATELIER_ALLOWED_ORIGINS: "http://a.test:4173/,https://b.test/x http://c.test", ...secret });
    expect(allowedOrigins).toEqual(["http://localhost:4173", "http://a.test:4173", "https://b.test", "http://c.test"]);
    for (const sites of ["https://esm.sh https://b.test/npm/", "esm.sh, b.test/npm/", "https://esm.sh; b.test/npm/"]) {
      expect(loadConfig({ ATELIER_ALLOWED_CDNS: sites }).allowedCdns).toEqual(["https://esm.sh", "https://b.test/npm/"]);
    }
    for (const source of ["*", "https:", "http:", "wss:", "https://*.b.test", "http://[::1]:8080", "http://localhost:8080"]) {
      expect(loadConfig({ ATELIER_ALLOWED_CDNS: source }).allowedCdns).toEqual([source]);
    }
    for (const host of ["localhost:8080", "*.b.test", "[::1]:8080", "data:8080"]) {
      expect(loadConfig({ ATELIER_ALLOWED_CDNS: host }).allowedCdns).toEqual([`https://${host}`]);
    }
  });
});

describe("addresses", () => {
  const env = {
    ATELIER_PUBLIC_URL: "https://atelier.example.com",
    ATELIER_ALLOWED_ORIGINS: "http://home.example.com:4173",
    ATELIER_WEB_DIST_DIR: folder("dist"),
  };
  writeFileSync(join(root, "dist/index.html"), "<html><head></head></html>");

  it("turns down a website that has its own name lead here, unless people have to sign in", async () => {
    const statuses = async (mode: Record<string, string>, hosts: string[]) => {
      const server = createAtelierApp(loadConfig({ ...env, ...mode, ATELIER_DATA_DIR: folder("names") }));
      const answers = await Promise.all(hosts.map((host) => server.app.request("/api/artifacts", { headers: { host } })));
      server.close();
      return answers.map((answer, i) => `${hosts[i]} ${answer.status}`);
    };
    const own = ["localhost:4173", "127.0.0.1", "192.168.0.7:4173", "[fe80::1]:4173", "studio", "Studio.local:4173", "studio.local."];
    own.push("studio.tail1.ts.net", "host.docker.internal:4173", "atelier.example.com", "home.example.com:8080");
    const others = ["evil.example:4173", "atelier.example.com.evil.example", "local.evil.example", "evil-ts.net", "127.0.0.1.evil.example", "evil.example/.local"];
    expect(await statuses({}, [...own, ...others])).toEqual([...own.map((host) => `${host} 200`), ...others.map((host) => `${host} 403`)]);
    expect(await statuses({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s" }, others)).toEqual(others.map((host) => `${host} 401`));
  });

  it("says which ones are its own, to visitors from the internet only the public one", async () => {
    const known = async (mode: Record<string, string>) => {
      const { app, repo, close } = createAtelierApp(loadConfig({ ...env, ...mode, ATELIER_DATA_DIR: folder("known") }));
      if (!repo.findArtifactRow("page")) await app.request("/api/artifacts", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer s" }, body: JSON.stringify({ title: "Page", slug: "page", kind: "html", content: "<p>", visibility: "public" }) });
      const html = await (await app.request("/s/page")).text();
      const sandbox = (await (await app.request("/api/public/artifacts/page/sandbox")).json()) as { html: string };
      const copy = await (await app.request("/api/public/artifacts/page/export/html")).text();
      close();
      const listed = (text: string) => JSON.parse(/"addresses":(\[.*?\])/.exec(text)![1]!) as string[];
      expect(listed(copy)).toEqual([]);
      expect(listed(sandbox.html).join(" ")).toBe(/name="atelier-addresses" content="(.*?)"/.exec(html)![1]!);
      return listed(sandbox.html);
    };
    expect(await known({})).toEqual(["https://atelier.example.com", "http://localhost:4173", "http://127.0.0.1:4173", "http://home.example.com:4173"]);
    expect(await known({ ATELIER_MODE: "production", ATELIER_OWNER_SECRET: "s" })).toEqual(["https://atelier.example.com"]);
  });
});

describe("starting", () => {
  const run = (env: Record<string, string>) =>
    Bun.spawn([process.execPath, "run", join(import.meta.dir, "../src/index.ts")], {
      env: { ...process.env, ATELIER_MODE: "local", ATELIER_BACKUP_DIR: "", ATELIER_PORT: "0", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
  /** The address of a server, once it is there. */
  const started = async (server: ReturnType<typeof run>) => {
    const { value } = await server.stdout.getReader().read();
    const line = new TextDecoder().decode(value);
    expect(line).toContain("listening on");
    return /http:\S+/.exec(line)![0];
  };

  it("says in one line why it can't", async () => {
    const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    writeFileSync(join(root, "a-file"), "");
    writeFileSync(join(folder("damaged"), "atelier.db"), "This is not a database.".repeat(500));
    const cases: Array<[Record<string, string>, string]> = [
      [{ ATELIER_DATA_DIR: join(root, "a-file") }, "a-file is not a directory."],
      [{ ATELIER_DATA_DIR: folder("damaged") }, `atelier.db is corrupt. See "Backups" in README.md to restore a snapshot.`],
      [{ ATELIER_DATA_DIR: folder("port"), ATELIER_PORT: String(taken.port) }, `Port ${taken.port} on 127.0.0.1 is already in use. Set ATELIER_PORT to use a different port.`],
    ];
    const outcomes = await Promise.all(
      cases.map(async ([env]) => {
        const server = run(env);
        return { code: await server.exited, output: await new Response(server.stderr).text() };
      })
    );
    taken.stop();
    cases.forEach(([, message], i) => {
      expect(outcomes[i]).toEqual({ code: 1, output: expect.stringMatching(/^\[atelier\] could not start: .*\n$/) });
      expect(outcomes[i]!.output).toContain(message);
    });
  });

  it("keeps a second Atelier off the data folder until the first one is gone, however it goes", async () => {
    const dir = folder("shared");
    const server = run({ ATELIER_DATA_DIR: dir });
    await started(server);
    expect(() => holdDataFolder(dir, 0)).toThrow(`Another Atelier instance is already using ${dir}`);
    server.kill("SIGKILL");
    await server.exited;
    const release = holdDataFolder(dir);
    expect(() => holdDataFolder(dir, 0)).toThrow();
    release();
    holdDataFolder(dir, 0)();
  });

  it("does so where file locks don't work, as in folders that Docker Desktop shares", async () => {
    const dir = folder("lockless");
    const files = () => readdirSync(dir).filter((name) => /^atelier\.(running|question)$/.test(name));
    const server = run({ ATELIER_DATA_DIR: dir });
    await started(server);
    // With a lock of its own, the second one can't see that the first one has one too.
    const unlock = () => rmSync(join(dir, "atelier.lock"));
    unlock();
    const asked = performance.now();
    expect(() => holdDataFolder(dir, 0)).toThrow(`Another Atelier instance is already using ${dir}`);
    expect(performance.now() - asked).toBeLessThan(2500);
    expect(files()).toEqual(["atelier.running"]);

    server.kill("SIGKILL");
    await server.exited;
    unlock();
    holdDataFolder(dir, 0)();
    expect(files()).toEqual([]);

    const next = run({ ATELIER_DATA_DIR: dir });
    await started(next);
    next.kill("SIGTERM");
    await next.exited;
    expect(files()).toEqual([]);
  }, 20_000);

  it("lets only one of two in that start at the same time after a crash", async () => {
    const dir = folder("both");
    writeFileSync(join(dir, "atelier.running"), "gone 1");
    const hold = `
      import { rmSync } from "node:fs";
      import { holdDataFolder } from ${JSON.stringify(join(import.meta.dir, "../src/start.ts"))};
      rmSync(${JSON.stringify(join(dir, "atelier.lock"))}, { force: true });
      try { holdDataFolder(${JSON.stringify(dir)}, 200); console.log("in"); setTimeout(() => {}, 4000); } catch { console.log("out"); }`;
    const starts = [0, 1, 2].map(() => Bun.spawn([process.execPath, "-e", hold], { stdout: "pipe" }));
    const outcomes = await Promise.all(starts.map((start) => new Response(start.stdout).text()));
    expect(outcomes.map((text) => text.trim()).sort()).toEqual(["in", "out", "out"]);
  }, 20_000);

  it("lets no website listen in under a name of its own", async () => {
    const server = run({ ATELIER_DATA_DIR: folder("sockets") });
    const port = Number(new URL(await started(server)).port);
    const answerTo = (host: string) =>
      new Promise<string>((resolve) => {
        const upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==";
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(`GET /ws/workspace HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://${host}\r\n${upgrade}\r\n\r\n`);
        });
        socket.once("data", (data) => {
          socket.destroy();
          resolve(String(data).slice(0, 12));
        });
      });
    expect([await answerTo("studio.local:4173"), await answerTo("evil.example:4173")]).toEqual(["HTTP/1.1 101", "HTTP/1.1 403"]);
    server.kill();
    await server.exited;
  });

  it("answers the agents that wait before it stops", async () => {
    const server = run({ ATELIER_DATA_DIR: folder("waiting") });
    const url = `${await started(server)}/api/artifacts`;
    const headers = { "content-type": "application/json" };
    await fetch(url, { method: "POST", headers, body: JSON.stringify({ title: "Notes", slug: "notes", content: "One" }) });
    // This much has arrived once it waits.
    const answers = await Promise.all([1, 2, 3].map(() => fetch(`${url}/notes/wait`)));
    server.kill();
    for (const answer of answers) expect(await answer.json()).toMatchObject({ timedOut: true, slug: "notes", events: [] });
    expect(await server.exited).toBe(0);
  });

  it("leaves what it needs to start on a full disk", () => {
    const dir = folder("full");
    createAtelierApp(loadConfig({ ATELIER_DATA_DIR: dir })).close();
    // SQLite makes these when they are missing, and there would be no room for them.
    for (const suffix of ["-wal", "-shm"]) expect(existsSync(join(dir, `atelier.db${suffix}`))).toBe(true);
    expect(storageProblem({ code: "SQLITE_IOERR_SHMSIZE" })).toBe("disk full");
  });
});
