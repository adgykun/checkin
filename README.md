# WorkBuddy 每日签到

WorkBuddy 每日自动签到（只保留 WorkBuddy 一个站点）。

## 做什么

每天自动完成 WorkBuddy 的签到与成长中心任务：

- 每日签到（+100 积分、连签天数）
- 旅行：领到站礼物、派新行程
- 盲盒 / 抽奖 / 连签兑换 / 任务领取

Token 自动续期：accessToken 到期前（默认提前 7 天）用 refreshToken 换新票，新 token 写回 KV。

## 运行方式

- GitHub Actions（`.github/workflows/checkin.yml`），每天 1 档（北京时间 21:00 左右）；
- `Missed-run Guard`：超过 40 小时没有成功运行就按日推一次飞书，防止整天漏跑；
- 签到后执行 `push_alerts.mjs`：读 KV 里的签到日志，只有异常（`error` / `login_required` / `partial` / `rate_limited`）才推飞书，正常静默；
- 工作流本身失败时由 `notify-daily.sh` 每日最多通知一次。

## Secrets

| Secret | 用途 |
|---|---|
| `CF_API_TOKEN` | Cloudflare API Token（KV Storage:Edit） |
| `CF_ACCOUNT_ID` | Cloudflare 账号 ID |
| `CHECKIN_KV_ID` | CHECKIN_KV 命名空间 ID |
| `FEISHU_WEBHOOK` | 飞书机器人（异常推送 / 失败通知） |
| `HEALTHCHECKS_URL` | 可选，心跳上报 |

## 文件

| 文件 | 说明 |
|---|---|
| `index.js` | 签到主体：调度、WorkBuddy 签到/旅行/盲盒/抽奖/兑换、token 自动续期 |
| `run.mjs` | Actions 入口：用 KV shim 把 REST API 包装成 Worker 接口后调用 `scheduled` |
| `_shared/kv-shim.mjs` | Cloudflare KV REST 适配层 |
| `push_alerts_lib.mjs` / `push_alerts.mjs` | 异常检查与飞书推送（游标存于 `CHECKIN_KV` 的 `v1:push_cursor`） |
| `daily_guard.py` | 漏跑守卫（阈值内无成功运行则按日推一次飞书） |
| `notify.sh` / `notify-daily.sh` | 工作流失败通知（每日一次） |

## 说明

- 原 Cloudflare Worker 部署已弃用，`wrangler.toml` 已删除；
- 曾经包含的 qoder / trae / 69 云已全部移除，代码与帮助文案都只保留 WorkBuddy。
