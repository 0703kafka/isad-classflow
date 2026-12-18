# CHANGELOG

> 项目：ClassFlow v1.0 优化（《信息系统分析与设计》期末上机）
> 基线：课程仓库 `DSDH-ar/ISAD` 的 `classflow.js` / `classflow-cloud.js`
> 本文件记录改动文件、改动原因、验证命令与结果。每完成一项改进追加一节。

---

## [0.1.0] A1 名单导入健壮性

### 改动文件
- `classflow.js`（唯一改动文件，新增 181 行、删除 31 行，未引入任何外部依赖）

### 改动原因（对应痛点）
| 痛点 | 原代码位置 | 现象与影响 |
| --- | --- | --- |
| 重复学号被静默丢弃 | `confirmImport()` 中 `if(sid && seen[sid]) return;` | 导入 50 行实际只入 48 行，教师不知道少了谁，考勤记录随之失真 |
| 学号无格式校验 | `confirmImport()` 仅 `trim()` | `abc`、3 位数字都能成为学号，后续与教务数据无法对齐 |
| 专业字段空值无处理 | `confirmImport()` 中 `专业: major` | 导出 JSON 出现空字符串，学情统计按专业分组时产生空组 |
| 导入结果无跳过说明 | `showImportSuccess()` 仅提示成功条数 | 无法区分「全部导入」与「部分被跳过」，缺乏可审计性 |
| 预览只显示前 8 行原文 | `renderPreview()` | 第 8 行之后的问题在导入前完全不可见 |

### 实现方式
1. 新增纯函数 `analyzeRows(parsed, mapping, baseList)`，集中完成行级诊断：重复学号、非法学号（非 8–12 位数字）、专业缺省、学号姓名双空。返回每行 `issues` 与 `skip` 标记及分类统计。
2. **预览与导入共用同一诊断结果**：`renderPreview()` 调用 `paintPreviewRows()` 做高亮，`confirmImport()` 用同一函数决定写入，两处结论必然一致。
3. 预览区新增汇总条「共 N 行 · 可导入 X 行 · 跳过 Y 行（原因）」；问题行自动排在预览内，红色表示跳过、黄色表示自动补值；问题说明带**原始文本行号**（含表头时首行数据为第 2 行）。
4. 专业为空的单元格显示「（未填写）」，写入时统一补 `未填写`。
5. `showImportSuccess()` 增加「成功 N 行 / 跳过 M 行」汇总与可折叠的跳过明细（含行号，最多列 50 条）。
6. 列映射或导入模式（覆盖/追加）变化时实时重算诊断。
7. 将 `analyzeRows`、`isValidSid`、`skipSummary`、`renderPreview` 挂到作者预留的 `window.ClassFlow` 自动化检查接口，供回归脚本调用。

### 验证命令与结果
| 验证 | 命令 | 结果 |
| --- | --- | --- |
| 语法检查 | `node --check classflow.js` | 通过 |
| 云端脚本未受影响 | `node --check classflow-cloud.js` | 通过 |
| 自动化回归 | `node test-roster.js` | 12 条用例全部通过（正常 / 重复 / 非法 / 边界 / 专业缺省 / 空行 / 行号 / 追加去重 / JSON / 无表头 / 文案） |
| 浏览器实测 | Edge 打开 `test-preview.html` | 高亮、行号提示、汇总条渲染正常，控制台无运行错误，见 `preview-a1.png` |

### 行为变更说明（需在文档与演示中保持一致）
- 非法学号行**不再导入**，而是计入跳过并提示行号。此为 A1 要求的行为变更，非缺陷。
- 专业空值统一写为 `未填写`，不再是空字符串。
- 学号为空但姓名存在的行**仍可导入**（沿用 v1.0 的 `—N` 占位逻辑），避免误判正常数据。

### 尚未验证的部分（须补充）
- 真实浏览器中完整走「粘贴 → 确认导入 → 生成 JSON → 上传仓库」全流程的截图尚未采集。
- `showImportSuccess()` 的跳过明细弹层需在真实 modal 环境中复核。

---

