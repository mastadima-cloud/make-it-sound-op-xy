const { app, BrowserWindow, clipboard, ipcMain, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");
const { canGrantPermissionCheck, canGrantPermissionRequest } = require("./permissions.cjs");

const bridgePort = 47831;
let mainWindow;
let bridgeProcess;
let bridgeError = "";
let bridgeStartPromise;

function isBridgeReady() {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port: bridgePort, path: "/status", timeout: 800 },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => {
          try {
            resolve(response.statusCode === 200 && JSON.parse(body).ready === true);
          } catch {
            resolve(false);
          }
        });
      },
    );
    request.on("error", () => resolve(false));
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
  });
}

async function startWasapiBridge() {
  if (process.platform !== "win32") throw new Error("The WASAPI capture helper is available only on Windows.");
  if (await isBridgeReady()) return;
  if (bridgeStartPromise) return bridgeStartPromise;

  bridgeStartPromise = (async () => {
    const resourceRoot = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
    const scriptPath = path.join(resourceRoot, "opxy-wasapi-bridge.ps1");
    bridgeError = "";
    bridgeProcess = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { cwd: resourceRoot, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
    );
    const child = bridgeProcess;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      bridgeError = (bridgeError + chunk).slice(-4000);
    });
    child.once("error", (error) => {
      bridgeError = error.message;
      if (bridgeProcess === child) bridgeProcess = undefined;
    });
    child.once("exit", () => {
      if (bridgeProcess === child) bridgeProcess = undefined;
    });

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await isBridgeReady()) return;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    if (bridgeProcess === child) {
      child.kill();
      bridgeProcess = undefined;
    }
    throw new Error(
      bridgeError.trim() ||
      "Could not start the audio helper. Set OP-XY as the Windows default recording device, reconnect it, and try again.",
    );
  })();

  try {
    await bridgeStartPromise;
  } finally {
    bridgeStartPromise = undefined;
  }
}

function stopWasapiBridge() {
  if (bridgeProcess) {
    bridgeProcess.kill();
    bridgeProcess = undefined;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 900,
    minWidth: 720,
    minHeight: 640,
    backgroundColor: "#0a0a0d",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

function configurePermissions() {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(canGrantPermissionRequest(permission, details));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, _origin, details) => (
    canGrantPermissionCheck(permission, details)
  ));
}

ipcMain.handle("opxy:start-wasapi", startWasapiBridge);
ipcMain.handle("opxy:stop-wasapi", stopWasapiBridge);
ipcMain.handle("opxy:copy-text", (_event, text) => {
  if (typeof text !== "string") throw new TypeError("Clipboard content must be text.");
  clipboard.writeText(text);
});

app.whenReady().then(() => {
  configurePermissions();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", stopWasapiBridge);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
