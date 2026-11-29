// Measure the split diff geometry in a real browser: launch Chrome headless with
// CDP, load the fixture page, evaluate a measurement script, print the result.
import { spawn } from "node:child_process";
import { WebSocket } from "ws";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9333;
const PAGE = "file:///D:/download/pi/webui/.tmp-split.html";

const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  "--user-data-dir=C:/Users/SHUO/AppData/Local/Temp/cdp-split",
  "--no-first-run",
  "--no-default-browser-check",
  "--window-size=1280,900",
  PAGE,
]);
chrome.stderr.on("data", () => {});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function target() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((entry) => entry.type === "page" && entry.url.startsWith("file:"));
      if (page !== undefined) return page.webSocketDebuggerUrl;
    } catch {
      // The port is not up yet.
    }
    await sleep(200);
  }
  throw new Error("no page target");
}

const script = `(() => {
  const lines = document.getElementById("lines");
  const scroll = document.getElementById("scroll");
  const row = lines.querySelector(".gv-duo");
  const halves = [...row.querySelectorAll(".gv-half")];
  const num = (el) => Math.round(el.getBoundingClientRect().width * 100) / 100;
  return JSON.stringify({
    scrollWidth: scroll.clientWidth,
    linesWidth: num(lines),
    rowWidth: num(row),
    halves: halves.map((el) => ({ cls: el.className, left: Math.round(el.getBoundingClientRect().left), width: num(el) })),
    rowScrollWidth: row.scrollWidth,
    linesComputedWidth: getComputedStyle(lines).width,
    halfComputed: halves.map((el) => getComputedStyle(el).flex),
  }, null, 2);
})()`;

const url = await target();
const socket = new WebSocket(url);
await new Promise((resolve) => socket.on("open", resolve));
let id = 0;
function send(method, params) {
  id += 1;
  const messageId = id;
  socket.send(JSON.stringify({ id: messageId, method, params }));
  return new Promise((resolve) => {
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id !== messageId) return;
      socket.off("message", onMessage);
      resolve(message);
    };
    socket.on("message", onMessage);
  });
}

await send("Runtime.enable", {});
await sleep(500);
const result = await send("Runtime.evaluate", { expression: script, returnByValue: true });
console.log(result.result?.result?.value ?? JSON.stringify(result));
socket.close();
chrome.kill();
process.exit(0);