## [0.2.0] A4 答题统计增强

### 改动文件
- `classflow.js`（唯一改动文件，仍无新增依赖）
- `test-roster.js` 追加 T13–T18 六条统计与导出用例
- 新增 `test-stats.html` 实测页（云端为本地 mock，不产生任何真实网络写入）

### 改动原因（对应痛点 P4）
| 问题 | 原代码 | 影响 |
| --- | --- | --- |
| 选项数硬编码 | `showStats()` 中 `var counts = [0,0,0,0]`、`if(r.choice >= 0 && r.choice < 4)` | 5 选项题的第 5 项作答被直接丢弃，统计总数偏少且不易察觉 |
| 无正确率 | 只统计各选项人数 | 教师无法当堂判断是否需要重讲 |
| 无导出 | 无 CSV 能力 | 无法留档，也不能支撑过程化考核 |
| 无空状态 | 无作答时仍渲染 0 与空白列表 | 难以区分「还没人答」与「系统故障」 |
| 选项字母越界 | 题目列表用 `"ABCD"[i]` | 第 5 个选项显示为 `undefined` |

### 实现方式
1. 新增纯函数 `summarizeAnswers(rows, optionCount, answerIndex)`：选项数由题目实际选项决定，传 0 时按作答推断；输出人数、占比（保留 1 位小数）、正确率、越界作答计数。
2. 越界 `choice` 单独计入 `invalid`，**不进入占比与正确率分母**，避免脏数据稀释统计口径。
3. 正确率数据来源：发布题目成功时在本机 `localStorage` 缓存答案序号；历史题目在统计页通过下拉设定。**不追加查询 `answer_index` 列**，因为该列受列级权限保护且云端无法区分教师身份，追加查询会让学生端拉题报 42501。
4. 新增 `buildStatsCsv()` 与 `exportStatsCsv()`：CSV 带 UTF-8 BOM，文件名 `答题统计_题<号>_<日期>.csv`，字段含题干、各选项人数与占比、正确率、越界计数。
5. 空状态：无作答时显示说明文案，不渲染表格、不显示导出按钮，不产生 `NaN` / `Infinity`。
6. 撤回题目降级：题目详情不可用时按作答推断选项数，并在界面明示。
7. 附带修复：发布题目的「正确答案」下拉随选项行数自适应（`syncAnswerOptions()`），5 个及以上选项也能选定正确答案；题目列表选项字母改用 `optionLabel()`。

### 验证命令与结果
| 验证 | 命令 / 方式 | 结果 |
| --- | --- | --- |
| 语法检查 | `node --check classflow.js`、`node --check classflow-cloud.js` | 通过 |
| 自动化回归 | `node test-roster.js` | **18 条全部通过**（A1 十二条 + A4 六条） |
| 五选项统计实测 | Edge 打开 `test-stats.html#stats` | A–E 五项齐全，人数 1/2/1/0/2，正确率 33.3%，正确答案行高亮，见 `stats-a4.png` |
| 空状态实测 | Edge 打开 `test-stats.html#empty` | 显示空状态文案，无报错、无 NaN，导出按钮隐藏，见 `stats-empty.png` |
| CSV 编码 | Node 生成 `答题统计_题12_样本.csv` 并读取首字节 | 首三字节 `ef bb bf`，BOM 正确；逗号与引号字段已转义 |

### 测试脚本自身缺陷（已修复，供 D6 缺陷报告引用）
T13、T14、T17 首次运行失败，报错 `Values have same structure but are not reference-equal`。定位为 `vm` 沙箱中的数组与宿主数组原型不同，`assert.deepStrictEqual` 因此判不等，**并非被测逻辑错误**。修复方式是将数组断言改为 `JSON.stringify` 后比较字符串，比较内容不变、判据未放宽。修复后 18 条全通过。

### 行为变更说明
- 无作答时不再显示导出按钮；此前版本的空白列表改为明确空状态。
- 越界作答不再被静默忽略，而是单独计数并展示。
- 正确率只在已设定正确答案时显示，未设定时明示「未设定正确答案」，不做猜测。

