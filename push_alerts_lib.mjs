/**
 * push_alerts.js — 签到台异常推送（合并自 cf-checkin-push）
 *
 * 每次签到后读 CHECKIN_KV 的 v1:run:* 日志，挑出需要人工处理的异常推飞书；
 * 正常结果完全静默。游标存在同一个 CHECKIN_KV 的 v1:push_cursor，
 * 不需要单独的 KV 命名空间或独立仓库。
 */

const RUN_PREFIX = "v1:run:";
const CURSOR_KEY = "v1:push_cursor";
// 与 checkin 的 logs.js 同一个换算：键名里的毫秒是取反写的，1e13 - rev = 真实毫秒
const REV_BASE = 1e13;

const STATUS_TEXT = {
  claimed: "已领到",
  already: "今日已领",
  ok: "正常",
  inactive: "无可做",
  error: "失败",
  login_required: "需重新登录",
  partial: "部分完成",
  rate_limited: "被限流",
  pending: "待开始",
  waiting: "进行中",
  deferred: "顺延",
  skipped: "跳过",
};

// 只有落在这个集合里的才推飞书，其余静默
const ABNORMAL = new Set([
  "error",
  "login_required",
  "partial",
  "rate_limited",
]);

const STATUS_ICON = {
  claimed: "✅",
  already: "✅",
  ok: "✅",
  inactive: "⚪",
  skipped: "⚪",
  pending: "🕒",
  waiting: "🕒",
  deferred: "🕒",
  partial: "⚠️",
  rate_limited: "⚠️",
  error: "❌",
  login_required: "🔑",
};

const MAX_PER_PUSH = 12;
const LIST_LIMIT = 12;

function atOf(key) {
  const seg = String(key).slice(RUN_PREFIX.length).split(":");
  const rev = Number(seg[1]);
  return Number.isFinite(rev) ? REV_BASE - rev : NaN;
}

function fmtTime(ms) {
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function clip(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

async function readCursor(env) {
  const raw = await env.CHECKIN_KV.get(CURSOR_KEY);
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj.last_at === "number" ? obj : null;
  } catch {
    return null;
  }
}

async function writeCursor(env, lastKey, lastAt) {
  await env.CHECKIN_KV.put(CURSOR_KEY, JSON.stringify({
    last_key: lastKey,
    last_at: lastAt,
  }));
}

async function collect(env) {
  const tools = String(env.TOOL_IDS || "workbuddy,qoder,trae,69yun")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const tool of tools) {
    const page = await env.CHECKIN_KV.list({ prefix: `${RUN_PREFIX}${tool}:`, limit: LIST_LIMIT });
    for (const entry of page.keys || []) {
      const at = atOf(entry.name);
      if (!Number.isFinite(at)) continue;
      out.push({ key: entry.name, at, tool, meta: entry.metadata || {} });
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

function buildCard(rows, note) {
  const total = rows.reduce((sum, r) => sum + (Number(r.meta.credits) || 0), 0);
  const severe = rows.filter((r) => r.meta.status === "error" || r.meta.status === "login_required");
  const warn = rows.filter((r) => r.meta.status === "partial" || r.meta.status === "rate_limited");
  const got = rows.filter((r) => Number(r.meta.credits) > 0);

  const title = severe.length
    ? `⚠️ 签到台 · ${severe.length} 个账号要处理`
    : warn.length
      ? `签到台 · ${warn.length} 个账号异常`
      : got.length
        ? `签到台 · 本轮 +${total} 积分`
        : "签到台 · 状态正常";

  const lines = rows.map((r) => {
    const m = r.meta;
    const icon = STATUS_ICON[m.status] || "•";
    const who = clip(m.label || m.uid || "?", 18);
    const credits = Number(m.credits) > 0 ? ` · **+${m.credits}**` : "";
    const text = clip(m.message, 70);
    return `${icon} **${m.tool || r.tool}**（${who}）${STATUS_TEXT[m.status] || m.status}${credits}\n　${text}`;
  });

  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: severe.length ? "red" : warn.length ? "orange" : got.length ? "green" : "grey",
        title: { tag: "plain_text", content: title },
      },
      elements: [
        { tag: "div", text: { tag: "lark_md", content: lines.join("\n\n") } },
        { tag: "hr" },
        { tag: "note", elements: [{ tag: "plain_text", content: note }] },
      ],
    },
  };
}

async function push(env, payload) {
  const hook = env.FEISHU_WEBHOOK;
  if (!hook) throw new Error("FEISHU_WEBHOOK 未配置");
  const res = await fetch(hook, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* 非 JSON 按原文报错 */ }
  if (!res.ok || !j || (j.code !== 0 && j.StatusCode !== 0)) {
    throw new Error(`飞书推送失败 HTTP ${res.status}: ${clip(text, 300)}`);
  }
  return j;
}

async function runPush(env, { test = false, all = false } = {}) {
  if (test) {
    const now = Date.now();
    const payload = buildCard(
      [{
        key: "test", at: now, tool: "checkin-push",
        meta: {
          tool: "测试", label: "手动", status: "claimed", credits: 0,
          message: "这是一条手动触发的测试消息，收到即代表推送链路可用。",
        },
      }],
      `${fmtTime(now)} · 手动测试`
    );
    await push(env, payload);
    return { ok: true, test: true, pushed: 1 };
  }

  const allRows = await collect(env);
  const cursor = await readCursor(env);

  // 首次运行不推历史：把游标钉在最新一条，避免一上线就把陈年日志全推一遍
  if (!cursor) {
    const newest = allRows.length ? allRows[allRows.length - 1] : null;
    await writeCursor(env, newest ? newest.key : "init", newest ? newest.at : Date.now());
    return { ok: true, initialized: true, seen: allRows.length };
  }

  const fresh = allRows.filter((r) => r.at > cursor.last_at || (r.at === cursor.last_at && r.key !== cursor.last_key));
  if (fresh.length === 0) return { ok: true, skipped: "没有新记录", seen: allRows.length };

  const newest = fresh[fresh.length - 1];
  const advance = () => writeCursor(env, newest.key, newest.at);

  const picked = all ? fresh : fresh.filter((r) => ABNORMAL.has(r.meta && r.meta.status));
  if (picked.length === 0) {
    await advance();
    return { ok: true, skipped: "本轮无异常", checked: fresh.length, seen: allRows.length };
  }

  const batch = picked.slice(0, MAX_PER_PUSH);
  const rest = picked.length - batch.length;
  const payload = buildCard(
    batch,
    `${fmtTime(batch[0].at)} — ${fmtTime(batch[batch.length - 1].at)} · ${all ? "全量" : "仅异常"}${rest > 0 ? ` · 另有 ${rest} 条留待下一轮` : ""}`
  );
  await push(env, payload);
  await advance();
  return { ok: true, pushed: batch.length, rest, mode: all ? "all" : "abnormal" };
}

export { runPush, buildCard, ABNORMAL };
