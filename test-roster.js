/* ===========================================================
   A1 名单导入健壮性 · 自动化回归脚本
   运行：node test-roster.js
   原理：用最小 DOM 桩在 Node 中加载真实 classflow.js，
         通过作者预留的 window.ClassFlow 接口调用纯函数，
         因此测到的就是浏览器中运行的同一份代码。
   数据：全部学号、姓名均为虚构，不含任何真实个人信息。
   =========================================================== */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const sandbox = {
  console,
  document: {
    addEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} }
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, "classflow.js"), "utf8"), sandbox);
const CF = sandbox.ClassFlow;

let passed = 0, failed = 0;
const lines = [];
function test(id, name, fn) {
  try {
    fn();
    passed++;
    lines.push(`| ${id} | ${name} | 通过 |`);
  } catch (e) {
    failed++;
    lines.push(`| ${id} | ${name} | 失败：${e.message} |`);
  }
}
/* 解析并按表头自动猜测列映射，返回诊断结果 */
function diagOf(text, baseList) {
  const parsed = CF.parseText(text);
  const mapping = CF.guessMapping(parsed);
  return CF.analyzeRows(parsed, mapping, baseList || []);
}

test("T01", "正常 CSV 三行全部可导入", () => {
  const d = diagOf("学号,姓名,专业\n20240001,甲,信息资源管理\n20240002,乙,档案学\n20240003,丙,图书馆学");
  assert.strictEqual(d.stats.ok, 3);
  assert.strictEqual(d.stats.skipped, 0);
});

test("T02", "重复学号：第二次出现的行被跳过", () => {
  const d = diagOf("学号,姓名,专业\n20240001,甲,信管\n20240002,乙,信管\n20240001,丙,信管");
  assert.strictEqual(d.stats.duplicate, 1);
  assert.strictEqual(d.stats.ok, 2);
  assert.strictEqual(d.rows[2].skip, true);
  assert.ok(d.rows[2].issues[0].text.includes("重复"));
});

test("T03", "非法学号：7 位、13 位、含字母均被拦截", () => {
  const d = diagOf("学号,姓名,专业\n1234567,甲,信管\n1234567890123,乙,信管\n2024abcd,丙,信管");
  assert.strictEqual(d.stats.invalidSid, 3);
  assert.strictEqual(d.stats.ok, 0);
});

test("T04", "边界：8 位与 12 位学号属于合法，不应误判", () => {
  const d = diagOf("学号,姓名,专业\n12345678,甲,信管\n123456789012,乙,信管");
  assert.strictEqual(d.stats.invalidSid, 0);
  assert.strictEqual(d.stats.ok, 2);
});

test("T05", "专业为空只标注不跳过", () => {
  const d = diagOf("学号,姓名,专业\n20240001,甲,\n20240002,乙,信管");
  assert.strictEqual(d.stats.majorMissing, 1);
  assert.strictEqual(d.stats.ok, 2);
  assert.strictEqual(d.rows[0].skip, false);
});

test("T06", "学号与姓名均为空的行按空行跳过", () => {
  const d = diagOf("学号,姓名,专业\n20240001,甲,信管\n,,信管");
  assert.strictEqual(d.stats.emptyRow, 1);
  assert.strictEqual(d.stats.ok, 1);
});

test("T07", "含表头时首行数据行号为 2", () => {
  const d = diagOf("学号,姓名,专业\nabc,甲,信管");
  assert.strictEqual(d.rows[0].lineNo, 2);
});

test("T08", "无表头时首行数据行号为 1", () => {
  const parsed = CF.parseText("abc,甲\n20240002,乙");
  const d = CF.analyzeRows(parsed, CF.guessMapping(parsed), []);
  assert.strictEqual(parsed.hasHeader, false);
  assert.strictEqual(d.rows[0].lineNo, 1);
});

test("T09", "追加模式下与已有名单重复的学号被跳过", () => {
  const d = diagOf("学号,姓名,专业\n20240001,甲,信管\n20240002,乙,信管",
    [{ 学号: "20240001", 姓名: "老生" }]);
  assert.strictEqual(d.stats.duplicate, 1);
  assert.strictEqual(d.stats.ok, 1);
});

test("T10", "JSON 输入同样经过校验", () => {
  const d = diagOf(JSON.stringify([
    { 学号: "20240001", 姓名: "甲", 专业: "" },
    { 学号: "bad", 姓名: "乙", 专业: "信管" }
  ]));
  assert.strictEqual(d.stats.majorMissing, 1);
  assert.strictEqual(d.stats.invalidSid, 1);
  assert.strictEqual(d.stats.ok, 1);
});

test("T11", "无表头两列（学号、姓名）可正常导入", () => {
  const d = diagOf("20240001,甲\n20240002,乙");
  assert.strictEqual(d.stats.ok, 2);
});

