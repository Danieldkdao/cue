const {
  app,
  BrowserWindow,
  dialog,
  session,
  utilityProcess,
  ipcMain,
  shell,
} = require("electron");
const { randomBytes } = require("node:crypto");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const host = "127.0.0.1";
const port = "43817";
const origin = "http://" + host + ":" + port;
const key = randomBytes(32).toString("hex");
let child;
let window;
let exited = false;
let quitting = false;
let errors = "";

ipcMain.on("cue:open-external-link", (event, href) => {
  const frame = event.senderFrame;
  if (
    !window ||
    !frame ||
    frame.parent !== null ||
    event.sender !== window.webContents ||
    typeof href !== "string"
  )
    return;
  try {
    if (new URL(frame.url).origin !== origin) return;
    const url = new URL(href);
    if (url.origin === origin || url.username || url.password) return;
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    void shell.openExternal(url.href).catch((error) => console.error(error));
  } catch {}
});

const remember = (chunk) => {
  process.stderr.write(chunk);
  errors = (errors + chunk.toString()).slice(-2000);
};

const waitForCue = async () => {
  const url = origin + "/api/snippets";
  const end = Date.now() + 30_000;
  let lastResult = "The server did not answer.";

  while (Date.now() < end && !exited) {
    try {
      const response = await fetch(url, {
        headers: { "x-cue-desktop-key": key },
        redirect: "error",
        signal: AbortSignal.timeout(800),
      });
      lastResult = "Snippets API: HTTP " + response.status;
      if (response.ok) {
        const result = await response.json();
        if (result.error === false) return;
        lastResult += " (unexpected response)";
      }
    } catch (error) {
      lastResult = error.cause?.code ?? error.message;
    }

    await delay(200);
  }

  throw new Error([lastResult, errors].filter(Boolean).join("\n\n"));
};

const start = async () => {
  if (process.arch !== "arm64" || Number(process.versions.napi ?? 0) < 10) {
    throw new Error("This build requires Apple Silicon and Node-API 10.");
  }
  const server = join(process.resourcesPath, "cue-next", "apps", "web");
  child = utilityProcess.fork(join(server, "server.js"), [], {
    cwd: server,
    stdio: "pipe",
    env: {
      HOME: app.getPath("home"),
      TMPDIR: app.getPath("temp"),
      PATH: "/usr/bin:/bin",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      HOSTNAME: host,
      PORT: port,
      CUE_DESKTOP_KEY: key,
      CUE_DESKTOP_DB: join(app.getPath("appData"), "Cue", "cue.db"),
      CUE_DESKTOP_MIGRATIONS: join(server, "migrations"),
    },
  });
  child.stdout?.on("data", remember);
  child.stderr?.on("data", remember);
  child.once("exit", () => {
    exited = true;
    if (window && !quitting) {
      dialog.showErrorBox("Cue stopped", "Quit and reopen Cue to try again.");
      app.quit();
    }
  });

  await waitForCue();

  const rendererSession = session.fromPartition("cue-desktop");

  rendererSession.webRequest.onBeforeRequest((request, callback) => {
    const url = new URL(request.url);
    callback({ cancel: url.origin !== origin && url.protocol !== "data:" });
  });
  rendererSession.webRequest.onBeforeSendHeaders((request, callback) => {
    const headers = request.requestHeaders;
    if (new URL(request.url).origin === origin) {
      headers["X-Cue-Desktop-Key"] = key;
    }
    callback({ requestHeaders: headers });
  });

  window = new BrowserWindow({
    width: 1100,
    height: 780,
    show: false,
    webPreferences: {
      session: rendererSession,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const keepLocal = (event) => {
    if (new URL(event.url).origin !== origin) event.preventDefault();
  };
  window.webContents.on("will-frame-navigate", keepLocal);
  window.webContents.on("will-redirect", keepLocal);
  window.on("closed", () => {
    window = undefined;
  });
  await window.loadURL(origin);
  window.show();
};

app.on("before-quit", () => {
  quitting = true;
  if (child && !exited) child.kill();
});
app.on("window-all-closed", () => app.quit());

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox("Cue could not open", error.message);
      app.quit();
    });
}
