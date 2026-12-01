import { marked } from 'marked';
import type { AppLanguage } from './i18n.js';

type DomGetter = <T extends HTMLElement>(id: string) => T;

type DocsPageDeps = {
  el: DomGetter;
  getLanguage?: () => AppLanguage;
  // Returns whether the current viewer is an admin. When omitted, admin-only pages
  // are shown (used by non-role-aware callers such as tests/tooling).
  isAdmin?: () => boolean;
};

type DocPage = {
  id: string;
  title: string;
  group: string;
  summary: string;
  body: string;
  // Admin-only pages document features that are hidden from regular users
  // (Files, Workflow). They are filtered out of the manual for non-admins.
  adminOnly?: boolean;
};

// User Guide content. Authored in Markdown and rendered with `marked`; content is
// first-party (trusted), so no sanitization step is required. Screenshots live under
// `public/guide/` and are referenced by their served path, e.g. `/guide/captable.png`.
const DOC_PAGES_ZH: DocPage[] = [
  {
    id: 'overview',
    title: '这是什么系统',
    group: '快速上手',
    summary: '一分钟了解系统能做什么',
    body: `# 这是什么系统

Gyre CapTable 是一套用来管理公司股权与员工持股（ESOP）数据的系统。它把来自 Futu、Shareworks、Control Book、历史 Capitalization Summary 等来源的 Excel 表格集中管理，自动完成抽取、清洗、汇总和校验，最后在各业务页面上呈现可核对、可导出的结果。

![登录后默认进入的股权汇总页](/guide/captable.png)
*打开系统后默认进入「股权汇总（CapTable）」页面*

## 你可以用它做什么

- 每月更新一次股权数据，得到最新的股本对账与 Capitalization Summary。
- 查看授予、行权、卖出、取消等 ESOP 明细台账。
- 维护员工主数据、计划汇总与 5% 股东。
- 上传、预览和管理所有来源与产出的 Excel 文件。

## 数据是怎么流动的

1. 在 **文件中心** 上传来源 Excel。
2. 在 **月度更新** 里选择本月要用的文件并运行。
3. 系统自动抽取数据、计算汇总、校验结果，并生成新的 Excel。
4. 授予、行权、计划汇总、5% 股东、CapTable 等页面展示最新结果。

因为每一步都基于文件和运行记录，任何一个数字都能追溯到它来自哪份文件、哪一次运行。`,
  },
  {
    id: 'navigation',
    title: '界面与导航',
    group: '快速上手',
    summary: '认识左侧菜单、顶部栏和页面地址',
    body: `# 界面与导航

系统界面分为三块：左侧菜单、顶部栏和中间的主内容区。

![左侧菜单、顶部栏与用户菜单](/guide/user-menu.png)
*左侧是业务菜单，右上角是使用手册、设置与用户菜单*

## 左侧菜单

左侧菜单是主要入口，从上到下依次是：

- **股权汇总 / 月度更新**：每月更新与最终结果。
- **ESOP 明细**：授予记录、行权记录、卖出记录、取消记录四个明细页。
- **员工管理 / 计划汇总**：员工主数据与按计划的汇总。
- **5% 股东**：按 EDGAR SC13 口径展示持股 5% 以上的股东，其数字由数据管理工作流手工维护。

如果你是管理员，左侧菜单底部还会出现 **Admin Only** 分区（文件中心、工作流、用户管理），普通用户看不到这些入口。

菜单顶部的箭头可以收起 / 展开侧边栏，腾出更多阅读空间。

## 顶部栏

顶部栏右上角有三个入口：**使用手册**（本手册）、**设置**（语言与配色）、**用户头像**（账号与退出登录）。

## 页面地址

每个页面都有独立地址，例如 \`/grant-record\`、\`/files\`、\`/workflow\`，可以直接刷新，也可以把链接分享给同事。`,
  },
  {
    id: 'quickstart',
    title: '快速开始',
    group: '快速上手',
    summary: '五步走完第一次月度更新',
    body: `# 快速开始：走完一次月度更新

如果你是第一次使用，按下面五步就能得到本月的股权汇总结果。

![月度更新页](/guide/monthly.png)
*「月度更新」页按月份管理每一次数据更新*

1. 打开左侧 **月度更新**，点击 **新建月度更新**，选择月份（例如 2026-06）。
2. 在计划列表点 **查看详情**，进入该月的运行页面。
3. 在 **Input Configuration** 里，为 Control Book、Option Plans、Futu 等来源逐项用 **选择** 挑本月文件（需要时可在「选择」弹窗里上传新文件）。
4. 点右上角 **执行**，等待系统跑完抽取、计算与校验。
5. 运行成功后，打开 **股权汇总（CapTable）** 就能看到本月的股本对账与 Capitalization Summary。

如果运行中出现提示（warning），先按提示确认或修正再继续；如果运行失败，页面会给出错误原因，据此调整输入文件后重跑即可。`,
  },
  {
    id: 'monthly-flow',
    title: '月度更新与运行',
    group: '月度主流程',
    summary: '建立月份、配方输入文件与月度常量、运行与回退',
    body: `# 月度更新与运行

**月度更新** 是系统的主线：每个月建立一个计划，配置好本月的输入文件与月度常量，运行后得到最新的股权结果。

## 月度更新列表

进入 **月度更新** 页，顶部四张卡片显示计划总数、已完成、进行中、待处理数量；下面的列表是每个月的计划，可以 **查看详情**、**删除**，或用 **新建月度更新** 建立新的月份。

## 运行页面

点某个月的 **查看详情** 进入运行页面，它分成三部分：

![月度运行的输入配置与执行状态](/guide/monthly-run.png)
*运行页面：上方配置输入文件与月度常量，下方查看执行状态*

- **Input Files**：按来源列出本月的每份文件，**必须** 三项（Control Book Detail、SERIES B Control Book、Gyre Option Plans Summary）缺一不可，其余标记 **可选**（其中带「继承」的由上月自动带入、带「补充」的可留空）。每行用 **选择** 从当月 input 目录挑文件（上传新文件也在弹窗里完成）；Control Book Summary 是特例，从独立的 control_book 目录取上月产出的 base。允许覆盖 Sheet 的来源可以直接选该工作簿里的哪张表，未选时用下面的默认 Sheet。
- **月度常量**：5 个随月份保存的固定数字，新建月份自动继承上个月的值，可随时编辑保存（详见下一节）。
- **执行状态**：点 **执行** 后，这里会实时显示每个步骤的进度、成功或失败，以及产出的文件。

## Input Files（输入文件清单）

按运行页的显示顺序；「文件名参考」是该来源期望的导出命名，**默认 Sheet** 是选择文件后自动带出的工作表（可改）。

| # | 输入源 | 必填 | 用途 | 文件名参考 / 默认 Sheet |
| --- | --- | --- | --- | --- |
| 1 | Control Book Summary | 可选 · 继承 | 完整的 EQ Control Book，作为增量合并的基表；默认带入上月产出，也可换成新的 Cap Table 文件 | 继承上月，无模板 / \`EQ Control Book\` |
| 2 | Control Book Detail | **必须** | 本月 Control Book 明细导出，幂等合并进基表；报告期必须是本月，本月没有新交易也要上传当期导出 | \`Control_Books_Detail_Data_DD.MM.YYYY_HH.mm.xlsx\` / \`27591\` |
| 3 | SERIES B Control Book | **必须** | 本月 Series B 的股东级明细，按 As of Date + Account Number 并入上月累积台账，并用 43105 汇总 sheet 对账；(累计 Shares Issued − 累计 Shares Retired) × 5 得到 Series B Preferred Stock | \`SeriesB_Control_Books_Detail_Data_DD.MM.YYYY_HH.mm.xlsx\` / 明细 sheet |
| 4 | Gyre Option Plans Summary | **必须** | 各计划的 outstanding 与 available 股数，用于 Options Outstanding / Available | \`DD-M-YYYY_HH-mm-ss_MDT_Clone_Of_!Gyre_Option_Plans_Summary_SL.xlsx\` / \`!Option Plans Summary (Post-Gyr…\` |
| 5 | Futu Exercises Summary | 可选 · 继承 | 完整的 Futu BCI Exercises 基表，作为行权增量合并的基表 | 继承上月，无模板 / \`Futu BCI Exercises\` |
| 6 | Futu Exercise Record | 可选 | 富途「员工行权记录」导出，取 **行权汇总数据** sheet（一人一天一行、末行为合计），按 员工号+授予编号+行权日期 幂等合并；同时供「行权记录-FUTU」。不要选「行权明细数据」 | \`Gyre Therapeutics员工行权记录.xlsx\` / \`行权汇总数据\` |
| 7 | FUTU-Cancel & Restore Summary | 可选 · 继承 | 上月完整的取消与恢复基表，默认由上月合并结果自动延续 | 继承上月，无模板 / \`取消与恢复明细\` |
| 8 | FUTU-Cancel & Restore Record | 可选 | 本月「取消与恢复报表」明细，与上月基表合并成**一份**取消与恢复台账；Plan Summary 的 Cancelled 与「取消记录-FUTU」页读的都是这份台账 | \`Gyre Therapeutics取消与恢复报表.xlsx\` / \`取消与恢复明细\` |
| 9 | Shareworks Exercise Record | 可选 · 补充 | Shareworks「Executive Awards OS Only」导出，供「行权记录」页的 Shareworks 视图 | \`DD-M-YYYY_HH-mm-ss_MDT_!GYRE_Exec_Option_OS.xlsx\` / \`Executive Awards OS Only\` |
| 10 | Futu Sold Shares Record | 可选 · 补充 | 富途「出售汇总」导出，生成「卖出记录-FUTU」页的当月快照 | \`Gyre Therapeutics-公司出售记录YYYY-MM-DD-YYYY-MM-DD.xlsx\` / \`出售汇总数据\` |
| 11 | Shareworks Grant Record | 可选 · 补充 | Shareworks「Options OS Detail by Plan」导出，供「授予记录」页的 Shareworks 视图 | \`DD-M-YYYY_HH-mm-ss_MDT_!Cap_Table_-_Options_OS_Detail_by_Plan_(Pers._Summary_OS_only).xlsx\` / \`Personnel Summary (Options OS D\` |
| 12 | Futu Grant Record | 可选 · 补充 | 富途「授予记录」导出，供「授予记录」页的 Futu 视图，并用于刷新员工主数据 | \`Gyre Therapeutics授予数据导出报表YYYYMMDD.xlsx\` / \`授予记录\` |

### 系统自动带入（不在页面上显示）

以下 7 项由系统按上月结果自动绑定，**不需要也不要手工上传**：

- **Previous Capitalization Summary**：上月产出的 Capitalization Summary，只用来校验本月的 Last Month。
- **五份上月快照**（\`*_Base_<yyyy_MM>.xlsx\`）：授予记录 Futu / 授予记录 Shareworks / 行权记录 Futu / 行权记录 Shareworks / 卖出记录，是各记录页「截至当月」链条的基表，由月度运行按月份顺序自动接上。
- 取消记录页不再单独维护快照：它与 Plan Summary 共用第 7 项「FUTU-Cancel & Restore Summary」作为上月基表，合并结果只写一份（\`ledger/cancel-restore/\`）。

## 月度常量

月度常量是每月独立保存、可编辑的 5 个数字，卡片在输入文件下方。**新建月份会自动继承上个月的值**，改了只影响该月（以及之后继承它的月份），改动即时写入数据库。

| 常量 | 默认值 | 说明 |
| --- | --- | --- |
| Options Outstanding - Cullgen | 4,156,815 | Cullgen 已授予且已发行、尚未行权的期权数，作为固定项计入 Total Fully Diluted |
| Options Available - Cullgen | 10,994 | Cullgen 计划池中仍可授予的额度，同样计入 Total Fully Diluted |
| Warrants for Convertible Preferred Stock | 540,666 | 可转换优先股对应的认股权证数，计入 Total Fully Diluted |
| Cullgen Common Stock | 14,450,527 | 与 EQ Control Book 的 \`Agr. & Pl. of Merger\` 行（按 As of Date 截断）对账，不一致直接阻断。合并发生前（2026-05 之前）该值为 **0**，这是合法值 |
| Gyre 2023 China SubPlan Total | 7,815,396 | 与 EQ Control Book 的 \`Equity Inc.Sub-Pl. Futu Network Technology\` 行对账，不一致直接阻断。该行出现前（2024-07 之前）为 **0**，同样合法 |

> 这两个「对账基准」不是算出来的，是业务维护的口径值：系统拿它跟 Control Book 的实际行比对，用来发现漏传或错传的 Control Book。填 0 表示该事件尚未发生，不是「未填写」。

## 运行记录与回退

每次运行都会保留使用的输入文件、产出文件、状态、耗时和错误信息。删除某次月度运行时，系统会清理它的产出，并让该月回到上一份可用的成功结果，方便随时追溯与纠错。`,
  },
  {
    id: 'captable',
    title: '看懂 CapTable',
    group: '月度主流程',
    summary: '股本对账与股权结构汇总',
    body: `# 看懂 CapTable

**股权汇总（CapTable）** 展示某个月的核心结果，是月度更新跑完后最常查看的页面。

![CapTable 页面](/guide/captable.png)
*CapTable：上方是股本对账，下方是股权结构汇总*

## 页面结构

- 顶部的 **月份** 选择器：切换要查看的月份。
- **股本对账（Shares OS Reconciliation）**：对齐上月余额、本月新增和期末余额。
- **股权结构汇总（Capitalization Table Summary View）**：以 fully diluted 口径展示各类股份的数量与占比。

## 更新与导出

股权结构汇总卡片右上角有两个按钮：**Update** 跳转到月度更新流程去重新生成结果；**导出** 把当前汇总导出为 Excel。

页面默认显示所选月份最新一次成功运行的结果；如果该月还没有成功结果，会自动回退到最近一份可用的结果。`,
  },
  {
    id: 'workflow-logic',
    title: '业务工作流与计算逻辑',
    group: '月度主流程',
    summary: '每个业务结果从哪里来、如何计算、何时拦截',
    body: `# 业务工作流与计算逻辑

本页说明业务页面背后的实际工作流。系统先按数据库中的工作流定义读取指定 Excel Sheet，再做字段清洗、合并、聚合和校验，最后把结果写成产品文件供业务页面读取。下面是当前已发布定义的业务口径。

## 一、统一执行规则

1. **选择输入**：按月份为每个 fileRef 指定文件，必要时覆盖 Sheet；必填源缺失会在执行前拦截。
2. **抽取表格**：按固定起始行和列范围读取 Excel，去掉尾部空行，保留业务字段。
3. **清洗与计算**：把空值、Excel 的 --、重复标题行和备注行转成稳定字段；合并任务按业务键匹配 base 与 increment。
4. **校验**：schema 校验检查必需列；SQL assertion 检查月份、上月余额、分母和关键结构。阻断型失败不会生成可用结果，warning 需要在运行页确认后继续。
5. **写出结果**：结果以带 Sheet 名的 Excel 产品文件保存，运行记录保存输入、步骤、产物和错误。

## 二、CapTable 月度汇总（Gyre Cap Table Summary）

### 2.1 Control Book 指标

从 EQ Control Book 读取 Issued & Outstanding、Shares Issued、As of Date、Trans. Type、Comment。月份通过 As of Date 归一为 YYYY-MM。

- **期末余额**：取月份小于等于运行月份、Issued & Outstanding 非空的最后一行。
- **上月余额**：取月份严格小于运行月份的最后一行 Issued & Outstanding。
- **输入月份校验**：最后一行月份必须等于运行月份；否则阻断。
- **BC Subplan 转移量**：Comment 模糊匹配 Omnibus Inc%Pl% / Ominibus Inc%Pl%（容忍空格、标点、大小写差异与两种拼写）的 Shares Issued，按 As of Date 截断到运行月份求和，并按「经济指纹」（As of Date + Process Date + Shares Issued + Issued & Outstanding）去重——同一笔转账在 base 与增量两种导出格式里各出现一次时只算一笔，真正的两笔同股数转账期末余额不同、仍各自计入。命中但拼写非规范的行、以及被合并计算的重复行都会给出 warning 提示而不阻断。
- **Cullgen common stock**：As of Date 不晚于运行月份的 Agr. & Pl. of Merger 行的 Shares Issued 最大值；该月还没有这一行时为 **0**（合并行在 2026-05 才出现）。
- **GYRE 2023 China Subplan 总量**：As of Date 不晚于运行月份的 Equity Inc.Sub-Pl. Futu Network Technology 行的 Shares Issued 最大值；该行出现前（2024-07 之前）为 0。
- **与月度常量的对账**：上面两项与月度常量 cullgen_common_stock、gyre_2023_china_subplan_total 严格比对，不一致即阻断。0 是合法值而不是「未设置」，所以合并发生前的月份把常量填 0 就能通过。

股本对账公式：

    New Shares = EOM Equity Balance OS - Last Month Equity Balance OS
    EOM Balance = EOM Equity Balance OS

### 2.2 Futu 行权与 BCI Shares Held by Futu

先排除空员工编号和标题行 员工编号，再使用成功行权数量：

    Futu Exercised Qty = sum(Exercised Qty)
    BCI Shares Held by Futu = GYRE 2023 China Subplan 总量 - Futu Exercised Qty

这里的 Exercised Qty 是成功行权数量，不是下单数量、扣除/卖出数量或成交数量。
行权数量按 Exercise Date 截断到运行月份（含当月），与 Control Book 的 As of Date 口径一致：底表是「到当日」的累计合并结果时，回算历史月份也不会把以后的月行权算进来。日期为空的行按计入处理；晚于运行月份的行不计入，并在运行页给出 warning 说明排除了多少行、多少股、涉及哪些月份。

### 2.3 Option Plans 指标

Option Plans 子工作流为每个计划生成 key/value：优先 Outstanding Calc.，否则 Options Outstanding，再否则 Available Shares in Pool，都为空时按 0；空计划名、空分类和 0011PLAN_2018 ESPP (Manual Reserve) 排除。

主汇总使用 Awards Outstanding、Shares Remaining For Issuance、Awards Outstanding + Shares Remaining for Issuance 三类 key，直接按计划求和：

    Options Outstanding = sum(Awards Outstanding)
    Options Available = sum(Shares Remaining For Issuance)
    Outstanding + Available = sum(Awards Outstanding + Shares Remaining for Issuance)

> 2026-11 起不再有「用 Transfer Plan 的取消量把 outstanding 挪到 available」这一步：\`2025 转仓至 Futu\` 页面与月度里的 \`2025 BC Subplan Transfer\` 输入已下线，期权数完全以 Option Plans Summary 为准。

### 2.4 Fully Diluted 分母

当前工作流的 fully diluted 分母是：

    Total Fully Diluted = round(
      EOM Equity Balance OS + Options Outstanding
      + Warrants for Convertible Preferred Stock + Series B Preferred Stock
      - BC Subplan Transfer + Options Available
      + Options Outstanding - Cullgen + Options Available - Cullgen,
      0
    )

Warrants、Series B 和 Cullgen 两类 options 来自全局参数；BC Subplan Transfer 当前选择 Control Book 口径。每行 fully diluted 百分比等于该行 Common Shares Equivalent 除以 Total Fully Diluted。

### 2.5 Capitalization Summary 行项目

结果依次包括：Asset Class Summary: EOM；Common Shares OS；Cullgen common stock；BCI Shares Held by Futu；2025 BC Subplan shares transferred to Futu；Warrants for Convertible Preferred Stock；Series B Preferred Stock；Options Outstanding- Gyre；Options Available- Gyre；Options Outstanding- Cullgen；Options Available- Cullgen；Total Fully Diluted Shares Outstand。

其中核心关系是：

    Common Shares OS = EOM - Cullgen common stock
                     - BCI Shares Held by Futu - BC Subplan Transfer
    Options Outstanding- Gyre = Options Outstanding - BC Subplan Transfer
    Total Fully Diluted Shares Outstand = 上述分母

系统还检查上一份 Capitalization Summary 的 Asset Class Summary:EOM 是否等于本次 Control Book 的上月余额；不一致时阻断，避免月份断档或输入源错配。

## 三、Control Book 与 Futu 的增量合并

### EQ Control Book Incremental Merge

base 从 EQ Control Book 第 9 行读取，increment 从指定月份 Sheet 第 10 行读取。只有 Security ID、As of Date、Process Date、Trans. Type、Trans. No.、Broker No.、Shares Issued、Shares Retired 全部匹配时才视为同一交易；文本键 trim 后转大写，数值空值按 0 比较。合并时 increment 的非空字段覆盖 base，increment 为空则保留 base；单边存在的行保留。结果按 As of Date、Process Date 和原始行号排序，写成下月可继续使用的 control_book base。

### Futu Exercises Incremental Merge

increment 只保留行权日期不晚于运行月份的记录，并把 --、空字符串和 null 数量转成 0。base 中有真实 Exercise Order No. 的行保留；没有订单号的 base 行，如果能以 Grant No. + Exercise Date 被 increment 匹配，则由 increment 替换，否则保留。最终用 increment 的非空字段覆盖 base，输出累计 Futu BCI Exercises 文件，避免同一笔行权重复累加。

## 四、ESOP 明细工作流

### 授予记录

Futu 读取 授予记录 Sheet 并输出 Grant_Record_Futu.xlsx。Shareworks 读取 Personnel Summary Sheet，只投影员工编号、计划、授予、归属、行权、取消、outstanding 等字段并输出 Grant_Record_Shareworks.xlsx。页面 Merge 视图只做字段对齐：Futu 行映射成功行权、取消/过期和 outstanding；Shareworks 行使用 Shares Granted、Shares Exercised / Released、Shares Cancelled/Expired、Shares Outstanding。

### 行权记录

Futu 行权表的 --、空值和 null 数量都按 0；页面展示下单数量、成功行权数量、行权成本、扣除/卖出数量和成交数量。Shareworks 行权表作为独立来源输出，不与 Futu 交易行伪合并。

### 卖出记录-FUTU

过滤空工号、空姓名、标题行 工号，并排除姓名以 note: 开头的备注行；有效记录输出 sold_shares.xlsx。

## 五、计划汇总与员工归集

### 计划汇总

Option Plans 子工作流按分类和排序号向前回溯，给统计行找到最近的计划名标签，排除 Granted、Exercised、Repurchased、Cancelled 等统计行，再按计划聚合：

    Granted = sum(value where key = Granted)
    Exercised = sum(value where key = Exercised)
    Cancelled = 取消与恢复报表按「所属计划」汇总的数量（该计划没有报表行时回退源文件的 Cancelled 列）
    Outstanding = sum(value where key = Awards Outstanding)

取消数取自「取消与恢复报表」：按「变更日期」截止到运行月份、排除「已归属到期失效」，按报表里的「所属计划」分组，再把每个分组挂到摘要里对应的计划名上（大小写、\`GYRE\` 前后缀差异会归一）。报表里没有出现的计划（例如 CBIO 2015/2018、Cullgen 等历史计划）保留源文件的取消列，不会被清零。

只保留 Outstanding 不为 0 的计划，输出 Plan_Summary.xlsx。

### 员工归集

Futu 工号 trim 后转大写，姓名 trim，来源标记 futu。Shareworks 排除 Last Name 为 subplan 且计划名或授予名含 subplan 的行；员工编号 trim 后转大写，姓名按 First + Middle + Last 拼接，来源标记 shareworks。两个来源 union 后按 employee_id upsert；冲突时只更新姓名和文件证据，不删除历史员工，也不动人工标签、关联和停用状态。

**什么时候跑**：月度运行的最后一步会调用员工归集（月度用的那两份授予导出就是输入），所以每月跑完月度，员工主数据会跟着刷新；两份授予导出都没配时会自动跳过。员工管理页的 **Update** 仍可单独重跑，输入与月度一致。

## 六、5% 股东

工作流先检查 Capitalization Summary 中存在 Asset Class Summary: EOM 与 Total Fully Diluted Shares Outstand 两个分母：

    Common Stock OS = Asset Class Summary: EOM 行的 Common Shares Equivalent
    Fully Diluted = Total Fully Diluted Shares Outstanding
    % of Class = holder Common Stock / Common Stock OS
    % Fully Diluted = holder Total CSEs / Fully Diluted
    Total >5% = GNI Group Ltd. + Songjiang Ma

GNI Group Ltd. 和 Songjiang Ma 的 Common Stock、Total CSEs 来自全局参数；工作流负责按当前 summary 分母计算比例并输出 Five_Percent_Holders.xlsx。分母缺失或重复时阻断。

## 六·五、审计日志

每一次**写入操作**（POST / PUT / PATCH / DELETE）和每一次**登录 / 退出 / 登录失败**都会持久化到数据库，记录：时间、用户（含角色）、操作（方法 + 路由）、对象类型与 id、结果状态码、耗时、来源 IP、User-Agent，以及脱敏后的请求体与查询参数。

采集由服务端一个统一钩子完成，不依赖每个接口自己记得打点——接口有六十多个而且还在增加，漏一处审计就断了。**读取（GET）不记录**：一次页面刷新会产生十几个 GET，会把真正值得追溯的改动淹掉。

密码、令牌、Cookie 等字段在入库前统一替换为 "***"；上传文件只记文件名与大小，不存内容；超过 4KB 的请求体截断。审计写失败不会影响用户的操作（只进服务器日志），但也绝不会静默丢弃。

页面在「仅管理员」分组下的 **审计日志**，可以按用户、操作、对象类型、结果、日期区间筛选，分页查看，点任意一行展开脱敏后的请求体，并可把当前筛选结果导出 CSV。页面是只读的——能改的日志不叫审计。

## 七、结果如何回到业务页面

- **CapTable**：读取 Capitalization_Table_Summary_View.xlsx 的 Shares OS Reconciliation 和 Capitalization Summary 两个 Sheet。
- **ESOP 明细、计划汇总、5% 股东**：读取各自 output 文件；页面只做展示、筛选、导出和员工关联，不重新改变工作流计算结果。
- **员工管理**：读取员工归集工作流写入的记录，再叠加人工标签、关联和停用状态。
- **回退规则**：当前月份没有成功运行时显示最近一份可用成功结果；失败或等待审批的结果不会覆盖最后一份成功产物。

排查一个数字时，应依次检查运行月份、输入文件与 Sheet、workflow run、中间 assertion/SQL 步骤和输出文件 Sheet，而不是只看页面最终单元格。`,
  },
  {
    id: 'esop-detail',
    title: 'ESOP 明细',
    group: '数据页面',
    summary: '授予 / 行权 / 卖出 / 取消四个台账',
    body: `# ESOP 明细：授予 / 行权 / 卖出 / 取消

**ESOP 明细** 下有四个台账页面，分别展示不同类型的持股数据。它们不是手工录入表，而是由月度流程自动生成的结果页。

![授予记录页](/guide/grant-record.png)
*授予记录：可切换 Futu / Shareworks / Merge 三个视图*

| 页面 | 展示内容 |
| --- | --- |
| 授予记录 | 授予明细，可切换 Futu、Shareworks、Merge（合并对齐）三个视图 |
| 行权记录 | Futu 行权记录 |
| 卖出记录-FUTU | Futu 卖出记录 |
| 取消记录-FUTU | 取消与恢复报表的明细台账 |

## 通用操作

授予、行权、卖出三页用法一致：

- **搜索**：按姓名、编号、用户 ID 等查找；部分页面还能按 **员工标签** 或 **激励类型** 筛选。
- **Source**：页面顶部标注本页数据来自哪个结果文件（即该页对应 workflow 生成的台账）。
- **Update / 导出**：**Update** 重新选择来源并生成最新数据；**导出** 下载当前表格。

## 取消记录

![取消记录页](/guide/cancellation-record.png)
*取消记录：取消与恢复报表的明细台账*

取消记录页按月份列出取消与恢复的明细，可按姓名、计划、创建编号搜索。它读取的是月度合并后的一份取消与恢复台账（\`ledger/cancel-restore/\`），与 Plan Summary 的 Cancelled 列同源；本月没有新报表时，页面显示的是截至上月的累计快照。`,
  },
  {
    id: 'employees',
    title: '员工管理',
    group: '数据页面',
    summary: '员工主数据、标签、关联与停用',
    body: `# 员工管理

**员工管理** 维护员工主数据。员工既可以由月度流程从 Futu / Shareworks 明细中自动归集，也可以手工新增。工号（Emp. No. / employee_id）是员工的唯一业务标识，创建后不能修改。

![员工管理页](/guide/employee-management.png)
*员工管理：搜索、标签筛选，以及编辑 / 关联 / 停用操作*

## 常用操作

- **搜索与筛选**：按姓名、工号、用户 ID 搜索，或按 **标签** 过滤。
- **标签管理**：点 **标签管理** 维护标签的名称与颜色（如「董监高」「已离职」）。
- **新增 / 编辑员工**：维护姓名、用户 ID、来源、状态与标签。
- **关联 / 取消关联**：把同一个人在 Futu、Shareworks 中的不同编号关联到同一名员工。关联只维护一张映射关系，**不会改动授予、行权、卖出等业务记录**；关联之后，在授予 / 行权 / 卖出等页面搜索其中任一编号时，会自动带出这个人所有关联编号的记录，并在这些记录上标注「关联」标识。关联可随时取消，取消后各编号恢复独立、互不带出。
- **停用**：离职或作废的员工用「停用」而不是删除，以保留历史可追溯。`,
  },
  {
    id: 'plan-holders-parameters',
    title: '计划汇总与 5% 股东',
    group: '数据页面',
    summary: '按计划看、按大股东看',
    body: `# 计划汇总与 5% 股东

这两个页面分别回答「按计划看」和「按大股东看」两类问题。

## 计划汇总

按计划名称（Plan Name）汇总授予、行权、取消和 outstanding 数量，顶部卡片给出计划数与各项总量。

![计划汇总页](/guide/plan-summary.png)
*计划汇总：按 Plan Name 聚合各项数量*

## 5% 股东

按 EDGAR SC13 的口径展示持股 5% 以上的股东。它读取 Capitalization Summary 的分母，并结合 5% 股东数据工作流维护的数字，计算 Common Stock、Total CSEs、% of Class 和 % Fully Diluted。

![5% 股东页](/guide/five-percent-holders.png)
*5% 股东：按 EDGAR SC13 口径展示主要股东*

计划汇总和 5% 股东都是结果页：改动来源文件或参数后，用页面上的 **Update** 重新生成即可。`,
  },
  {
    id: 'files',
    title: '文件中心',
    group: '文件与工作流',
    summary: '上传、浏览、在线预览与管理文件',
    adminOnly: true,
    body: `# 文件中心

**文件中心** 是所有来源文件和产出文件的统一管理处。月度更新和工作流都从这里读取和写回文件。

![文件中心页](/guide/files.png)
*文件中心：左侧是文件目录树，右侧可在线预览工作簿*

## 左侧：文件目录

- 文件按 **input / output / control_book** 等目录分组，**默认全部收起**，点文件夹才展开；搜索时命中的文件会临时展开显示。每月月度运行产出的完整 EQ Control Book base 会写到 **control_book** 目录（文件名带年月），作为下个月运行时的 base 输入。
- **captable 与 plan-summary 按月份分子目录**：这两类每月都会新增一份版本快照，文件中心把它们显示成 \`output/captable/2026-08/…\`、\`output/plan-summary/2026-08/…\`（月份取自文件名前缀），避免一个目录里堆上百个文件；文件的逻辑路径不变，工作流按路径取文件不受影响。早期没有月份前缀的旧快照仍留在平铺目录里。
- 顶部可 **搜索**、**刷新**、**上传**（支持 \`.xlsx\`、\`.xls\`、\`.csv\`），也可 **新建** 文件。
- 每个文件项都可以重命名或删除。
- **从月度更新跳转**：在月度更新页「Input Files」里点文件名，会直接打开该文件——文件中心左侧只展开它所在的文件夹（其它目录保持收起）、把该文件滚动到列表中间并闪烁高亮一次，省去在几百个文件里找它。

## 右侧：在线预览

点开一个文件，右侧会打开工作簿，可以逐个 Sheet 查看内容，无需下载到本地；确实需要原文件时，点右上角的 **下载文件** 保存到本机。

预览区支持查找：按 **Ctrl+F**（macOS 为 **Cmd+F**）打开查找栏，输入内容后在当前 Sheet 内全量匹配（不受屏幕上已滚到的范围限制），命中单元格会高亮并滚动到视野内；右侧显示「第几个 / 共几个」，按 **回车** 跳到下一个、**Shift+回车** 跳上一个（到末尾会循环），按 **Esc** 关闭查找并清除高亮。

打开时默认是 **只读预览**，不能改动单元格；需要修改时点工作簿上方的 **编辑**，改完点 **保存** 写回文件，或点 **取消** 放弃修改。

在月度更新的输入表里点击 Uploaded file 的文件名，也会跳到这里以只读方式预览该文件。

上传后的文件会成为「产品文件」，可以在月度更新或工作流里被选作输入。`,
  },
  {
    id: 'workflow',
    title: '工作流',
    group: '文件与工作流',
    summary: '可视化流程图：读文件、转换、校验、输出',
    adminOnly: true,
    body: `# 工作流

**工作流** 把「读取文件 → 转换 → 校验 → 输出 / 写库」的处理过程画成一张可视化流程图。日常月度更新背后运行的就是这些工作流；一般用户不需要改动它们，管理员可以在这里查看和维护。

![工作流页](/guide/workflow.png)
*工作流：左侧流程列表，中间画布，右侧算子库*

## 三栏布局

- **左侧**：工作流列表，可搜索、导入、复制或新建。
- **中间**：当前工作流的画布，展示各个节点（算子）如何连接，可 **执行**、**导出**、**保存**、**删除**。
- **右侧**：算子库，列出可用的处理节点，点 **Details** 查看每个算子的说明。

## 算子分工

不同算子各司其职：输入类算子从 Excel 抽取数据，计算类（SQL 等）算子做转换，校验类算子在异常时给出 warning 或直接拦截，输出类算子生成 Excel 或写回数据库。部分算子支持 **预览**，预览只看中间结果，不会写库或产出最终文件。`,
  },
  {
    id: 'settings',
    title: '语言、配色与账号',
    group: '设置',
    summary: '切换中英文、配色方案与账号',
    body: `# 语言、配色与账号

## 界面语言

顶部栏的 **设置** 里可以切换 **中文 / English**，整个界面（包括本手册）会立即跟随切换。表格中的许多字段名保留英文，是为了和来源 Excel、对外交付文件保持一致。

![系统设置页](/guide/settings.png)
*设置页：切换界面语言与配色方案*

## 配色

同样在 **设置** 里，可以选择 Blue、Teal、Amber 等配色方案，改变界面主色调。

## 账号

点右上角 **用户头像** 打开菜单，可进入 **账号** 页维护资料，或 **退出登录**。`,
  },
];

