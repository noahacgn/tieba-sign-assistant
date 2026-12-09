import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLIENT_VERSION,
  md5,
  parseBdussList,
  parseBooleanFlag,
  runAllAccounts,
  signParams,
} from "./sign.mjs";

const noSleep = async () => {};

function jsonResponse(payload, status = 200) {
  return {
    status,
    async text() {
      return typeof payload === "string" ? payload : JSON.stringify(payload);
    },
  };
}

test("md5 与 signParams 与移动端协议签名一致（含中文吧名）", () => {
  assert.equal(md5("abc"), "900150983cd24fb0d6963f7d28e17f72");
  const pairs = [
    ["BDUSS", "test_bduss_123"],
    ["_client_version", CLIENT_VERSION],
    ["kw", "贴吧测试"],
    ["tbs", "tbs_value"],
  ];
  const expected = md5(
    `BDUSS=test_bduss_123_client_version=${CLIENT_VERSION}kw=贴吧测试tbs=tbs_valuetiebaclient!!!`,
  );
  assert.equal(signParams(pairs), expected);
  assert.equal(expected.length, 32);
});

test("parseBdussList 支持单账号、多行多账号、Cookie 片段清洗与去重", () => {
  assert.deepEqual(parseBdussList(""), []);
  assert.deepEqual(parseBdussList("   \n  "), []);
  assert.deepEqual(parseBdussList("abc123"), ["abc123"]);
  assert.deepEqual(
    parseBdussList("  token_a  \r\n\nBDUSS=token_b;\n token_a \nbduss=token_c;; "),
    ["token_a", "token_b", "token_c"],
  );
  assert.equal(parseBooleanFlag("true"), true);
  assert.equal(parseBooleanFlag("false"), false);
  assert.equal(parseBooleanFlag(true), true);
  assert.equal(parseBooleanFlag(undefined), false);
});

