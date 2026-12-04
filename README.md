# checkin

每日自动签到台。跑在 Cloudflare Worker 上，把各个 AI 服务/网盘站的「每日签到」按钮自动化。

## 这东西解决什么问题

很多网站有每日签到领积分/流量的活动，但必须手动点。断签就前功尽弃。

这个 Worker 每隔 30 分钟把所有配置好的站点跑一遍，能领的就领掉。你什么都不用做，每天打开面板看一眼结果就行。

**当前实际收益**：

| 站点 | 每天得到 | 说明 |
|---|---|---|
| workbuddy | +100 签到分 +8 旅行分 | 连续签到中，累计 4200 分 |
| 69云 | +0.005 GB 流量 | 网盘扩容 |

> 曾经还接过 qoder（活动列表空了，已关）和 trae（只能在本地读客户端凭据，无法上云，已放弃）。

## 数据怎么流

```
                    ┌──────────────────┐
  cron 每 30 分钟 ──▶│ GitHub Actions   │
  或 workflow_dispatch│  (node run.mjs)  │
                    └────────┬─────────┘
                             │ 通过 KV REST API 读写
                             ▼
                    ┌─────────────────┐
                    │  CHECKIN_KV     │  ← 签到结果按 v1:run:<工具>:<时间>:<账号> 存
                    └────────┬────────┘
                             │ 读
                             ▼
                    ┌─────────────────┐
                    │ cf-checkin-push │  ← 单独一个仓库，挑异常推飞书
                    └─────────────────┘
```

KV 里的键分几类：

```
v1:run:<tool>:<rev时间戳>:<账号>     单次运行记录（90 天滚动）
v1:trace:<tool>:<rev时间戳>:<账号>   详细追踪
v1:acct:<tool>:<账号>                账号配置
v1:schedidx:<tool>                   调度索引
v1:tool:<tool>                       工具元信息
v1:flags                             开关（比如 {"qoder":{"off":true}}）
```

时间戳是**取反写**的（`1e13 - 真实毫秒`），这样 KV 按字典序排列时最新的在最前。

## 它跑在哪

**GitHub Actions**，每 30 分钟一次。

> 2026-12-04 从 Cloudflare Worker 完全迁出：cron 清空、Worker 删除。
> Cloudflare 上现在只剩 `dy-cookie-proxy`（它必须有常驻 HTTP 入口，搬不走）。

### 两个触发源是故意的

同时开着两套触发器：

| 触发源 | 作用 |
|---|---|
| GitHub 自带 `schedule`（`*/30`） | 兜底。延迟大但不会漏 |
| cron-job.org（`0,30` 分） | 准点。GitHub 的 schedule 延迟 5-8 小时是常态 |

两边都会跑，看起来冗余。**但签到本身是幂等的** —— 站点返回「今日已签」就跳过，不会重复领积分。多跑一次的成本接近于零，换来的是「不会因为 GitHub 抽风而漏签」。

### 两种运行方式共用同一份 index.js

`index.js` 是标准 Cloudflare Worker 模块，只依赖 `fetch`，没有用到 `caches` / `waitUntil` / `DurableObject` / `htmlRewriter` 这些 Cloudflare 独有的东西。所以它能原样搬到 Node 里跑。

区别只在调度器和 KV 的访问方式：

| | Cloudflare（已弃用） | GitHub Actions（当前） |
|---|---|---|
| 调度 | Worker cron | workflow schedule + cron-job.org |
| KV | 原生绑定，强一致 | REST API，有 54 秒传播延迟 |
| 入口 | HTTP 管理面板 | 只能查 KV 或用飞书通知 |

## 为什么能搬到 Actions

曾经判定不能，依据是 KV REST API 有 54 秒传播延迟，会让签到流程的「读锁 → 写锁」失效：

```
实例 A 写锁 → 54 秒内实例 B 读不到锁 → 两个都在跑 → 重复签到
```

漏了一个解法：**write-through cache**。

```
同一进程内：写进去立刻能读到，锁正常工作
跨进程：靠 workflow 的 concurrency 保证只有一个实例
```

实测对比（同一个 KV，同一个 key）：

```
开启缓存：写 alpha → 读 alpha；覆盖 beta → 读 beta；删除 → null
关闭缓存：写 alpha → 读 alpha；覆盖 beta → 读 alpha   ← 读到旧值
```

