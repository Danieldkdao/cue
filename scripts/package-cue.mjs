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
  unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("Use native ARM64 Node on an Apple Silicon Mac.");
}

const root = process.cwd();
const web = join(root, "apps", "web");
const next = join(web, ".next");
const standalone = join(next, "standalone");
const result = join(root, "release-out");
mkdirSync(result, { recursive: true });
const stage = join(mkdtempSync(join(result, "stage-")), "cue-next");

if (!existsSync(join(standalone, "apps", "web", "server.js"))) {
  throw new Error(
    "Missing standalone/apps/web/server.js. Check tracing root and rebuild.",
  );
}

cpSync(standalone, stage, { recursive: true, verbatimSymlinks: true });
const server = join(stage, "apps", "web");
cpSync(join(next, "static"), join(server, ".next", "static"), {
  recursive: true,
});
cpSync(join(web, "public"), join(server, "public"), { recursive: true });
cpSync(join(web, "src", "db", "migrations"), join(server, "migrations"), {
  recursive: true,
});

const localRequire = createRequire(join(web, "package.json"));
const stagedRequire = createRequire(join(server, "server.js"));
const sourceSqlite = dirname(
  localRequire.resolve("better-sqlite3/package.json"),
);
const stagedSqlite = join(server, "node_modules", "better-sqlite3");

if (lstatSync(stagedSqlite, { throwIfNoEntry: false })?.isSymbolicLink()) {
  unlinkSync(stagedSqlite);
}

const nativeDir = join(stagedSqlite, "prebuilds");
mkdirSync(nativeDir, { recursive: true });
cpSync(join(sourceSqlite, "package.json"), join(stagedSqlite, "package.json"));
cpSync(join(sourceSqlite, "lib"), join(stagedSqlite, "lib"), {
  recursive: true,
});
cpSync(join(sourceSqlite, "LICENSE"), join(stagedSqlite, "LICENSE"));
cpSync(
  join(sourceSqlite, "prebuilds", "darwin-arm64.node"),
  join(nativeDir, "darwin-arm64.node"),
);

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
      throw new Error("Synclink escapes the package: " + file);
    }
    if (stat.isDirectory()) audit(file, bundleRoot);
  }
};

audit(stage);

const sqlite = new (stagedRequire("better-sqlite3"))(":memory:");
sqlite.exec("CREATE VIRTUAL TABLE smoke USING fts5(body)");
sqlite.close();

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
    ({ buildPath }) => {
      const bundled = join(dirname(buildPath), "cue-next");
      cpSync(stage, bundled, { recursive: true, verbatimSymlinks: true });
      audit(bundled);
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
