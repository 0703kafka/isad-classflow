/* 云端全链路 mock 自动验证运行器
   用法：node run-live-mock.js
   做三件事：
   1. 起本地静态服务（127.0.0.1 随机端口）托管 isad-classflow 目录下的 test-live-mock.html
   2. 用 Microsoft Edge 无头模式 + CDP 按步骤驱动真实 UI，采集截图、CSV 与断言
   3. 把证据写入 05-实施成果/，并输出通过/失败汇总（失败时退出码 1）
   不访问外网，不写任何真实云端数据。 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn, spawnSync } = require("child_process");

const ROOT = __dirname;
const OUT = path.join(ROOT, "05-实施成果");
const EDGE_CANDIDATES = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png"
};

function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

function startServer(){
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = clean === "/" ? "/test-live-mock.html" : clean;
      const file = path.normalize(path.join(ROOT, rel));
      if(!file.startsWith(ROOT)){ res.writeHead(403); res.end(); return; }
      fs.readFile(file, (err, buf) => {
        if(err){ res.writeHead(404); res.end("not found"); return; }
        res.writeHead(200, {"Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store"});
        res.end(buf);
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function findEdge(){
  for(const p of EDGE_CANDIDATES) if(fs.existsSync(p)) return p;
  throw new Error("未找到 Microsoft Edge，无法运行页面实测");
}

async function launchEdge(profileDir){
  const edge = findEdge();
  const child = spawn(edge, [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profileDir,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--hide-scrollbars",
    "--window-size=1280,900",
    "about:blank"
  ], {stdio: "ignore"});
  const portFile = path.join(profileDir, "DevToolsActivePort");
  let port = 0;
  for(let i = 0; i < 100; i++){
    if(fs.existsSync(portFile)){
      const lines = fs.readFileSync(portFile, "utf8").split(/\r?\n/);
      if(lines[0]) { port = parseInt(lines[0], 10); if(port) break; }
    }
    await sleep(100);
  }
  if(!port) throw new Error("Edge 调试端口未就绪");
  let targets = null;
  for(let i = 0; i < 60; i++){
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/json/list");
      targets = await r.json();
      if(targets.some(t => t.type === "page")) break;
    } catch(e){}
    await sleep(150);
  }
  const page = targets && targets.find(t => t.type === "page");
  if(!page) throw new Error("未找到 Edge 页面调试目标");
  return {child, wsUrl: page.webSocketDebuggerUrl};
}

function connectCDP(wsUrl){
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;
    ws.addEventListener("open", () => resolve({send, close: () => ws.close()}));
    ws.addEventListener("error", (e) => reject(new Error("CDP 连接失败")));
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch(e){ return; }
      if(msg.id && pending.has(msg.id)){
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if(msg.error) p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    });
    function send(method, params){
      return new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, {res, rej});
        ws.send(JSON.stringify({id, method, params: params || {}}));
      });
    }
  });
}

function mdCell(s){
  return String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function stamp(){
  const d = new Date();
  const p = n => ("0" + n).slice(-2);
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

const EXPECTED_CSV_LINES = [
  "题目号,101",
  "题干,需求分析阶段的核心产出是什么？",
  "作答总数,6,有效作答,6,越界作答,0",
  "正确率(%),33.3",
  "",
  "选项,选项内容,作答人数,占比(%),是否正确答案",
  "A,需求规格说明书,1,16.7,",
  "B,项目计划,1,16.7,",
  "C,测试报告,1,16.7,",
  "D,用户手册,1,16.7,",
  "E,会议纪要,2,33.3,是"
];
const EXPECTED_CSV = "\ufeff" + EXPECTED_CSV_LINES.join("\r\n");

async function main(){
  fs.mkdirSync(OUT, {recursive: true});
  const server = await startServer();
  const port = server.address().port;
  const pageUrl = "http://127.0.0.1:" + port + "/test-live-mock.html";
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-live-mock-"));
  let edge, cdp;
  const extraChecks = [];
  const shots = [];
  const t0 = Date.now();

  try {
    edge = await launchEdge(profileDir);
    cdp = await connectCDP(edge.wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {width: 1280, height: 900, deviceScaleFactor: 1, mobile: false});

    async function evaluate(expression){
      const r = await cdp.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
      if(r.exceptionDetails){
        const d = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
        throw new Error("页面执行失败：" + (d || r.exceptionDetails.text));
      }
      return r.result ? r.result.value : undefined;
    }
    async function shot(name){
      const r = await cdp.send("Page.captureScreenshot", {format: "png"});
      const buf = Buffer.from(r.data, "base64");
      const file = path.join(OUT, name);
      fs.writeFileSync(file, buf);
      shots.push({name, bytes: buf.length});
    }
    async function step(expr, label){
      process.stdout.write("→ " + label + " ... ");
      await evaluate(expr);
      console.log("ok");
    }

    await cdp.send("Page.navigate", {url: pageUrl});
    for(let i = 0; i < 120; i++){
      const ready = await evaluate("!!(window.__liveMock && document.readyState === 'complete')");
      if(ready) break;
      if(i === 119) throw new Error("测试页未就绪");
      await sleep(100);
    }
    /* 页面初始化后稍等，让 DOMContentLoaded 中的 initDock / loadFromRepo 静默完成 */
    await sleep(300);

    await step("window.__liveMock.enterTeacher()", "教师登录进入课堂");
    await step("window.__liveMock.publish()", "发布 5 选项题（答案 E）");
    await sleep(120);
    await shot("live-mock-01-teacher-panel.png");

    await step("window.__liveMock.emptyStats()", "无作答时查看统计（空状态）");
    await sleep(80);
    await shot("live-mock-02-empty-stats.png");
    await step("window.__liveMock.emptyStatsBack()", "从空统计返回教师端");

    const studentCount = await evaluate("window.__liveMock.students.length");
    for(let i = 0; i < studentCount; i++){
      const label = await evaluate("window.__liveMock.students[" + i + "].name + ' 作答 ' + 'ABCDE'[window.__liveMock.students[" + i + "].choice]");
      await step("window.__liveMock.answerOne(window.__liveMock.students[" + i + "])()", "学生 " + label);
    }
    await sleep(120);
    await shot("live-mock-03-student-answer.png");

    await step("window.__liveMock.teacherStats()", "教师查看答题统计");
    await sleep(120);
    await shot("live-mock-04-stats.png");

    await step("window.__liveMock.exportCsv()", "导出答题统计 CSV");
    await step("window.__liveMock.hideDanmaku()", "教师端查看并隐藏弹幕");
    await sleep(120);
    await shot("live-mock-05-danmaku-hidden.png");

    await step("window.__liveMock.audit()", "全链路审计");

    const report = await evaluate("window.__liveMock.getReport()");

    /* ---------- Node 侧补充校验（按导出 Blob 原始字节核对） ---------- */
    const csvBytes = Buffer.from(report.csvBytesB64 || "", "base64");
    const expectedBytes = Buffer.from(EXPECTED_CSV, "utf8");
    if(csvBytes.equals(expectedBytes)){
      extraChecks.push({name: "CSV 原始字节与预期逐字节一致（含 BOM 与 CRLF）", pass: true, detail: csvBytes.length + " 字节"});
    } else {
      extraChecks.push({name: "CSV 原始字节与预期逐字节一致（含 BOM 与 CRLF）", pass: false, detail: JSON.stringify(report.csv)});
    }
    extraChecks.push({
      name: "CSV 首 3 字节为 EF BB BF（UTF-8 BOM）",
      pass: csvBytes.slice(0, 3).toString("hex") === "efbbbf",
      detail: csvBytes.slice(0, 3).toString("hex")
    });
    extraChecks.push({
      name: "报告汇总计数自洽（断言数 = 通过 + 失败）",
      pass: report.passed + report.failed === report.assertions.length && report.passed > 0,
      detail: report.passed + " / " + report.assertions.length
    });
    extraChecks.push({
      name: "步骤全部通过",
      pass: report.steps.length > 0 && report.steps.every(s => s.pass),
      detail: report.steps.map(s => s.name + (s.pass ? "✓" : "✗")).join("；")
    });

    /* ---------- 落盘证据 ---------- */
    const csvFile = path.join(OUT, "答题统计_题101_全链路mock.csv");
    fs.writeFileSync(csvFile, csvBytes.length ? csvBytes : Buffer.from(report.csv || "", "utf8"));

    const allAssertions = report.assertions.concat(extraChecks.map(c => ({step: "Node 补充校验", name: c.name, pass: c.pass, detail: c.detail})));
    const failed = allAssertions.filter(a => !a.pass);
    const passed = allAssertions.length - failed.length;

    const lines = [];
    lines.push("云端全链路 mock 验证输出（A4 答题统计 + REG-04 弹幕）");
    lines.push("验证时间：" + stamp());
    lines.push("运行命令：node run-live-mock.js（耗时 " + ((Date.now() - t0) / 1000).toFixed(1) + " 秒）");
    lines.push("页面：test-live-mock.html —— 真实 classflow-cloud.js + 真实 classflow.js，仅 WorkBuddyCloud 底层 SDK 替换为内存 mock");
    lines.push("环境：Microsoft Edge 无头模式 + CDP；视口 1280×900；轮询间隔仅本页设为 60ms（生产 2000ms）");
    lines.push("数据边界：全部为虚构课堂 REG-04-MOCK；未发起任何真实网络请求或写入");
    lines.push("");
    lines.push("一、步骤");
    lines.push("| 步骤 | 结果 | 耗时(ms) |");
    lines.push("| --- | --- | --- |");
    report.steps.forEach(s => lines.push("| " + mdCell(s.name) + " | " + (s.pass ? "通过" : "失败：" + mdCell(s.error)) + " | " + s.ms + " |"));
    lines.push("");
    lines.push("二、断言（共 " + allAssertions.length + " 条，通过 " + passed + "，失败 " + failed.length + "）");
    lines.push("| # | 步骤 | 断言 | 结果 | 细节 |");
    lines.push("| --- | --- | --- | --- | --- |");
    allAssertions.forEach((a, i) => {
      lines.push("| " + (i + 1) + " | " + mdCell(a.step) + " | " + mdCell(a.name) + " | " + (a.pass ? "通过" : "失败") + " | " + mdCell(a.detail) + " |");
    });
    lines.push("");
    lines.push("三、mock 云端调用统计");
    lines.push("- 数据表行数：" + JSON.stringify(report.mock.counts));
    lines.push("- 查询/写入次数（查询构造器 _exec 调用）：" + report.mock.queries.length);
    lines.push("- 写入表分布：" + JSON.stringify(report.mock.queries.reduce((acc, q) => { acc[q.table + ":" + q.action] = (acc[q.table + ":" + q.action] || 0) + 1; return acc; }, {})));
    lines.push("- 安全违规（读取 answer_index / 未知表）：" + report.mock.violations.length);
    lines.push("- 本机答案缓存：" + (report.answerKey || "（空）"));
    lines.push("- 最终身份：" + JSON.stringify(report.identity));
    lines.push("");
    lines.push("四、导出 CSV 全文（" + report.csvName + "）");
    lines.push("```csv");
    lines.push(report.csv.replace(/^\ufeff/, "<BOM>"));
    lines.push("```");
    lines.push("");
    lines.push("五、截图证据");
    shots.forEach(s => lines.push("- " + s.name + "（" + s.bytes + " 字节）"));
    lines.push("");
    lines.push("结论：" + (failed.length === 0 ? "全部通过（" + passed + "/" + allAssertions.length + "）" : "存在失败（通过 " + passed + "，失败 " + failed.length + "：" + failed.map(f => f.name).join("；") + "）"));
    lines.push("说明：本输出证明 UI → classflow.js → classflow-cloud.js → mock SDK 查询构造器 → 内存表的全链路逻辑正确；真实云端课堂号上的 42501 越权实测仍需教师发放测试课堂号后执行。");

    const outTxt = path.join(OUT, "云端mock验证输出.txt");
    fs.writeFileSync(outTxt, lines.join("\r\n") + "\r\n", "utf8");

    /* 同步归档测试脚本与 classflow.js 副本 */
    fs.copyFileSync(path.join(ROOT, "test-live-mock.html"), path.join(OUT, "test-live-mock.html"));
    fs.copyFileSync(path.join(ROOT, "run-live-mock.js"), path.join(OUT, "run-live-mock.js"));
    fs.copyFileSync(path.join(ROOT, "classflow.js"), path.join(OUT, "classflow.js"));

    console.log("");
    console.log("步骤： " + report.steps.filter(s => s.pass).length + "/" + report.steps.length + " 通过");
    console.log("断言： " + passed + "/" + allAssertions.length + " 通过" + (failed.length ? "，失败 " + failed.length : ""));
    failed.forEach(f => console.log("  ✗ [" + f.step + "] " + f.name + " :: " + f.detail));
    console.log("证据：" + path.relative(process.cwd(), outTxt));
    console.log("CSV ：" + path.relative(process.cwd(), csvFile));
    shots.forEach(s => console.log("截图：" + path.relative(process.cwd(), path.join(OUT, s.name)) + " (" + s.bytes + " B)"));
    if(failed.length) process.exitCode = 1;
  } finally {
    try { if(cdp) cdp.close(); } catch(e){}
    if(edge && edge.child && edge.child.pid){
      spawnSync("taskkill", ["/PID", String(edge.child.pid), "/T", "/F"], {stdio: "ignore"});
    }
    try { await sleep(300); fs.rmSync(profileDir, {recursive: true, force: true}); } catch(e){}
    server.close();
  }
}

main().catch(e => {
  console.error("运行失败：" + (e && e.stack || e));
  process.exit(1);
});
