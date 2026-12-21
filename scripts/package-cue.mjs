import { packager } from "@electron/packager";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("Use native ARM64 Node on an Apple Silicon Mac.");
}

const root = process.cwd();
const web = join(root, "apps", "web");
const next = join(web, ".next");
const standalone = join(next, "standalone");
const result = join(root, "release-out");
mkdirSync(result, { recursive: true });
const audit = (dir, bundleRoot = realpathSync(dir) + sep) => {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (
      /^\.env(?:\.|$)|\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm|journal))?$|\.(?:pem|p12|p8|key)$/i.test(
        name,
      )
    ) {
      throw new Error(
        "Refusing to package a database or private file: " + file,
      );
    }
    const stat = lstatSync(file);
    if (
      stat.isSymbolicLink() &&
      (isAbsolute(readlinkSync(file)) ||
        !realpathSync(file).startsWith(bundleRoot))
    ) {
      throw new Error("Symlink escapes the package.");
    }
    if (stat.isDirectory()) audit(file, bundleRoot);
  }
};

const smokeServer = async (server, scratch) => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });

  const child = spawn(process.execPath, [join(server, "server.js")], {
    cwd: server,
    env: {
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      CUE_DESKTOP_DB: join(scratch, "smoke.db"),
      CUE_DESKTOP_MIGRATIONS: join(server, "migrations"),
    },
  });

  let output = "";
  let finished = false;
  const collect = (chunk) => {
    output = (output + chunk.toString()).slice(-4000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  child.on("error", collect);
  const closed = new Promise((resolve) => {
    child.once("close", () => {
      finished = true;
      resolve();
    });
  });

  try {
    const deadline = Date.now() + 15_000;
    while (!finished && Date.now() < deadline) {
      const response = await fetch(
        "http://127.0.0.1:" + port + "/api/snippets",
        { signal: AbortSignal.timeout(2000), redirect: "error" },
      ).catch(() => null);

      if (!response) {
        await delay(150);
        continue;
      }

      if (!response.ok) throw new Error("HTTP " + response.status);
      const body = await response.json();
      if (
        body.error === false &&
        Array.isArray(body.data?.data) &&
        body.data.data.length === 0
      )
        return;
      throw new Error("Expected an empty snippets list.");
    }
    throw new Error("Cue server failed to start.");
  } catch (error) {
    throw new Error(
      "Packaged snippets check failed: " + error.message + "\n" + output,
    );
  } finally {
    if (!finished) child.kill("SIGKILL");
    await closed;
  }
};

const scratch = mkdtempSync(join(tmpdir(), "cue-package-"));
const stage = join(scratch, "cue-next");

try {
  if (!existsSync(join(standalone, "apps", "web", "server.js"))) {
    throw new Error(
      "Missing standalone/apps/web/server.js. Check tracing root and rebuild.",
    );
  }

  cpSync(standalone, stage, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (file) => ![".env", ".env.production"].includes(basename(file)),
  });
  const server = join(stage, "apps", "web");
  cpSync(join(next, "static"), join(server, ".next", "static"), {
    recursive: true,
  });
  cpSync(join(web, "public"), join(server, "public"), { recursive: true });
  cpSync(join(web, "src", "db", "migrations"), join(server, "migrations"), {
    recursive: true,
  });

  const localRequire = createRequire(join(web, "package.json"));
  const sourceSqlite = dirname(
    localRequire.resolve("better-sqlite3/package.json"),
  );
  const modules = join(server, ".next", "node_modules");
  const traced = readdirSync(modules).filter((name) =>
    name.startsWith("better-sqlite3-"),
  );
  if (traced.length === 0)
    throw new Error("No traced better-sqlite3 package found in " + modules);

  const stageRoot = realpathSync(stage) + sep;
  for (const name of traced) {
    const target = realpathSync(join(modules, name));
    if (!target.startsWith(stageRoot)) {
      throw new Error("Traced SQLite package escapes staging: " + target);
    }

    const nativeDir = join(target, "prebuilds");
    mkdirSync(nativeDir, { recursive: true });
    cpSync(
      join(sourceSqlite, "prebuilds", "darwin-arm64.node"),
      join(nativeDir, "darwin-arm64.node"),
    );
  }

  audit(stage);

  const identity = process.env.CUE_SIGN_IDENTITY;
  const electronVersion = JSON.parse(
    readFileSync(
      createRequire(resolve("package.json")).resolve("electron/package.json"),
      "utf8",
    ),
  ).version;
  const paths = await packager({
    dir: join(root, "apps", "desktop"),
    name: "Cue",
    executableName: "Cue",
    icon: join(root, "apps", "desktop", "Cue.icns"),
    appBundleId: "com.danieldkdao.cue",
    platform: "darwin",
    arch: "arm64",
    electronVersion,
    afterCopy: [
      async ({ buildPath }) => {
        const bundled = join(dirname(buildPath), "cue-next");
        cpSync(stage, bundled, { recursive: true, verbatimSymlinks: true });
        audit(bundled);
        await smokeServer(join(bundled, "apps", "web"), scratch);
      },
    ],
    asar: true,
    prune: false,
    out: join(result, identity ? "signed" : "unsigned"),
    overwrite: true,
    ...(identity ? { osxSign: { identity, continueOnError: false } } : {}),
  });
  for (const path of paths) {
    audit(join(path, "Cue.app", "Contents", "Resources", "cue-next"));
  }
  console.log(paths.join("\n"));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
