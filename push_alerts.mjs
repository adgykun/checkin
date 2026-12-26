#!/usr/bin/env node
/**
 * push_alerts.mjs — 在签到完成后检查异常并推飞书
 *
 * 用法：node push_alerts.mjs
 * 依赖与 checkin/run.mjs 完全相同的 CF_API_TOKEN / CF_ACCOUNT_ID / CHECKIN_KV_ID，
 * 另外可选 FEISHU_WEBHOOK（未配置则静默跳过）。
 */

import { makeEnv } from './_shared/kv-shim.mjs';
import { runPush } from './push_alerts_lib.mjs';

const env = makeEnv(
  { CHECKIN_KV: 'CHECKIN_KV_ID' },
  { FEISHU_WEBHOOK: { required: false } },
  { writeCache: true }
);

if (!env.FEISHU_WEBHOOK) {
  console.log('push ok {"ok":true,"skipped":"FEISHU_WEBHOOK 未配置"}');
  process.exit(0);
}

const result = await runPush(env, {});
console.log('push ok', JSON.stringify(result));