### 尚未验证的部分（须补充）
- 导出 CSV 用 Excel 实际打开的人工复核尚未完成（BOM 已字节级验证）。
- 真实云端题目与作答的端到端流程需用教师发放的测试课堂号复核，本项验证只使用本地 mock。
- 375px 移动端的统计表格横向滚动表现未实测（对应 NFR-06）。

---

## [0.2.1] A4 移动端兼容性修复

### 改动文件
- `classflow.js`（`renderStats()`，2 处）

### 改动原因
375px 视口实测发现本次新增的统计表格超出屏幕，「占比」「正确答案」两列被裁切，导出按钮高度不足 40px，不满足 NFR-06。该缺陷由本次改动引入，已记入 D6 的 BUG-03。

### 实现方式
1. 统计表格外层增加 `overflow-x:auto` 滚动容器，窄屏下表格在容器内横向滑动，页面本身不再被撑破。
2. 导出 CSV 按钮增加 `min-height:40px`，满足可点击区域判据。

### 验证命令与结果
| 验证 | 结果 |
| --- | --- |
| `node --check classflow.js` | 通过 |
| `node test-roster.js` | 18 条全部通过 |
| 375×760 视口复测 | 正确率与两个按钮完整可见，截图 `stats-mobile-375.png` 已更新 |
| 1000px 桌面视口复测 | 显示正常，`stats-a4.png` 已同步更新 |

### 附带完成的交付物
- `04-详细设计.md`：ER 图、新增 `cf_classroom` 表 DDL、入仓文件结构与字段规范、两张时序图、界面线框稿与异常状态图、威胁模型与公平性机制。四张 Mermaid 图均经 Edge 实际渲染验证通过。
- `06-测试报告.md`：23 条用例（22 条已执行通过）、4 个真实缺陷报告、5 条回归检查项及其真实执行状态。

---

## [0.3.0] A5 课堂数据入仓（Should，FR-09 / FR-10）

### 改动文件
- `classflow.js`：新增归档函数组与教师端「生成归档」入口
- `test-roster.js`：追加 T19、T20
- 新增 `test-archive.html` 实测页

### 改动原因（对应痛点 P5）
v1.0 的考勤只存 `localStorage`，换设备即丢失；弹幕与答卷停留在云端三表，课后无法形成可审计的课堂记录。本项把当堂过程数据以文本形式纳入仓库管理。

### 实现方式
1. `archivePlan(room)` 统一产出归档清单，界面预览与实际写入共用，目录为 `data/sessions/<课堂号>/<YYYY-MM-DD>/`。
2. `attendance.json` 记录名单与考勤快照，字段沿用名单口径，专业空值保持 `未填写`；`session.json` 记录课堂号、日期、生成时间与人数，**系统未采集的开课 / 结课时间不写入**，避免编造。
3. `writeFileToDir()` 支持子目录逐级创建，复用 v1.0 已有的目录绑定与授权机制；不支持目录写入的浏览器自动降级为逐个下载。
4. **不直连 GitHub API 上传归档**：既有上传接口指向课程生产仓库且需 PAT，存在误写生产数据与凭据泄露两类红线风险。改为本地写入后由使用者 `git add / commit / push`，冲突与版本追溯交给 git。
5. 隐私：归档不含 `answer_index` 与学生个人作答明细，统计 CSV 只含聚合结果。

### 验证命令与结果
| 验证 | 结果 |
| --- | --- |
| `node --check classflow.js` | 通过 |
| `node test-roster.js` | **20 条全部通过**，新增 T19 / T20 覆盖归档路径、考勤字段保留与答案序号不入仓 |
| Edge 打开 `test-archive.html` | 归档弹层渲染正常，文件清单与日期目录正确，无运行错误，见 `archive-a5.png` |

### 尚未验证的部分（须补充）
- 「写入本地目录」需在真实浏览器中由本人授权目录后实测；无头模式不触发目录选择器。
- 归档后的 `git commit / push` 需本人在自建仓库执行，执行后方视为数据真正入仓。

---

## [0.3.1] A4 云端全链路 mock 补测（含两处缺陷修复）