const DOC_PAGES_EN: DocPage[] = [
  {
    id: 'overview',
    title: 'What This System Does',
    group: 'Getting Started',
    summary: 'A one-minute overview of the system',
    body: `# What This System Does

Gyre CapTable is a system for managing a company's equity and employee stock (ESOP) data. It centralizes source Excel workbooks from Futu, Shareworks, Control Book, and prior Capitalization Summary files, automatically extracts, cleans, aggregates, and validates the data, and presents auditable, exportable results across the business pages.

![The Cap Table page shown right after opening the app](/guide/en/captable.png)
*Opening the app lands you on the CapTable page*

## What you can do with it

- Run a monthly equity update to get the latest shares reconciliation and Capitalization Summary.
- Review ESOP ledgers: grants, exercises, sold shares, and transfers.
- Maintain employee master data, plan summaries, 5% holders, and global parameters.
- Upload, preview, and manage every source and output workbook.

## How data flows

1. Upload source workbooks in **Files**.
2. In **Monthly Updates**, pick this month's files and run.
3. The system extracts data, computes summaries, validates results, and generates new Excel files.
4. Grant, exercise, plan summary, 5% holders, and CapTable pages show the latest results.

Because every step is based on files and run records, any number can be traced back to the file and the run it came from.`,
  },
  {
    id: 'navigation',
    title: 'Interface and Navigation',
    group: 'Getting Started',
    summary: 'The sidebar, top bar, and page URLs',
    body: `# Interface and Navigation

The interface has three parts: the left menu, the top bar, and the main content area.

![The sidebar, top bar, and user menu](/guide/en/user-menu.png)
*The left side is the business menu; the top-right holds Docs, Settings, and the user menu*

## Left menu

The left menu is the main navigation, from top to bottom:

- **CapTable / Monthly Updates**: monthly runs and final results.
- **ESOP Detail**: the Grant Record, Exercise Record, Sold Shares, and Cancellation Records pages.
- **Employee Management / Plan Summary**: employee master data and by-plan rollups.
- **5% Holders**: shareholders above the 5% threshold, maintained by the 5% Holders data workflow.

If you are an administrator, an **Admin Only** section (Files, Workflow, User Management) also appears at the bottom of the left menu; regular users don't see these entries.

The arrow at the top of the menu collapses or expands the sidebar.

## Top bar

The top-right of the bar has three entries: **Docs** (this guide), **Settings** (language and theme), and the **user avatar** (account and logout).

## Page URLs

Every page has its own URL, such as \`/grant-record\`, \`/files\`, or \`/workflow\`, so pages can be refreshed or shared with colleagues.`,
  },
  {
    id: 'quickstart',
    title: 'Quick Start',
    group: 'Getting Started',
    summary: 'Run your first monthly update in five steps',
    body: `# Quick Start: Run a Monthly Update

If this is your first time, these five steps produce this month's equity results.

![The Monthly Updates page](/guide/en/monthly.png)
*The Monthly Updates page manages each data update by month*

1. Open **Monthly Updates**, click **New Monthly Update**, and pick a month (for example 2026-06).
2. In the plan list, click **View Details** to open that month's run page.
3. Under **Input Configuration**, use **Select** to pick this month's file for each source (Control Book, Option Plans, Futu, and so on); upload a new file inside the picker when needed.
4. Click **Run** in the top-right and wait for extraction, computation, and validation to finish.
5. Once the run succeeds, open **CapTable** to see this month's shares reconciliation and Capitalization Summary.

If a warning appears during the run, review and confirm or fix it before continuing. If the run fails, the page shows the reason so you can adjust the inputs and re-run.`,
  },
  {
    id: 'monthly-flow',
    title: 'Monthly Updates and Runs',
    group: 'Monthly Process',
    summary: 'Create a month, configure files and constants, run, and roll back',
    body: `# Monthly Updates and Runs

**Monthly Updates** is the system's main line: each month you create a plan, configure its input files and monthly constants, and run it to get the latest equity results.

## The updates list

On the **Monthly Updates** page, four cards at the top show the total, completed, in-progress, and pending plan counts. Below is the list of monthly plans, where you can **View Details**, **Delete**, or use **New Monthly Update** to add a month.

## The run page

Clicking a month's **View Details** opens the run page, which has three parts:

![The Monthly Run input configuration and execution status](/guide/en/monthly-run.png)
*The run page: configure inputs and constants above, watch execution status below*

- **Input Files**: lists this month's files by source. Three are **required** (Control Book Detail, SERIES B Control Book, Gyre Option Plans Summary); the rest are **optional** — those marked *inherit* are carried over from last month, those marked *supplement* may be left empty. Each row's **Select** picks a file from the current month's input folder (uploading happens inside the picker); **Control Book Summary** is the exception and comes from the dedicated control_book folder (last month's produced base). Sources that allow a sheet override let you pick which sheet of that workbook to read; the default sheet is used when you do not.
- **Monthly constants**: five per-month numbers, inherited from the previous month when the month is created; editable at any time (see below).
- **Execution status**: after you click **Run**, this shows each step's progress, success or failure, and the files produced, in real time.

## Input Files

In the order the run page shows them. "File name" is the export naming the source expects; **default sheet** is what is picked after choosing a file (and can be changed).

| # | Source | Required | Purpose | File name / default sheet |
| --- | --- | --- | --- | --- |
| 1 | Control Book Summary | Optional · inherit | The complete EQ Control Book used as the base for the incremental merge; last month's output by default | Inherited / \`EQ Control Book\` |
| 2 | Control Book Detail | **Required** | This month's Control Book detail export, merged idempotently into the base; the reporting period must be this month, and a quiet month still has to upload it | \`Control_Books_Detail_Data_DD.MM.YYYY_HH.mm.xlsx\` / \`27591\` |
| 3 | SERIES B Control Book | **Required** | This month's shareholder-level Series B detail, merged into last month's ledger by As of Date + Account Number and reconciled against the 43105 rollup; (cumulative Shares Issued − cumulative Shares Retired) × 5 gives Series B Preferred Stock | \`SeriesB_Control_Books_Detail_Data_DD.MM.YYYY_HH.mm.xlsx\` / detail sheet |
| 4 | Gyre Option Plans Summary | **Required** | Per-plan outstanding and available shares, feeding Options Outstanding / Available | \`DD-M-YYYY_HH-mm-ss_MDT_Clone_Of_!Gyre_Option_Plans_Summary_SL.xlsx\` / \`!Option Plans Summary (Post-Gyr…\` |
| 5 | Futu Exercises Summary | Optional · inherit | The complete Futu BCI Exercises base the exercise increment merges into | Inherited / \`Futu BCI Exercises\` |
| 6 | Futu Exercise Record | Optional | Futu "employee exercise records"; the **行权汇总数据** sheet (one row per person per day, totals on the last row) is merged idempotently by employee + grant + exercise date and also feeds "Exercise Record-FUTU". Do not pick 行权明细数据 | \`Gyre Therapeutics员工行权记录.xlsx\` / \`行权汇总数据\` |
| 7 | FUTU-Cancel & Restore Summary | Optional · inherit | Last month's complete cancel & restore base, carried over automatically | Inherited / \`取消与恢复明细\` |
| 8 | FUTU-Cancel & Restore Record | Optional | This month's cancel & restore detail, merged with last month's base into a **single** ledger that both Plan Summary's Cancelled column and "Cancellation Records-FUTU" read | \`Gyre Therapeutics取消与恢复报表.xlsx\` / \`取消与恢复明细\` |
| 9 | Shareworks Exercise Record | Optional · supplement | Shareworks "Executive Awards OS Only" export for the Shareworks view of Exercise Record | \`DD-M-YYYY_HH-mm-ss_MDT_!GYRE_Exec_Option_OS.xlsx\` / \`Executive Awards OS Only\` |
| 10 | Futu Sold Shares Record | Optional · supplement | Futu "sold shares summary" export for the "Sold Shares-FUTU" snapshot | \`Gyre Therapeutics-公司出售记录YYYY-MM-DD-YYYY-MM-DD.xlsx\` / \`出售汇总数据\` |
| 11 | Shareworks Grant Record | Optional · supplement | Shareworks "Options OS Detail by Plan" export for the Shareworks view of Grant Record | \`DD-M-YYYY_HH-mm-ss_MDT_!Cap_Table_-_Options_OS_Detail_by_Plan_(Pers._Summary_OS_only).xlsx\` / \`Personnel Summary (Options OS D\` |
| 12 | Futu Grant Record | Optional · supplement | Futu "grant records" export for the Futu view of Grant Record; also refreshes the employee master list | \`Gyre Therapeutics授予数据导出报表YYYYMMDD.xlsx\` / \`授予记录\` |

### Bound automatically (never shown on the page)

Seven sources are bound by the system from last month's results — do not upload them by hand:

- **Previous Capitalization Summary**: last month's produced summary, used only to reconcile this month's Last Month.
- **Six last-month snapshots** (\`*_Base_<yyyy_MM>.xlsx\`): grant records Futu / Shareworks, exercise records Futu / Shareworks, sold shares, cancellation records — the bases that make the record pages "as of this month".

## Monthly constants

Five numbers stored per month, in the card below the input table. A new month **inherits the previous month's values**, edits apply to that month only, and changes are saved immediately.

| Constant | Default | Meaning |
| --- | --- | --- |
| Options Outstanding - Cullgen | 4,156,815 | Granted and issued Cullgen options not yet exercised; a fixed term in Total Fully Diluted |
| Options Available - Cullgen | 10,994 | Cullgen pool still available for grants; likewise in Total Fully Diluted |
| Warrants for Convertible Preferred Stock | 540,666 | Warrants attached to convertible preferred stock; in Total Fully Diluted |
| Cullgen Common Stock | 14,450,527 | Reconciled against the EQ Control Book \`Agr. & Pl. of Merger\` row (truncated at As of Date); a mismatch blocks the run. Before the merger (2026-05) this is **0**, which is legitimate |
| Gyre 2023 China SubPlan Total | 7,815,396 | Reconciled against the EQ Control Book \`Equity Inc.Sub-Pl. Futu Network Technology\` row; a mismatch blocks. Before that row exists (2024-07) it is **0**, also legitimate |

> These two reconciliation baselines are maintained by the business, not computed: the system compares them against the real Control Book rows to catch a missing or wrong Control Book. A 0 means the event has not happened yet, not "not filled in".

## Run history and rollback

Every run keeps its input files, output files, status, duration, and error messages. When you delete a monthly run, the system cleans up its output and lets the month fall back to the previous successful result, so you can always trace and correct.`,
  },
  {
    id: 'captable',
    title: 'Reading the CapTable',
    group: 'Monthly Process',
    summary: 'Shares reconciliation and the summary view',
    body: `# Reading the CapTable

**CapTable** shows a month's core results and is the page you'll open most after a monthly update finishes.

![The CapTable page](/guide/en/captable.png)
*CapTable: shares reconciliation on top, ownership summary below*

## Page layout

- The **month** selector at the top switches which month you view.
- **Shares OS Reconciliation**: aligns last month's balance, new shares, and the ending balance.
- **Capitalization Table Summary View**: shows each share class's quantity and percentage on a fully diluted basis.

## Update and export

The ownership summary card has two buttons in its top-right: **Update** jumps to the monthly update flow to regenerate results, and **Export** downloads the current summary as Excel.

The page defaults to the latest successful run for the selected month; if the month has no successful result yet, it falls back to the most recent available result.`,
  },
  {
    id: 'workflow-logic',
    title: 'Business Workflows and Calculations',
    group: 'Monthly Process',
    summary: 'Sources, formulas, merges, validations, and outputs',
    body: `# Business Workflows and Calculations

Business pages read products generated by database-defined workflows. A run selects Excel files and sheets, extracts rows, normalizes values, computes aggregates, validates key assumptions, and writes versioned output workbooks. This page describes the currently published business rules.

## Execution contract

Inputs are selected by month and fileRef. Required inputs stop execution when missing. Extractors use the configured header row and range, remove trailing empty rows, and preserve source business columns. Empty values, Excel -- values, repeated headers, and note rows are normalized before SQL calculations. Blocking assertions produce no usable result; warnings must be confirmed on the run page. A business page never replaces the last successful product with a failed or waiting run.

## CapTable Summary

### Control Book metrics

From EQ Control Book, the workflow reads Issued & Outstanding, Shares Issued, As of Date, Trans. Type, and Comment. As of Date is normalized to YYYY-MM.

- EOM Equity Balance OS is the last non-empty Issued & Outstanding at or before the workflow month.
- Last Month Equity Balance OS is the last non-empty value strictly before the workflow month.
- The last Control Book month must equal the workflow month.
- BC Subplan Transfer sums Shares Issued where Comment fuzzy-matches Omnibus Inc%Pl% / Ominibus Inc%Pl% (tolerating spacing, punctuation, case and both spellings), truncated at the workflow month, de-duplicated by the economic fingerprint (As of Date + Process Date + Shares Issued + Issued & Outstanding): one transfer exported in both the base and the increment format counts once, while two genuinely different transfers of the same size land on different balances and both count. Non-canonical spellings and collapsed duplicate rows raise a warning; neither blocks.
- Cullgen common stock is the maximum Shares Issued where Trans. Type is Agr. & Pl. of Merger and As of Date is at or before the run month; a month before that row exists (2026-05) is **0**.
- The GYRE 2023 China Subplan total is the maximum Shares Issued where Comment is Equity Inc.Sub-Pl. Futu Network Technology and As of Date is at or before the run month; it is 0 before that row exists (2024-07).
- Both are compared strictly against the monthly constants cullgen_common_stock and gyre_2023_china_subplan_total; a mismatch blocks. 0 is a legitimate value, not "unset", so a pre-merger month passes with the constant set to 0.

Shares reconciliation is:

    New Shares = EOM Equity Balance OS - Last Month Equity Balance OS
    EOM Balance = EOM Equity Balance OS

### Futu exercise position

Rows with an empty employee number or the header 员工编号 are excluded. The workflow uses successful exercise quantity, not order quantity, deduction/selling quantity, or dealt quantity, and only rows whose Exercise Date is at or before the run month (the same cut-off the Control Book applies to As of Date) — so a base file that is cumulative to a later month still re-computes a historical month correctly. Rows without a date are counted; rows dated after the run month are excluded and listed in a run-page warning:

    Futu Exercised Qty = sum(Exercised Qty)
    BCI Shares Held by Futu = China Subplan total - Futu Exercised Qty

### Option plan metrics

The option-plan subworkflow chooses Outstanding Calc. first, then Options Outstanding, then Available Shares in Pool, and otherwise zero. Blank plan/category rows and 0011PLAN_2018 ESPP (Manual Reserve) are excluded. The main summary uses Awards Outstanding, Shares Remaining For Issuance, and Awards Outstanding + Shares Remaining for Issuance, summed per plan:

    Options Outstanding = sum(Awards Outstanding)
    Options Available = sum(Shares Remaining For Issuance)
    Outstanding + Available = sum(Awards Outstanding + Shares Remaining for Issuance)

> Since 2026-11 there is no longer a "move Transfer Plan cancellations from outstanding to available" step: the 2025 transfer-to-Futu page and the monthly 2025 BC Subplan Transfer input were retired, so option counts come from the Option Plans Summary alone.

### Fully diluted denominator

    Total Fully Diluted = round(
      EOM Equity Balance OS + Options Outstanding
      + Warrants for Convertible Preferred Stock + Series B Preferred Stock
      - BC Subplan Transfer + Options Available
      + Options Outstanding - Cullgen + Options Available - Cullgen,
      0
    )

Warrants, Series B, and Cullgen option values are global parameters. Every fully diluted percentage is the row Common Shares Equivalent divided by this denominator.

The output rows are Asset Class Summary: EOM, Common Shares OS, Cullgen common stock, BCI Shares Held by Futu, 2025 BC Subplan shares transferred to Futu, warrants, Series B, Gyre options outstanding, Gyre options available, Cullgen options outstanding, Cullgen options available, and Total Fully Diluted Shares Outstand. The key identity is:

    Common Shares OS = EOM - Cullgen common stock
                     - BCI Shares Held by Futu - BC Subplan Transfer
    Options Outstanding- Gyre = Options Outstanding - BC Subplan Transfer

The previous Capitalization Summary EOM asset-class balance must match the current Control Book last-month balance, unless there is no previous summary. A mismatch blocks the run.

## Incremental merges

### EQ Control Book

The base starts at row 9 and the increment at row 10. A record matches only when Security ID, As of Date, Process Date, Trans. Type, Trans. No., Broker No., Shares Issued, and Shares Retired all match. Text keys are trimmed and upper-cased; empty numeric values compare as zero. Non-empty increment fields override base fields, while blank increment fields preserve base values. The result is sorted by dates and source row order and saved as the next control_book base.

### Futu Exercises

Increment rows are limited to exercise dates at or before the workflow month; --, empty, and null quantities become zero. Base rows with a real Exercise Order No. are retained. A base row without an order number is replaced when Grant No. + Exercise Date matches the increment; otherwise it remains. Non-empty increment fields then overlay base fields, preventing duplicate cumulative exercise counts.

## ESOP ledgers

- **Grant Record**: Futu grants are copied from the Grant Record sheet. Shareworks projects employee, plan, grant, vesting, exercise, cancellation, and outstanding fields. The Merge view aligns Futu and Shareworks fields; it does not recalculate source quantities.
- **Exercise Record**: Futu --, empty, and null quantities become zero. The page shows ordered, exercised, cost, deduction/selling, and dealt quantities. Shareworks exercise rows remain a separate source.
- **Sold Shares**: empty employee number, empty name, the header 工号, and names beginning with note: are removed before output.

## Plan summary and employee import

Plan names are recovered by walking backward within category and sort order, skipping statistic keys such as Granted, Exercised, Repurchased, and Cancelled. The output aggregates:

    Granted = sum(value where key = Granted)
    Exercised = sum(value where key = Exercised)
    Cancelled = the cancel & restore ledger summed per 所属计划 (falls back to the workbook column for plans the ledger never mentions)
    Outstanding = sum(value where key = Awards Outstanding)

Cancelled comes from the cancel & restore report: rows dated up to the run month, excluding '已归属到期失效', grouped by the ledger's 所属计划 and mapped onto the summary's plan names (case and a leading GYRE are normalised). Plans the report never mentions — the legacy CBIO 2015/2018 and Cullgen plans — keep the workbook's cancellation column instead of being zeroed.

Only plans with non-zero Outstanding are written to Plan Summary. For employee import, Futu employee numbers are trimmed and upper-cased. Shareworks subplan rows are excluded when Last Name is subplan and plan or grant name contains subplan; names are First + Middle + Last. Both sources are unioned and upserted by employee_id, updating name and file evidence without deleting history or touching manual labels, links, and deactivation state.

**When it runs**: the monthly run invokes employee import as its last step, using the same two grant exports, so the employee master list follows the month; it is skipped when neither grant export is configured. The Employee Management page's **Update** button still re-runs it on demand with the same inputs.

## 5% holders

The workflow checks for the Asset Class Summary: EOM and Total Fully Diluted Shares Outstand rows. It calculates:

    Common Stock OS = the Asset Class Summary: EOM row's Common Shares Equivalent
    % of Class = holder Common Stock / Common Stock OS
    % Fully Diluted = holder Total CSEs / Fully Diluted
    Total >5% = GNI Group Ltd. + Songjiang Ma

Holder Common Stock and Total CSEs are global-parameter values. Missing or duplicated denominator rows block the run.

## Where results appear

CapTable reads Capitalization_Table_Summary_View.xlsx, specifically Shares OS Reconciliation and Capitalization Summary. ESOP, Plan Summary, and 5% Holders read their workflow output workbooks; the pages provide display, filtering, export, and employee-link behavior without changing the calculations. Employee Management reads the imported employee records and layers labels, links, and deactivation state on top.

To investigate a number, check the workflow month, selected file and sheet, run record, assertion/SQL step, and output sheet in that order.`,
  },
  {
    id: 'esop-detail',
    title: 'ESOP Detail',
    group: 'Data Pages',
    summary: 'Grant, exercise, sold-share, and transfer ledgers',
    body: `# ESOP Detail: Grants / Exercises / Sold Shares / Transfers

**ESOP Detail** contains four ledger pages, each showing a different type of holding data. They are not manual entry tables — they are result pages generated automatically by the monthly process.

![The Grant Record page](/guide/en/grant-record.png)
*Grant Record: switch between the Futu, Shareworks, and Merge views*

| Page | Content |
| --- | --- |
| Grant Record | Grant details, with Futu, Shareworks, and Merge (normalized) views |
| Exercise Record | Futu exercise records |
| Sold Shares-FUTU | Futu sold-share records |
| Cancellation Records-FUTU | Detail ledger of the cancel-and-restore report |

## Common actions

The grant, exercise, and sold-share pages work the same way:

- **Search**: find records by name, number, or user ID; some pages also filter by **employee label** or **incentive type**.
- **Source**: the top of the page shows which result file the table is rendered from (the workbook that page's workflow produced).
- **Update / Export**: **Update** reselects sources and regenerates the data; **Export** downloads the current table.

## Cancellation Records

![The Cancellation Records page](/guide/en/cancellation-record.png)
*Cancellation records: the detail ledger of the cancel-and-restore report*

The page lists cancellation and restoration detail by month and can be searched by name, plan, or creation number.`,
  },
  {
    id: 'employees',
    title: 'Employee Management',
    group: 'Data Pages',
    summary: 'Employee master data, labels, linking, deactivation',
    body: `# Employee Management

**Employee Management** maintains the employee master list. Employees can be collected automatically from Futu / Shareworks details by the monthly process, or added manually. The employee number (Emp. No. / employee_id) is the unique business identifier and cannot be changed after creation.

![The Employee Management page](/guide/en/employee-management.png)
*Employee Management: search, label filter, and edit / link / deactivate actions*

## Common actions

- **Search and filter**: search by name, employee number, or user ID, or filter by **label**.
- **Manage labels**: click **Manage Labels** to maintain label names and colors (such as "Director/Officer" or "Departed").
- **Add / edit employee**: maintain name, user ID, source, status, and labels.
- **Link / Unlink**: link the different Futu and Shareworks identifiers that belong to the same person. Linking only maintains a mapping and **does not touch grant, exercise, or sold-share records**; once linked, searching any one identifier on the grant / exercise / sold-share pages surfaces the records of every linked identifier of that person, each marked with a "Linked" badge. A link can be undone at any time, after which the identifiers are independent again.
- **Deactivate**: departed or invalid employees are deactivated rather than deleted, preserving traceability.`,
  },
  {
    id: 'plan-holders-parameters',
    title: 'Plan Summary and 5% Holders',
    group: 'Data Pages',
    summary: 'By plan, by major holder',
    body: `# Plan Summary and 5% Holders

These two pages answer two questions: "by plan" and "by major holder."

## Plan Summary

Aggregates grants, exercises, cancellations, and outstanding quantities by Plan Name, with plan counts and totals in the cards at the top.

![The Plan Summary page](/guide/en/plan-summary.png)
*Plan Summary: quantities aggregated by Plan Name*

## 5% Holders

Shows shareholders above the 5% threshold in EDGAR SC13 style. It reads denominators from the Capitalization Summary and combines them with the numbers maintained by the 5% Holders data workflow to compute Common Stock, Total CSEs, % of Class, and % Fully Diluted.

![The 5% Holders page](/guide/en/five-percent-holders.png)
*5% Holders: major shareholders in EDGAR SC13 style*

Plan Summary and 5% Holders are result pages: after changing source files or parameters, use **Update** on the page to regenerate.`,
  },
  {
    id: 'files',
    title: 'Files',
    group: 'Files & Workflow',
    summary: 'Upload, browse, preview, and manage files',
    adminOnly: true,
    body: `# Files

**Files** is the single place that manages all source and output workbooks. Both Monthly Updates and Workflow read from and write back to it.

![The Files page](/guide/en/files.png)
*Files: a folder tree on the left, an in-browser workbook preview on the right*

## Left: the folder tree

- Files are grouped into folders like **input / output / control_book**. Folders start **collapsed** and open when you click them; a search temporarily expands the matches. Each month's full EQ Control Book base is written to the **control_book** folder (the file name carries the year-month) to serve as next month's base input.
- The top lets you **search**, **refresh**, and **upload** (\`.xlsx\`, \`.xls\`, \`.csv\`), or **create** a new file.
- Each file can be renamed or deleted.

## Right: in-browser preview

Open a file to view its workbook on the right, inspecting each sheet without downloading it. When you do need the original, click **Download file** in the top-right corner of the preview.

Files open as a **read-only preview**, so cells cannot be changed. To make changes, click **Edit** above the workbook, then **Save** to write them back, or **Cancel** to discard them.

To search inside the sheet, press **Ctrl+F** (**Cmd+F** on macOS) and type. Matches are found across the whole sheet, not just the rows on screen; the matching cells are highlighted and scrolled into view, and the **n / m** counter shows where you are. **Enter** moves to the next match, **Shift+Enter** to the previous one (wrapping at the ends), and **Esc** closes the bar and clears the highlights.

Clicking an uploaded file name in a Monthly Updates input table also jumps here, opening only that file's folder and highlighting the row before previewing it read-only.

Uploaded files become "product files" that can be selected as inputs in Monthly Updates or Workflow.`,
  },
  {
    id: 'workflow',
    title: 'Workflow',
    group: 'Files & Workflow',
    summary: 'The visual pipeline behind the monthly process',
    adminOnly: true,
    body: `# Workflow

**Workflow** draws the "read file → transform → validate → output / write database" process as a visual pipeline. These workflows are what run behind the daily monthly updates; regular users don't need to change them, but administrators can view and maintain them here.

![The Workflow page](/guide/en/workflow.png)
*Workflow: the pipeline list on the left, the canvas in the center, the operator library on the right*

## Three-column layout

- **Left**: the workflow list, which you can search, import, copy, or create.
- **Center**: the current workflow's canvas, showing how the nodes (operators) connect, with **Run**, **Export**, **Save**, and **Delete**.
- **Right**: the operator library, listing available processing nodes; click **Details** for each operator's description.

## What operators do

Each operator has a role: input operators extract data from Excel, compute operators (SQL and others) transform it, assert operators warn or block on anomalies, and output operators generate Excel or write back to the database. Some operators support **Preview**, which shows intermediate results only and does not write to the database or produce final files.`,
  },
  {
    id: 'settings',
    title: 'Language, Theme, and Account',
    group: 'Settings',
    summary: 'Switch language, theme, and manage your account',
    body: `# Language, Theme, and Account

## Interface language

The **Settings** entry in the top bar switches between **中文 / English**, and the whole interface — including this guide — follows immediately. Many table field names stay in English to stay aligned with source Excel and external deliverables.

![The Settings page](/guide/en/settings.png)
*Settings: switch the interface language and color theme*

## Theme

Also in **Settings**, you can choose a color theme such as Blue, Teal, or Amber to change the interface's accent color.

## Account

Click the **user avatar** in the top-right to open the menu, where you can open the **Account** page to maintain your profile, or **log out**.`,
  },
];

