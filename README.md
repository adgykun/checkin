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

## 它跑在哪

**Cloudflare Worker**，cron `*/30 * * * *`。

这是整个体系里**唯一必须留在 Cloudflare 的定时任务**，原因见下面的「为什么不迁走」。

管理面板：`https://checkin.agguliaib.workers.dev`

## 数据怎么流

```
                    ┌─────────────────┐
  cron 每 30 分钟 ──▶│  checkin Worker │
                    └────────┬────────┘
                             │ 写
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

## 为什么不迁到 GitHub Actions

试过，结论是不行。

这个 Worker 的签到流程是「**写日志 → 立刻回读确认**」。而 Cloudflare KV 的 REST API 有约 **54 秒的跨请求传播窗口**（实测值，官方标称 60 秒内）：

```
写入 → 立即读 → 读到旧值 → 误判签到失败 → 重复签到 → 被站点拒绝
```

Cloudflare 运行时内部的 KV 是强一致的，没有这个问题。所以它必须留在 Cloudflare。

同类的还有 `dy-cookie-proxy`（限流计数器在同一请求内读写）。

## 部署

```bash
# 1. 建 KV
wrangler kv namespace create CHECKIN_KV
# 把返回的 id 填进 wrangler.toml 的 [[kv_namespaces]]

# 2. 注入口令
wrangler secret put ADMIN_TOKEN

# 3. 部署
wrangler deploy
```

## 需要的凭据

| 名称 | 类型 | 用途 |
|---|---|---|
| `CHECKIN_KV` | KV 绑定 | 所有签到数据 |
| `PASSWORD` | Secret | 管理面板访问口令 |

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