### 改动文件
- `classflow.js`：2 处缺陷修复（`startLiveSync()` 1 行；`showIncomingQuestion()` 2 行）
- 新增 `test-live-mock.html`：真实 `classflow-cloud.js` + 真实 `classflow.js`，仅底层 `WorkBuddyCloud` SDK 替换为带查询构造器的内存 mock
- 新增 `run-live-mock.js`：Node 起静态服务 + Edge 无头 + CDP 驱动真实 UI 并采集断言、截图、CSV
- `06-测试报告.md`：补 §4.5、UI-04 / UI-05、BUG-05 / BUG-06，修正用例计数与回归状态
- `05-实施成果/`：新增 `live-mock-01..05.png`、`云端mock验证输出.txt`、`答题统计_题101_全链路mock.csv` 及两份测试脚本副本

### 改动原因
D6 此前只对 A4 的统计渲染做了只读 mock（`test-stats.html` 直接喂 `fetchAnswers` 结果），未覆盖「发布题目 → 学生作答 → 教师统计 → 导出 CSV」的适配器与界面接力。本次用本地 mock 补齐全链路，过程中暴露两处真实缺陷：

| 编号 | 缺陷 | 根因 | 修复 |
| --- | --- | --- | --- |
| BUG-05 | 同一台设备切换身份后，第 2 名学生收不到当前题，面板停在「等待教师发布题目…」 | `showIncomingQuestion()` 以 `state.live.currentQ` 判重，切身份时未重置 | `startLiveSync()` 中 `state.live.currentQ = 0` |
| BUG-06 | 五选项题学生端第 5 项显示 `undefined. 会议纪要`，提交提示「已提交答案 undefined」 | 学生端模板仍硬编码 `"ABCD"[i]` 与 `"ABCD"[choice]`，第 5 项越界 | 改为 `optionLabel(i)` 生成字母与提示 |

### 实现方式
1. **mock 只换最底层**：`WorkBuddyCloud.createWorkBuddyCloud` 返回 `database.from(table)` 内存查询构造器，支持 `insert().select()`、`select().eq().gt().order().limit()`、`update().eq().select()`，按 `classflow-cloud.js` 现有调用面逐一实现；`classflow-cloud.js` 与 `classflow.js` 均未加测试后门。
2. **权限边界照线上模拟**：任何 `select` 读取 `answer_index` 时返回 `permission denied for column answer_index (SQLSTATE 42501)` 并记违规，防止回归悄悄削弱答案列隔离。
3. **真实 UI 点击**：CDP 逐步点击悬浮条、进入课堂弹窗、发布按钮、学生选项按钮、答题统计、导出 CSV、隐藏弹幕；仅将测试页轮询间隔 2000ms 调为 60ms 加速。
4. **CSV 按原始字节验证**：拦截 `URL.createObjectURL` 的 Blob，以 `arrayBuffer()` 取字节核对 `EF BB BF` 与全文；落盘 `答题统计_题101_全链路mock.csv`。

### 验证命令与结果
| 验证 | 结果 |
| --- | --- |
| `node --check classflow.js` / `node --check classflow-cloud.js` | 通过 |
| `node test-roster.js` | 20 条全部通过（回归未受两处修复影响） |
| `node run-live-mock.js` | 14 步、63 条断言全部通过；`云端mock验证输出.txt`、`live-mock-01..05.png` |

链路覆盖：教师发布 5 选项题（答案 E）→ 空统计（暂无作答、无导出按钮、无 NaN）→ 6 名学生切换身份点选 A/B/C/D/E/E → 统计 1/1/1/1/2、正确率 33.3%、E 高亮 → CSV 逐字节一致 → 学生弹幕入库、教师端隐藏（REG-04）→ 查询日志零读取 `answer_index`。

### 尚未验证的部分（须补充）
- 真实云端（网络、RLS、真实 42501、并发）仍需教师发放测试课堂号实测；SEC-02 与 REG-04 的真实环境状态保持「待测试课堂号」。
- Excel 实际打开 CSV 的人工复核仍待完成。