两道防线：进程内靠缓存，进程间靠 concurrency。

> `dy-cookie-proxy` 仍然不能搬 —— 它的限流是「读计数 → 判断 → +1 → 写回」，
> 全在毫秒内完成，而流量来自不同时间的不同请求，写缓存帮不上忙。

## 数据怎么流

```
                    ┌──────────────────┐
  cron 每 30 分钟 ──▶│ GitHub Actions   │  ← 两个触发源：schedule + cron-job.org
  或 workflow_dispatch│  (node run.mjs)  │
                    └────────┬─────────┘
                             │ 通过 KV REST API 读写
                             ▼
                    ┌─────────────────┐
                    │  CHECKIN_KV     │  ← 签到结果按 v1:run:<工具>:<时间>:<账号> 存
                    └────────┬────────┘
                             │ 读
                             ▼
                    ┌─────────────────┐
                    │ cf-checkin-push │  ← 单独一个仓库，挑异常推飞书
                    └─────────────────┘
```

KV 里的键分几类：

```
v1:run:<tool>:<rev时间戳>:<账号>     单次运行记录（90 天滚动）
v1:trace:<tool>:<rev时间戳>:<账号>   详细追踪
v1:acct:<tool>:<账号>                账号配置
v1:schedidx:<tool>                   调度索引
v1:tool:<tool>                       工具元信息
v1:flags                             开关（比如 {"qoder":{"off":true}}）
```

时间戳是**取反写**的（`1e13 - 真实毫秒`），这样 KV 按字典序排列时最新的在最前。

## 部署

推到 GitHub 就生效。手动跑一次：

```bash
gh workflow run checkin.yml
```

需要的 Secrets：

| 名称 | 说明 |
|---|---|
| `CF_API_TOKEN` | Cloudflare API Token（KV Storage:Edit） |
| `CF_ACCOUNT_ID` | 账号 ID |
| `CHECKIN_KV_ID` | 签到数据所在的 KV id |
| `CHECKIN_PASSWORD` | 管理面板口令（签到流程通常不需要） |

### 如果要重建 Cloudflare 版本

Worker 已于 2026-12-04 删除，但 `wrangler.toml` 留着，源码也在。需要时可以：

```bash
wrangler kv namespace create CHECKIN_KV   # 或直接用已有的 id
wrangler secret put PASSWORD
wrangler deploy

# 配 cron（当前是空的）
curl -X PUT \
  -H "Authorization: Bearer $CF_TOKEN" \
  -H "Content-Type: application/json" \
  -d '[{"cron":"*/30 * * * *"}]' \
  https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/workers/scripts/checkin/schedules
```

> **`schedules` 接口的坑**：body 必须是**裸数组** `[{...}]`，不是 `{"schedules":[...]}`。
> 传对象会报 `10026 Could not parse request body`。
> 清空 cron 就传 `[]`。`DELETE` 方法不支持（405）。

重建后记得**把 Actions 的 workflow 禁用**，否则两边同时跑。


## ⚠️ 会被自动覆盖

这个仓库的 `index.js` 是从上游 [chevy222/app-cf-checkin](https://github.com/chevy222/app-cf-checkin) 同步来的构建产物。

[`cf-checkin-sync`](https://github.com/adgykun/cf-checkin-sync) 每 6 小时会从上游拉最新版本**整文件覆盖**部署。

**如果你想自己改这个 Worker，先去把 sync 停掉**，否则改动最多 6 小时就会被冲掉。

## 出问题怎么查

**签到失败**：看 KV 里 `v1:run:*` 最新几条的 `status` 字段。`error` / `login_required` 说明登录态失效，需要重新配置账号 cookie。

飞书通知会主动告诉你异常（`cf-checkin-push` 只推异常），所以通常不用自己去翻 KV。

**某个站点一直失败**：可能是站点改版了。上游项目会跟进，等 `cf-checkin-sync` 拉到新版本，或者去上游提 issue。

**Actions 里看不到运行记录**：去仓库 Settings → Actions 确认 workflow 没被禁用。

**Actions 报「缺少必需的环境变量」**：去 Settings → Secrets 补。退出码 1 是故意的 —— 宁可报错也不让 Actions 亮绿灯却什么都没做。

## 许可

MIT。Worker 代码版权归上游项目，本仓库仅作部署快照。
