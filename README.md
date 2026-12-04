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

**GitHub Actions**，每 30 分钟一次，由 cron-job.org 外部触发兜底。

> 2026-12-04 从 Cloudflare Worker 迁过来。Cloudflare 上的 cron 已删除，Worker 本体保留（需要时可以部署回去，管理面板也还在）。

### 两种运行方式共用同一份 index.js

`index.js` 是标准 Cloudflare Worker 模块，只依赖 `fetch`，没有用到 `caches` / `waitUntil` / `DurableObject` / `htmlRewriter` 这些 Cloudflare 独有的东西。所以它能原样搬到 Node 里跑。

区别只在调度器和 KV 的访问方式：

| | Cloudflare | GitHub Actions |
|---|---|---|
| 调度 | Worker cron | workflow schedule + cron-job.org |
| KV | 原生绑定，强一致 | REST API，有 54 秒传播延迟 |
| 入口 | HTTP 面板 | 只能看 KV 数据 |

## 为什么不迁到 GitHub Actions

~~试过，结论是不行。~~

**2026-12-04 更正：能迁，已经迁了。**

原来的结论是基于「KV REST API 有 54 秒传播延迟」这个事实推出的，但漏了一个解法：**写缓存**。

签到流程是「读锁 → 写锁 → 跑签到 → 写日志」，锁机制依赖写后立刻读。不开缓存的话确实会失效：

```
实例 A 写锁 → 54 秒内实例 B 读不到锁 → 两个都在跑 → 重复签到
```

加 write-through cache 之后：

```
同一进程内：写进去立刻能读到，锁正常工作
跨进程：靠 workflow 的 concurrency 保证只有一个实例
```

实测对比（同一个 KV，同一个 key）：

```
开启缓存：写 alpha → 读 alpha；覆盖 beta → 读 beta；删除 → null
关闭缓存：写 alpha → 读 alpha；覆盖 beta → 读 alpha   ← 读到旧值
```

所以两道防线：进程内靠缓存，进程间靠 concurrency。

## 部署

### GitHub Actions（当前使用）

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

### Cloudflare Worker（备用 / 回滚）

```bash
# 1. 建 KV
wrangler kv namespace create CHECKIN_KV
# 把返回的 id 填进 wrangler.toml 的 [[kv_namespaces]]

# 2. 注入口令
wrangler secret put PASSWORD

# 3. 部署
wrangler deploy

# 4. 配 cron（当前是空的，部署后要手动加）
curl -X PUT \
  -H "Authorization: Bearer $CF_TOKEN" \
  -H "Content-Type: application/json" \
  -d '[{"cron":"*/30 * * * *"}]' \
  https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/workers/scripts/checkin/schedules
```

> **注意 `schedules` 接口的 body 是裸数组 `[{...}]`，不是 `{"schedules":[...]}`。**
> 传对象会报 `10026 Could not parse request body`。
> 清空 cron 就传 `[]`。DELETE 方法不支持（405）。

## ⚠️ 两边不能同时开

Cloudflare 和 Actions 各有一个 `*/30`。同时开会：

- 签到跑两遍（大部分站点返回「今日已签」，但少数会报错）
- 锁机制互相干扰，出现莫名的 `skipped: 已有运行在途`

**切换方式**：

```
切到 Actions   →  删 Cloudflare 的 cron（PUT [] 到 /schedules）
切回 Worker    →  在仓库 Settings → Actions 禁用 workflow
```


## ⚠️ 会被自动覆盖

这个仓库的 `index.js` 是从上游 [chevy222/app-cf-checkin](https://github.com/chevy222/app-cf-checkin) 同步来的构建产物。

[`cf-checkin-sync`](https://github.com/adgykun/cf-checkin-sync) 每 6 小时会从上游拉最新版本**整文件覆盖**部署。

**如果你想自己改这个 Worker，先去把 sync 停掉**，否则改动最多 6 小时就会被冲掉。

## 出问题怎么查

**签到失败**：看 KV 里 `v1:run:*` 最新几条的 `status` 字段。`error` / `login_required` 说明登录态失效，需要重新配置账号 cookie。

**面板打不开**：`workers.dev` 域名在国内被墙，`https://checkin.agguliaib.workers.dev` 直接访问会超时。这是网络问题不是服务问题，挂代理或者用其他方式访问。

**某个站点一直失败**：可能是站点改版了。上游项目会跟进，等 sync 拉到新版本，或者去上游提 issue。

## 许可

MIT。Worker 代码版权归上游项目，本仓库仅作部署快照。