test("正常完整流程：分页去重、一键签到、逐吧签到，且默认隐私模式不泄露吧名和 BDUSS", async () => {
  const secretBduss = "SUPER_SECRET_BDUSS_TOKEN_001";
  const secretForum1 = "某隐私大学吧";
  const secretForum2 = "某隐私城市吧";
  const secretForum3 = "已签到隐私吧";

  const signedKwList = [];
  const logs = [];

  const mockFetch = async (url, init) => {
    assert.equal(init.headers.Cookie, `BDUSS=${secretBduss}`);

    if (url.endsWith("/dc/common/tbs")) {
      assert.equal(init.headers["X-Requested-With"], "XMLHttpRequest");
      assert.equal(init.redirect, "manual");
      return jsonResponse({ is_login: 1, tbs: "tbs_001" });
    }
    if (url.endsWith("/c/c/forum/msign")) {
      return jsonResponse({ error_code: "0", error: { errno: 0 } });
    }
    if (url.endsWith("/c/f/forum/forumGuide")) {
      const params = new URLSearchParams(init.body);
      const page = params.get("page_no");
      if (page === "1") {
        return jsonResponse({
          error_code: "0",
          like_forum_has_more: 1,
          like_forum: [
            { forum_name: secretForum3, is_sign: 1 },
            { forum_name: secretForum1, is_sign: 0 },
          ],
        });
      }
      return jsonResponse({
        error_code: "0",
        like_forum_has_more: 0,
        like_forum: [
          // 跨页重复项应被去重
          { forum_name: secretForum1, is_sign: 0 },
          { forum_name: secretForum2, is_sign: "0" },
        ],
      });
    }
    if (url.endsWith("/c/c/forum/sign")) {
      const params = new URLSearchParams(init.body);
      const kw = params.get("kw");
      signedKwList.push(kw);
      assert.equal(
        params.get("sign"),
        signParams([
          ["BDUSS", secretBduss],
          ["_client_version", CLIENT_VERSION],
          ["kw", kw],
          ["tbs", "tbs_001"],
        ]),
      );
      if (kw === secretForum1) {
        return jsonResponse({ error_code: "0", user_info: { sign_bonus_point: 8 } });
      }
      return jsonResponse({ error_code: "0", user_info: { sign_bonus_point: 0 } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await runAllAccounts(secretBduss, {
    verbose: false,
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: (msg) => logs.push(msg),
    now: new Date("2026-12-09T00:23:00Z"),
  });

  assert.equal(res.ok, true);
  assert.deepEqual(signedKwList, [secretForum1, secretForum2]);
  assert.equal(res.results[0].totalForums, 3);
  assert.equal(res.results[0].alreadySigned, 1);
  assert.equal(res.results[0].success, 1);
  assert.equal(res.results[0].skipped, 1);
  assert.equal(res.results[0].failed, 0);

  const combinedOutput = `${logs.join("\n")}\n${res.summary}`;
  for (const sensitive of [secretBduss, secretForum1, secretForum2, secretForum3]) {
    assert.equal(
      combinedOutput.includes(sensitive),
      false,
      `隐私模式不应泄露敏感信息: ${sensitive}`,
    );
  }
});

test("一键签到触发限速降级 + HTTP 500 重试 + 末尾补签轮次重试成功", async () => {
  const bduss = "BDUSS_RETRY_TEST";
  let forumGuideCalls = 0;
  let flakyForumAttempts = 0;
  const logs = [];

  const mockFetch = async (url, init) => {
    if (url.endsWith("/dc/common/tbs")) {
      return jsonResponse({ is_login: 1, tbs: "tbs_retry" });
    }
    if (url.endsWith("/c/c/forum/msign")) {
      return jsonResponse({
        error_code: "0",
        error: { errno: 340011, errmsg: "签得太快了" },
      });
    }
    if (url.endsWith("/c/f/forum/forumGuide")) {
      forumGuideCalls++;
      if (forumGuideCalls === 1) {
        return jsonResponse("Internal Server Error", 500);
      }
      return jsonResponse({
        error_code: "0",
        like_forum_has_more: false,
        like_forum: [{ forum_name: "波动测试吧", is_sign: 0 }],
      });
    }
    if (url.endsWith("/c/c/forum/sign")) {
      flakyForumAttempts++;
      if (flakyForumAttempts === 1) {
        return jsonResponse({ error_code: "340006", error_msg: "服务器开小差" });
      }
      return jsonResponse({ error_code: "0", user_info: { sign_bonus_point: 6 } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await runAllAccounts(bduss, {
    verbose: false,
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: (msg) => logs.push(msg),
  });

  assert.equal(res.ok, true);
  assert.equal(forumGuideCalls, 2);
  assert.equal(flakyForumAttempts, 2);
  assert.equal(res.results[0].msignStatus, "限速降级 (340011)");
  assert.equal(res.results[0].success, 1);
  assert.equal(res.results[0].failed, 0);
});

test("多账号隔离：账号 1 过期不影响账号 2 签到，且整体返回失败触发告警", async () => {
  const expiredBduss = "BDUSS_EXPIRED_ACC1";
  const validBduss = "BDUSS_VALID_ACC2";
  const logs = [];

  const mockFetch = async (url, init) => {
    const isAcc1 = init.headers.Cookie === `BDUSS=${expiredBduss}`;
    if (url.endsWith("/dc/common/tbs")) {
      return isAcc1
        ? jsonResponse({ is_login: 0, tbs: "" })
        : jsonResponse({ is_login: 1, tbs: "tbs_acc2" });
    }
    if (url.endsWith("/c/c/forum/msign")) {
      return jsonResponse({ error_code: "0", error: { errno: 0 } });
    }
    if (url.endsWith("/c/f/forum/forumGuide")) {
      return jsonResponse({
        error_code: "0",
        like_forum_has_more: 0,
        like_forum: [{ forum_name: "正常吧", is_sign: 1 }],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await runAllAccounts(`${expiredBduss}\n${validBduss}`, {
    verbose: false,
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: (msg) => logs.push(msg),
  });

  assert.equal(res.ok, false);
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].authFailed, true);
  assert.equal(res.results[0].ok, false);
  assert.equal(res.results[1].ok, true);
  assert.equal(res.results[1].alreadySigned, 1);
  assert.match(res.summary, /❌ BDUSS 失效/);
  assert.match(res.summary, /✅ 成功/);
  assert.equal(res.summary.includes(expiredBduss), false);
  assert.equal(res.summary.includes(validBduss), false);
});

test("重试后仍失败：隐私模式隐去吧名，详细模式打印吧名但始终脱敏 BDUSS", async () => {
  const bduss = "BDUSS_FAIL_SENSITIVE_XYZ";
  const secretForum = "秘密失败吧";

  const makeMockFetch = () => async (url) => {
    if (url.endsWith("/dc/common/tbs")) {
      return jsonResponse({ is_login: 1, tbs: "tbs_fail" });
    }
    if (url.endsWith("/c/c/forum/msign")) {
      return jsonResponse({ error_code: "0", error: { errno: 0 } });
    }
    if (url.endsWith("/c/f/forum/forumGuide")) {
      return jsonResponse({
        error_code: "0",
        like_forum_has_more: 0,
        like_forum: [{ forum_name: secretForum, is_sign: 0 }],
      });
    }
    if (url.endsWith("/c/c/forum/sign")) {
      return jsonResponse({
        error_code: "340008",
        error_msg: `${secretForum} 暂不可签到 (${bduss})`,
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const quietLogs = [];
  const quietRes = await runAllAccounts(bduss, {
    verbose: false,
    fetchImpl: makeMockFetch(),
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: (msg) => quietLogs.push(msg),
  });

  assert.equal(quietRes.ok, false);
  assert.equal(quietRes.results[0].failed, 1);
  const quietAll = `${quietLogs.join("\n")}\n${quietRes.summary}`;
  assert.equal(quietAll.includes(secretForum), false);
  assert.equal(quietAll.includes(bduss), false);
  assert.match(quietAll, /\[贴吧已隐藏\]/);

  const verboseLogs = [];
  const verboseRes = await runAllAccounts(bduss, {
    verbose: true,
    fetchImpl: makeMockFetch(),
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: (msg) => verboseLogs.push(msg),
  });

  assert.equal(verboseRes.ok, false);
  const verboseAll = `${verboseLogs.join("\n")}\n${verboseRes.summary}`;
  assert.equal(verboseAll.includes(secretForum), true);
  assert.equal(verboseAll.includes(bduss), false);
});

test("一键签到网络异常自动降级 + 160002 已签跳过", async () => {
  const bduss = "BDUSS_MSIGN_FALLBACK";

  const mockFetch = async (url) => {
    if (url.endsWith("/dc/common/tbs")) {
      return jsonResponse({ is_login: 1, tbs: "tbs_fallback" });
    }
    if (url.endsWith("/c/c/forum/msign")) {
      throw new TypeError("fetch failed");
    }
    if (url.endsWith("/c/f/forum/forumGuide")) {
      return jsonResponse({
        error_code: "0",
        like_forum_has_more: 0,
        like_forum: [{ forum_name: "已签吧", is_sign: 0 }],
      });
    }
    if (url.endsWith("/c/c/forum/sign")) {
      return jsonResponse({ error_code: "160002", error_msg: "亲，你之前已经签过了" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await runAllAccounts(bduss, {
    verbose: false,
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
    pageSleepMs: 0,
    signSleepMs: 0,
    retrySleepMs: 0,
    retryRoundDelayMs: 0,
    logger: () => {},
  });

  assert.equal(res.ok, true);
  assert.equal(res.results[0].msignStatus, "降级 (NETWORK_ERROR)");
  assert.equal(res.results[0].skipped, 1);
  assert.equal(res.results[0].failed, 0);
});

test("遇到跨协议降级重定向时显式报错，不静默丢失 Cookie", async () => {
  const res = await runAllAccounts("BDUSS_REDIRECT_TEST", {
    verbose: false,
    fetchImpl: async () => ({
      status: 301,
      headers: new Headers({ location: "http://tieba.baidu.com/dc/common/tbs?red_tag=1" }),
      async text() {
        return "";
      },
    }),
    sleepImpl: noSleep,
    logger: () => {},
  });

  assert.equal(res.ok, false);
  assert.equal(res.results[0].authFailed, false);
  assert.match(res.results[0].fatalError, /跨源或协议降级重定向/);
});

test("CLI 直接运行：未配置 BDUSS 时返回非零退出码并写入 GITHUB_STEP_SUMMARY", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tieba-sign-test-"));
  const summaryFile = path.join(tmpDir, "summary.md");
  try {
    assert.throws(
      () => {
        execFileSync(process.execPath, ["scripts/sign.mjs"], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            BDUSS: "",
            GITHUB_STEP_SUMMARY: summaryFile,
          },
          stdio: "pipe",
        });
      },
      (err) => err.status === 1,
    );

    const summaryContent = readFileSync(summaryFile, "utf8");
    assert.match(summaryContent, /未检测到有效的 `BDUSS` 配置/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