const DOC_GROUP_ORDER: Record<AppLanguage, string[]> = {
  'zh-CN': ['快速上手', '月度主流程', '数据页面', '文件与工作流', '设置'],
  'en-US': ['Getting Started', 'Monthly Process', 'Data Pages', 'Files & Workflow', 'Settings'],
};

// Pure selector: the doc pages a viewer should see, filtered by role. Regular
// (non-admin) users never see admin-only pages such as Files and Workflow.
export function visibleDocPages(language: AppLanguage, isAdmin: boolean): DocPage[] {
  const pages = language === 'en-US' ? DOC_PAGES_EN : DOC_PAGES_ZH;
  return isAdmin ? pages : pages.filter((doc) => !doc.adminOnly);
}

export function createDocsPage({ el, getLanguage, isAdmin }: DocsPageDeps) {
  const language = () => (getLanguage?.() === 'en-US' ? 'en-US' : 'zh-CN');
  const docs = () => visibleDocPages(language(), isAdmin?.() ?? true);
  const groupOrder = () => DOC_GROUP_ORDER[language()];
  let activeDocId = docs()[0]?.id ?? '';

  function renderNav() {
    const pages = docs();
    if (!pages.some((doc) => doc.id === activeDocId)) {
      activeDocId = pages[0]?.id ?? '';
    }
    const groups = groupOrder().filter((group) => pages.some((doc) => doc.group === group));
    el('docNav').innerHTML = groups
      .map((group) => {
        const items = pages
          .filter((doc) => doc.group === group)
          .map(
            (doc) => `
            <button type="button" class="doc-nav__item${doc.id === activeDocId ? ' is-active' : ''}" data-doc="${doc.id}">
              <span class="doc-nav__title">${doc.title}</span>
              <span class="doc-nav__summary">${doc.summary}</span>
            </button>`,
          )
          .join('');
        return `<div class="doc-nav__group"><div class="doc-nav__label">${group}</div>${items}</div>`;
      })
      .join('');

    el('docNav')
      .querySelectorAll<HTMLElement>('[data-doc]')
      .forEach((button) =>
        button.addEventListener('click', () => {
          const id = button.dataset.doc;
          if (id) selectDoc(id);
        }),
      );
  }

  function renderContent() {
    const pages = docs();
    const doc = pages.find((item) => item.id === activeDocId) ?? pages[0];
    if (!doc) return;
    const html = marked.parse(doc.body, { async: false }) as string;
    el('docContent').innerHTML = `<div class="doc-article">${html}</div>`;
    el('docContent').scrollTop = 0;
  }

  function selectDoc(id: string) {
    activeDocId = id;
    el('docNav')
      .querySelectorAll<HTMLElement>('[data-doc]')
      .forEach((button) => button.classList.toggle('is-active', button.dataset.doc === id));
    renderContent();
  }

  function render() {
    renderNav();
    renderContent();
  }

  return { render };
}
