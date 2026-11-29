import { open } from "./.tmp-cdp.mjs";
const page = await open("http://127.0.0.1:5173/");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await page.send("Emulation.setDeviceMetricsOverride", { width: 1900, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(800);
await page.evaluate(`[...document.querySelectorAll("button")].find((el) => el.title.includes("Git 视图")).click()`);
await sleep(1500);
await page.evaluate(`[...document.querySelectorAll(".gv-file")].find((el) => el.textContent.includes("store.ts")).click()`);
await sleep(2500);
const measure = `JSON.stringify({
  pane: document.querySelector(".gv-main").getBoundingClientRect().width,
  scroll: document.querySelector(".gv-scroll").clientWidth,
  linesCls: document.querySelector(".gv-lines").className,
  linesW: Math.round(document.querySelector(".gv-lines").getBoundingClientRect().width),
  halfPair: (() => { const row = document.querySelector(".gv-duo"); const r = row.getBoundingClientRect(); return { rowW: Math.round(r.width), rowLeft: Math.round(r.left), halves: [...row.children].map((el) => { const b = el.getBoundingClientRect(); return { cls: el.className, left: Math.round(b.left), w: Math.round(b.width), sw: el.scrollWidth }; }) }; })(),
  mid: (() => { const row = document.querySelector(".gv-duo"); const h = row.children[1]; return { splitAt: Math.round(h.getBoundingClientRect().left), paneMid: Math.round(document.querySelector(".gv-scroll").getBoundingClientRect().left + document.querySelector(".gv-scroll").clientWidth / 2) }; })(),
  scrollbarX: (() => { const el = document.querySelector(".gv-scroll"); return el.scrollWidth - el.clientWidth; })(),
})`;
console.log(await page.evaluate(measure));
// scroll the left half of the first long row and check the partner follows
console.log(await page.evaluate(`(() => {
  const rows = [...document.querySelectorAll(".gv-duo")];
  const row = rows.find((el) => el.children[0].scrollWidth > el.children[0].clientWidth + 40);
  if (!row) return "no overflowing row";
  const [left, right] = row.children;
  left.scrollLeft = 60;
  left.dispatchEvent(new Event("scroll"));
  return JSON.stringify({ leftScroll: left.scrollLeft, rightScroll: right.scrollLeft, leftMax: left.scrollWidth - left.clientWidth, rightMax: right.scrollWidth - right.clientWidth });
})()`));
// unified still widens
console.log(await page.evaluate(`document.querySelector(".gv-tools .gv-seg button:nth-child(2)").click(), "clicked"`));
await sleep(1200);
console.log(await page.evaluate(`JSON.stringify({ cls: document.querySelector(".gv-lines").className, linesW: Math.round(document.querySelector(".gv-lines").getBoundingClientRect().width), scroll: document.querySelector(".gv-scroll").clientWidth })`));
await page.close();
process.exit(0);
