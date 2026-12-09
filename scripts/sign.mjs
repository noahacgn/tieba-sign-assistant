import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const APP_HOST = "https://tiebac.baidu.com";
export const WEB_HOST = "https://tieba.baidu.com";
export const CLIENT_VERSION = "12.64.1.1";
export const SIGN_SUFFIX = "tiebaclient!!!";
export const MAX_RN = 200;
export const MAX_PAGES = 100;
export const PAGE_SLEEP_MS = 200;
export const SIGN_SLEEP_MS = 600;
export const RETRY_SLEEP_MS = 1200;
export const RETRY_ROUND_DELAY_MS = 3000;
export const REQUEST_TIMEOUT_MS = 15000;
export const MAX_REQUEST_ATTEMPTS = 2;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

export class TiebaError extends Error {
  constructor(message, { code = "UNKNOWN", auth = false, raw = "" } = {}) {
    super(message);
    this.name = "TiebaError";
    this.code = code;
    this.auth = auth;
    this.raw = raw;
  }
}

export function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function md5(input) {
  return createHash("md5").update(input, "utf8").digest("hex");
}

export function signParams(pairs) {
  const body = pairs.map(([k, v]) => `${k}=${v}`).join("") + SIGN_SUFFIX;
  return md5(body);
}

export function truncate(str, max = 300) {
  if (typeof str !== "string") return "";
  return str.length > max ? `${str.slice(0, max)}...(${str.length} chars)` : str;
}

export function parseBdussList(rawValue) {
  if (typeof rawValue !== "string") return [];
  const seen = new Set();
  const list = [];
  for (const line of rawValue.split(/[\r\n]+/)) {
    let cleaned = line.trim();
    if (!cleaned) continue;
    if (/^bduss=/i.test(cleaned)) {
      cleaned = cleaned.replace(/^bduss=/i, "").replace(/;+$/, "").trim();
    }
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    list.push(cleaned);
  }
  return list;
}