test("T12", "跳过原因汇总文案可读", () => {
  const d = diagOf("学号,姓名,专业\nabc,甲,信管\n20240001,乙,信管\n20240001,丙,信管");
  const s = CF.skipSummary(d.stats);
  assert.ok(s.includes("学号非法 1 行"));
  assert.ok(s.includes("重复学号 1 行"));
});

test("T13", "A4 两选项题统计正确", () => {
  const s = CF.summarizeAnswers([{choice:0},{choice:1},{choice:1}], 2, 1);
  assert.strictEqual(JSON.stringify(s.counts), "[1,2]");
  assert.strictEqual(s.valid, 3);
  assert.strictEqual(s.percents[1], 66.7);
});

test("T14", "A4 五选项题不丢弃 choice>=4 的作答", () => {
  const s = CF.summarizeAnswers([{choice:0},{choice:3},{choice:4},{choice:4}], 5, 4);
  assert.strictEqual(s.optionCount, 5);
  assert.strictEqual(JSON.stringify(s.counts), "[1,0,0,1,2]");
  assert.strictEqual(s.counts.reduce((a,b)=>a+b,0), 4);
  assert.strictEqual(s.valid, 4);
});

test("T15", "A4 正确率按有效作答计算", () => {
  const s = CF.summarizeAnswers([{choice:1},{choice:1},{choice:0},{choice:2}], 4, 1);
  assert.strictEqual(s.hasKey, true);
  assert.strictEqual(s.correct, 2);
  assert.strictEqual(s.correctRate, 50);
});

test("T16", "A4 导出 CSV 带 BOM 且字段转义正确", () => {
  const rows = [{choice:0},{choice:1}];
  const s = CF.summarizeAnswers(rows, 2, 0);
  const csv = CF.buildStatsCsv(12, {stem:"需求分析,核心产出是什么？"}, ["含,逗号", '含"引号'], s);
  assert.strictEqual(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.includes("选项,选项内容,作答人数,占比(%),是否正确答案"));
  assert.ok(csv.includes('"含,逗号"'));
  assert.ok(csv.includes('"含""引号"'));
  assert.ok(!csv.includes("NaN"));
});

test("T17", "A4 无作答返回空状态且无非法数值", () => {
  const s = CF.summarizeAnswers([], 4, 0);
  assert.strictEqual(s.empty, true);
  assert.strictEqual(s.correctRate, null);
  assert.strictEqual(JSON.stringify(s.percents), "[0,0,0,0]");
  const csv = CF.buildStatsCsv(9, null, [], s);
  assert.ok(!csv.includes("NaN") && !csv.includes("Infinity"));
});

test("T18", "A4 越界作答单独计数，未设答案不算正确率", () => {
  const s = CF.summarizeAnswers([{choice:0},{choice:9},{choice:-1}], 4, null);
  assert.strictEqual(s.valid, 1);
  assert.strictEqual(s.invalid, 2);
  assert.strictEqual(s.hasKey, false);
  assert.strictEqual(s.correctRate, null);
  assert.strictEqual(s.total, 3);
});

test("T19", "A5 归档清单含考勤与场次文件，路径含课堂号与日期", () => {
  const roster = CF.getRoster();
  roster.学生.length = 0;
  roster.学生.push(
    {序号:1, 学号:"20240001", 姓名:"甲", 专业:"信息资源管理", 状态:"正常", 备注:""},
    {序号:2, 学号:"20240002", 姓名:"乙", 专业:"未填写", 状态:"缺勤", 备注:"虚构数据"}
  );
  const plan = CF.archivePlan("ISAD");
  assert.strictEqual(plan.length, 2);
  assert.ok(/^data\/sessions\/ISAD\/\d{4}-\d{2}-\d{2}\/attendance\.json$/.test(plan[0].path));
  const att = JSON.parse(plan[0].text);
  assert.strictEqual(att.学生.length, 2);
  assert.strictEqual(att.学生[1].状态, "缺勤");
  assert.strictEqual(att.学生[1].专业, "未填写");
});

test("T20", "A5 场次元信息完整且不含答案序号", () => {
  const session = JSON.parse(CF.buildSessionJson("ISAD"));
  assert.strictEqual(session.room, "ISAD");
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(session.date));
  assert.strictEqual(session.roster_count, CF.getRoster().学生.length);
  const all = CF.archivePlan("ISAD").map(f => f.text).join("\n");
  assert.ok(!all.includes("answer_index"));
  assert.ok(!CF.sessionDir('A/B:C').includes(":"));
});

console.log("ClassFlow A1 + A4 + A5 自动化回归结果\n");
console.log("| 编号 | 用例 | 结果 |");
console.log("| --- | --- | --- |");
console.log(lines.join("\n"));
console.log(`\n合计 ${passed + failed} 条：通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
