// Tiny CDP driver: launch headless Chrome, open a URL, run JS expressions.
import { spawn } from "node:child_process";
import { WebSocket } from "ws";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = Number(process.env.CDP_PORT ?? 9444);
const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  "--user-data-dir=C:/Users/SHUO/AppData/Local/Temp/cdp-webui",
  "--no-first-run",
  "--no-default-browser-check",
  "--window-size=1600,1000",
  "about:blank",
]);
chrome.stderr.on("data", () => {});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function targetUrl() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((entry) => entry.type === "page");
      if (page !== undefined) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  throw new Error("no page target");
}

export async function open(url) {
  const socket = new WebSocket(await targetUrl());
  await new Promise((resolve) => socket.on("open", resolve));
  let id = 0;
  const pending = new Map();
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    const resolve = pending.get(message.id);
    if (resolve === undefined) return;
    pending.delete(message.id);
    resolve(message);
  });
  const send = (method, params = {}) => {
    id += 1;
    const messageId = id;
    socket.send(JSON.stringify({ id: messageId, method, params }));
    return new Promise((resolve) => pending.set(messageId, resolve));
  };
  const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (reply.result?.exceptionDetails !== undefined) {
      return `EXCEPTION: ${JSON.stringify(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails)}`;
    }
    return reply.result?.result?.value;
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url });
  await sleep(4000);
  return {
    evaluate,
    send,
    async close() {
      socket.close();
      chrome.kill();
    },
  };
}