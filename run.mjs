#!/usr/bin/env node
/**
 * run.mjs — 在 GitHub Actions 里执行签到台的 scheduled
 *
 * 用法：
 *   node run.mjs
 *
 * 这是 checkin 的可选运行方式之一。另一个是跑在 Cloudflare Worker 上。
 * 两份代码完全一样 —— index.js 是标准 Worker 模块，只依赖 fetch，
 * 没有用到 caches / waitUntil / DurableObject 这些 Cloudflare 独有的东西。
 *
 * ===============================================================
 * 为什么能搬（而 dy-cookie-proxy 不能）
 * ===============================================================
 *
 * 签到流程是「读锁 → 写锁 → 跑签到 → 写日志」，全程在单次调用内完成。
 *
 * Cloudflare KV 的 REST API 有约 54 秒的写后读延迟，理论上会让锁失效：
 *   实例 A 写锁 → 实例 B 读不到锁 → 两个都在跑 → 重复签到
 *
 * 这里有两道防线：
 *   1. KvShim 的 writeCache —— 同一进程内写完立刻能读到
 *   2. workflow 的 concurrency —— 保证同一时刻只有一个实例在跑
 *
 * 所以锁即使跨进程失效也无害，因为根本不会有第二个进程。
 *
 * 对比 dy-cookie-proxy：它的限流计数是「读 → 判断 → +1 → 写回」，
 * 而流量来自不同时间的不同请求，写缓存帮不上忙，必须留在 Cloudflare。
 */

import { makeEnv } from './_shared/kv-shim.mjs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// ===============================================================
// env 需求声明
// ===============================================================
const KV_SPEC = {
  CHECKIN_KV: 'CHECKIN_KV_ID',
};

const VARS = {
  // 管理面板口令。签到流程本身不需要，但 runTick 可能会读它
  PASSWORD: { from: 'CHECKIN_PASSWORD' },
  // 单轮允许的子请求预算，不配就用代码里的默认值
  BUDGET_SUBREQUESTS: { from: 'BUDGET_SUBREQUESTS' },
};

async function main() {
  let env;
  try {
    env = makeEnv(KV_SPEC, VARS, { writeCache: true });
  } catch (e) {
    const msg = e.message;
    console.error('[配置错误] ' + msg);
    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          `## checkin\n\n- 结果: ❌ 配置错误\n- 原因: ${msg}\n\n`);
      } catch { /* 忽略 */ }
    }
    process.exit(1);
  }

  const entry = path.resolve('index.js');
  if (!fs.existsSync(entry)) {
    console.error('找不到 index.js');
    process.exit(1);
  }

  const pending = [];
  const ctx = {
    waitUntil(p) {
      if (p && typeof p.then === 'function') pending.push(p);
    },
    passThroughOnException() { /* noop */ },
  };

  // 模拟 Cloudflare 的 ScheduledController
  const controller = {
    scheduledTime: Date.now(),
    cron: process.env.GITHUB_EVENT_CRON || 'actions',
  };

  const t0 = Date.now();
  let failed = false;
  let errMsg = '';

  try {
    const mod = await import(pathToFileURL(entry).href);
    const handler = mod.default && mod.default.scheduled;
    if (typeof handler !== 'function') {
      throw new Error('index.js 没有导出 scheduled 处理函数');
    }
    await handler(controller, env, ctx);
    if (pending.length) await Promise.allSettled(pending);
  } catch (e) {
    failed = true;
    errMsg = e && e.stack ? e.stack : String(e);
    console.error('执行失败: ' + errMsg);
  }

  const ms = Date.now() - t0;

  const summary = [
    '## checkin',
    '',
    `- 结果: ${failed ? '❌ 失败' : '✅ 成功'}`,
    `- 耗时: ${ms} ms`,
    `- 触发: ${controller.cron}`,
    `- 时间: ${new Date().toISOString()}`,
  ];
  if (failed) summary.push('', '```', errMsg.slice(0, 1200), '```');

  const text = summary.join('\n');
  console.log('\n' + text);

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n\n');
    } catch { /* 忽略 */ }
  }

  process.exit(failed ? 1 : 0);
}

// 只有直接执行时才跑；被 import 时只导出函数，方便测试
const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main();
}

export { main, KV_SPEC, VARS };