export function parseBooleanFlag(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function redactText(text, secrets = [], forumNames = []) {
  let result = String(text ?? "");
  for (const secret of secrets) {
    if (secret) {
      result = result.split(secret).join("***");
    }
  }
  for (const name of forumNames) {
    if (name) {
      result = result.split(name).join("[贴吧已隐藏]");
    }
  }
  return result;
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

export async function requestJson({
  method,
  url,
  body,
  headers = {},
  bduss,
  ctx = "请求",
  timeoutMs = REQUEST_TIMEOUT_MS,
  maxAttempts = MAX_REQUEST_ATTEMPTS,
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      let currentUrl = url;
      let resp;
      for (let hop = 0; hop <= 2; hop++) {
        resp = await fetchImpl(currentUrl, {
          method,
          body,
          headers: {
            Accept: "application/json, text/plain, */*",
            "User-Agent": DEFAULT_USER_AGENT,
            Cookie: `BDUSS=${bduss}`,
            ...headers,
          },
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers?.get?.("location");
          if (!location || hop === 2) {
            throw new TiebaError(`${ctx}：接口返回意外重定向 (HTTP ${resp.status})`, {
              code: `HTTP_${resp.status}`,
            });
          }
          const nextUrl = new URL(location, currentUrl);
          const prevUrl = new URL(currentUrl);
          if (nextUrl.origin !== prevUrl.origin) {
            throw new TiebaError(
              `${ctx}：接口触发跨源或协议降级重定向 (HTTP ${resp.status} -> ${nextUrl.origin})`,
              { code: `REDIRECT_${resp.status}` },
            );
          }
          currentUrl = nextUrl.toString();
          continue;
        }
        break;
      }

      const text = await resp.text();

      if (isRetryableStatus(resp.status)) {
        lastError = new TiebaError(`${ctx}：服务端返回 HTTP ${resp.status}`, {
          code: `HTTP_${resp.status}`,
          raw: truncate(text),
        });
        if (attempt < maxAttempts) {
          await sleepImpl(500 * attempt);
          continue;
        }
        throw lastError;
      }

      try {
        return { status: resp.status, text, data: JSON.parse(text) };
      } catch {
        throw new TiebaError(`${ctx}：返回内容非 JSON (HTTP ${resp.status})`, {
          code: "INVALID_JSON",
          raw: truncate(text),
        });
      }
    } catch (err) {
      if (err instanceof TiebaError) {
        throw err;
      }
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      lastError = new TiebaError(
        `${ctx}：${isTimeout ? "请求超时" : `网络错误 (${err?.message || "unknown"})`}`,
        { code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR" },
      );
      if (attempt < maxAttempts) {
        await sleepImpl(500 * attempt);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

export async function getTbs(bduss, opts = {}) {
  const { data } = await requestJson({
    method: "GET",
    url: `${WEB_HOST}/dc/common/tbs`,
    headers: {
      "X-Requested-With": "XMLHttpRequest",
    },
    bduss,
    ctx: "获取 tbs",
    ...opts,
  });
  if (!data || Number(data.is_login) !== 1 || !data.tbs) {
    throw new TiebaError("获取 tbs 失败，可能 BDUSS 无效或已过期", {
      code: "AUTH_FAILED",
      auth: true,
    });
  }
  return String(data.tbs);
}

export async function multiSign(bduss, opts = {}) {
  const form = new URLSearchParams();
  form.append("_client_version", CLIENT_VERSION);
  form.append("subapp_type", "hybrid");

  try {
    const { data, text } = await requestJson({
      method: "POST",
      url: `${WEB_HOST}/c/c/forum/msign`,
      body: form.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Subapp-Type": "hybrid",
      },
      bduss,
      ctx: "一键签到",
      ...opts,
    });

    const errorCode = Number(data?.error_code || 0);
    if (errorCode !== 0) {
      return {
        ok: false,
        code: String(errorCode),
        reason: data?.error_msg || `error_code=${errorCode}`,
        raw: truncate(text),
      };
    }

    const errno = Number(data?.error?.errno || 0);
    if (errno !== 0) {
      const msg = data?.error?.errmsg || data?.error?.usermsg || `errno=${errno}`;
      return {
        ok: false,
        code: String(errno),
        rateLimited: errno === 340011 || errno === 340016,
        reason: msg,
        raw: truncate(text),
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: err instanceof TiebaError ? err.code : "MSIGN_ERROR",
      reason: err?.message || String(err),
      raw: err instanceof TiebaError ? err.raw : "",
    };
  }
}

export async function fetchFollowForums(bduss, tbs, opts = {}) {
  const sleepImpl = opts.sleepImpl || defaultSleep;
  const pageSleepMs = opts.pageSleepMs ?? PAGE_SLEEP_MS;
  const log = opts.log || (() => {});

  const seenForums = new Set();
  const unsigned = [];
  let totalForums = 0;

  for (let page = 1; page <= MAX_PAGES; page++) {
    const form = new URLSearchParams();
    form.append("tbs", tbs);
    form.append("sort_type", "3");
    form.append("call_from", "3");
    form.append("page_no", String(page));
    form.append("res_num", String(MAX_RN));

    const { data, text } = await requestJson({
      method: "POST",
      url: `${WEB_HOST}/c/f/forum/forumGuide`,
      body: form.toString(),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Subapp-Type": "hybrid",
      },
      bduss,
      ctx: `获取关注列表第 ${page} 页`,
      ...opts,
    });

    const errorCode = Number(data?.error_code || 0);
    if (errorCode !== 0) {
      throw new TiebaError(`获取关注列表失败：${data?.error_msg || errorCode} (code=${errorCode})`, {
        code: String(errorCode),
        raw: truncate(text),
      });
    }

    const forums = Array.isArray(data?.like_forum) ? data.like_forum : [];
    let pageUnique = 0;
    let pageUnsigned = 0;
    for (const forum of forums) {
      const name = forum?.forum_name ? String(forum.forum_name) : "";
      if (!name || seenForums.has(name)) continue;
      seenForums.add(name);
      totalForums++;
      pageUnique++;
      if (Number(forum?.is_sign) !== 1) {
        unsigned.push(name);
        pageUnsigned++;
      }
    }

    log(`关注列表第 ${page} 页：共 ${pageUnique} 个贴吧，待补签 ${pageUnsigned} 个`);

    const hasMore =
      parseBooleanFlag(data?.like_forum_has_more) || Number(data?.like_forum_has_more) > 0;
    if (!hasMore || forums.length === 0) break;
    if (pageSleepMs > 0) await sleepImpl(pageSleepMs);
  }

  return { totalForums, unsigned };
}

export async function signOne(bduss, tbs, fname, opts = {}) {
  const pairs = [
    ["BDUSS", bduss],
    ["_client_version", CLIENT_VERSION],
    ["kw", fname],
    ["tbs", tbs],
  ];
  const sign = signParams(pairs);
  const form = new URLSearchParams();
  for (const [k, v] of pairs) form.append(k, v);
  form.append("sign", sign);

  const { data, text } = await requestJson({
    method: "POST",
    url: `${APP_HOST}/c/c/forum/sign`,
    body: form.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    bduss,
    ctx: "贴吧签到",
    ...opts,
  });

  const errorCode = Number(data?.error_code || 0);
  if (errorCode !== 0) {
    const errorMsg = String(data?.error_msg || errorCode);
    if (errorCode === 160002 || errorMsg.includes("重复") || errorMsg.includes("已经签")) {
      return { status: "skipped", code: String(errorCode), reason: errorMsg };
    }
    throw new TiebaError(`${errorMsg} (code=${errorCode})`, {
      code: String(errorCode),
      raw: truncate(text),
    });
  }

  const bonus = Number(data?.user_info?.sign_bonus_point || 0);
  if (bonus === 0) {
    return {
      status: "skipped",
      code: "BONUS_ZERO",
      reason: "sign_bonus_point 为 0（重复签到或频控）",
    };
  }

  return { status: "success", bonus };
}

function formatErrorForLog(err, { verbose, secrets, fname }) {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const base = verbose
    ? redactText(rawMessage, secrets)
    : redactText(rawMessage, secrets, fname ? [fname] : []);
  if (verbose && err instanceof TiebaError && err.raw) {
    return `${base} | raw=${redactText(err.raw, secrets)}`;
  }
  return base;
}

export async function signAccount(bduss, index, options = {}) {
  const {
    verbose = false,
    secrets = [bduss],
    fetchImpl = fetch,
    sleepImpl = defaultSleep,
    pageSleepMs = PAGE_SLEEP_MS,
    signSleepMs = SIGN_SLEEP_MS,
    retrySleepMs = RETRY_SLEEP_MS,
    retryRoundDelayMs = RETRY_ROUND_DELAY_MS,
    timeoutMs = REQUEST_TIMEOUT_MS,
    maxAttempts = MAX_REQUEST_ATTEMPTS,
    logger = console.log,
  } = options;

  const label = `账号 #${index + 1}`;
  const log = (msg) => logger(`[${label}] ${redactText(msg, secrets)}`);
  const reqOpts = { fetchImpl, sleepImpl, timeoutMs, maxAttempts };

  const result = {
    label,
    ok: false,
    authFailed: false,
    fatalError: "",
    msignStatus: "未执行",
    totalForums: 0,
    alreadySigned: 0,
    success: 0,
    skipped: 0,
    failed: 0,
    failureDetails: [],
    errorCounts: {},
  };

  log("开始签到流程");

  try {
    const tbs = await getTbs(bduss, reqOpts);
    log("tbs 获取成功");

    const msignRes = await multiSign(bduss, reqOpts);
    if (msignRes.ok) {
      result.msignStatus = "成功";
      log("网页一键签到完成");
    } else if (msignRes.rateLimited) {
      result.msignStatus = `限速降级 (${msignRes.code})`;
      log(`一键签到触发限速 (errno=${msignRes.code})，自动降级为逐吧签到`);
    } else {
      result.msignStatus = `降级 (${msignRes.code})`;
      const detail = verbose && msignRes.raw ? ` | raw=${msignRes.raw}` : "";
      log(`一键签到未完成 (${msignRes.reason})，降级为逐吧签到${detail}`);
    }

    const { totalForums, unsigned } = await fetchFollowForums(bduss, tbs, {
      ...reqOpts,
      pageSleepMs,
      log,
    });

    result.totalForums = totalForums;
    result.alreadySigned = Math.max(0, totalForums - unsigned.length);
    log(`共关注 ${totalForums} 个贴吧，已签/一键覆盖 ${result.alreadySigned} 个，待逐吧补签 ${unsigned.length} 个`);

    const retryQueue = [];
    for (let i = 0; i < unsigned.length; i++) {
      const fname = unsigned[i];
      if (signSleepMs > 0) await sleepImpl(signSleepMs);
      try {
        const res = await signOne(bduss, tbs, fname, reqOpts);
        if (res.status === "success") {
          result.success++;
          if (verbose) log(`✓ 签到成功：${fname} (+${res.bonus})`);
        } else {
          result.skipped++;
          if (verbose) log(`⟳ 已签/跳过：${fname} -> ${res.reason}`);
        }
      } catch (err) {
        retryQueue.push(fname);
        if (verbose) {
          log(`⚠ 首次失败，稍后重试：${fname} -> ${formatErrorForLog(err, { verbose, secrets, fname })}`);
        }
      }
    }

    if (retryQueue.length > 0) {
      log(`第 1 轮完成，${retryQueue.length} 个贴吧准备补签重试...`);
      if (retryRoundDelayMs > 0) await sleepImpl(retryRoundDelayMs);

      for (const fname of retryQueue) {
        if (retrySleepMs > 0) await sleepImpl(retrySleepMs);
        try {
          const res = await signOne(bduss, tbs, fname, reqOpts);
          if (res.status === "success") {
            result.success++;
            if (verbose) log(`✓ 重试成功：${fname} (+${res.bonus})`);
          } else {
            result.skipped++;
            if (verbose) log(`⟳ 重试跳过：${fname} -> ${res.reason}`);
          }
        } catch (err) {
          result.failed++;
          const sanitizedReason = formatErrorForLog(err, { verbose: false, secrets, fname });
          result.errorCounts[sanitizedReason] = (result.errorCounts[sanitizedReason] || 0) + 1;
          if (verbose) {
            const verboseReason = formatErrorForLog(err, { verbose: true, secrets, fname });
            result.failureDetails.push(`${fname}：${verboseReason}`);
            log(`✗ 重试仍失败：${fname} -> ${verboseReason}`);
          }
        }
      }
    }

    result.ok = result.failed === 0;
    log(
      `签到结束：关注 ${result.totalForums}，已签/一键 ${result.alreadySigned}，逐吧成功 ${result.success}，跳过 ${result.skipped}，失败 ${result.failed}`,
    );

    if (!verbose && result.failed > 0) {
      const reasons = Object.entries(result.errorCounts)
        .map(([reason, count]) => `${reason} × ${count}`)
        .join("；");
      log(`失败原因汇总：${reasons}`);
    }
  } catch (err) {
    result.ok = false;
    result.authFailed = Boolean(err instanceof TiebaError && err.auth);
    result.fatalError = formatErrorForLog(err, { verbose, secrets });
    log(`流程中断：${result.fatalError}`);
  }

  return result;
}

export function formatBeijingTime(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `${formatter.format(date)} (UTC+8)`;
}

export function buildSummaryMarkdown(results, { verbose = false, now = new Date() } = {}) {
  const lines = [
    "## 百度贴吧自动签到报告",
    "",
    `- 运行时间：${formatBeijingTime(now)}`,
    `- 日志模式：${verbose ? "详细模式（含贴吧名称）" : "隐私模式（隐藏贴吧名称）"}`,
    "",
  ];

  if (results.length === 0) {
    lines.push("> ⚠️ 未检测到有效的 `BDUSS` 配置，请在仓库 `Settings → Secrets and variables → Actions` 中添加 `BDUSS` Secret。");
    return `${lines.join("\n")}\n`;
  }

  lines.push("| 账号 | 状态 | 一键签到 | 关注总数 | 一键/已签 | 逐吧成功 | 跳过/频控 | 失败 |");
  lines.push("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |");

  for (const r of results) {
    const statusText = r.ok
      ? "✅ 成功"
      : r.authFailed
        ? "❌ BDUSS 失效"
        : r.fatalError
          ? "❌ 中断"
          : "⚠️ 部分失败";
    lines.push(
      `| ${r.label} | ${statusText} | ${r.msignStatus} | ${r.totalForums} | ${r.alreadySigned} | ${r.success} | ${r.skipped} | ${r.failed} |`,
    );
  }

  const issueLines = [];
  for (const r of results) {
    if (r.fatalError) {
      issueLines.push(`- **${r.label}**：${r.fatalError}`);
    } else if (r.failed > 0) {
      if (verbose && r.failureDetails.length > 0) {
        issueLines.push(`- **${r.label}**（${r.failed} 个失败）：${r.failureDetails.join("；")}`);
      } else {
        const grouped = Object.entries(r.errorCounts)
          .map(([reason, count]) => `${reason} × ${count}`)
          .join("；");
        issueLines.push(`- **${r.label}**（${r.failed} 个失败）：${grouped}`);
      }
    }
  }

  if (issueLines.length > 0) {
    lines.push("", "### 异常摘要", "", ...issueLines);
  }

  return `${lines.join("\n")}\n`;
}

export async function runAllAccounts(rawBduss, options = {}) {
  const verbose = parseBooleanFlag(options.verbose);
  const logger = options.logger || console.log;
  const bdussList = parseBdussList(rawBduss);

  if (bdussList.length === 0) {
    logger("错误：未配置有效的 BDUSS。请在 GitHub Repository Secrets 中添加名为 BDUSS 的密钥。");
    return {
      ok: false,
      results: [],
      summary: buildSummaryMarkdown([], { verbose, now: options.now }),
    };
  }

  logger(`检测到 ${bdussList.length} 个账号，当前为${verbose ? "详细模式" : "隐私模式"}`);

  const results = [];
  for (let i = 0; i < bdussList.length; i++) {
    const res = await signAccount(bdussList[i], i, {
      ...options,
      verbose,
      secrets: bdussList,
      logger,
    });
    results.push(res);
  }

  const allOk = results.every((r) => r.ok);
  const summary = buildSummaryMarkdown(results, { verbose, now: options.now });

  return { ok: allOk, results, summary };
}

async function main() {
  const verbose = parseBooleanFlag(process.env.VERBOSE_LOG);
  const { ok, summary } = await runAllAccounts(process.env.BDUSS || "", { verbose });

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    try {
      appendFileSync(summaryPath, summary, "utf8");
    } catch (err) {
      console.error(`写入 GITHUB_STEP_SUMMARY 失败：${err?.message || err}`);
    }
  }

  if (!ok) {
    process.exitCode = 1;
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
