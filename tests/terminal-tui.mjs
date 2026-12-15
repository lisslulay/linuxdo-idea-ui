// npm install --no-save --package-lock=false playwright; npx playwright install chromium
// node --test tests/terminal-tui.mjs (CHROMIUM_PATH may select an installed Chromium)
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const script = process.env.TUI_SCRIPT || fileURLToPath(new URL("../linuxdo-terminal.user.js", import.meta.url));

async function withPage(t, handler, body) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript({ path: script });
  await page.route("https://linux.do/**", (route) => {
    if (route.request().isNavigationRequest()) {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="csrf-token" content="fixture-token"><div id="current-user"><a href="/u/fixture">fixture</a></div>' });
    }
    return handler(route, new URL(route.request().url()));
  });
  await body(page);
  assert.deepEqual(errors, []);
}

test("TUI 铃铛安静地加载消息，单条忽略失败不丢通知，成功后同步未读", async (t) => {
  let writes = 0;
  const notifications = [
    { id: 31, read: false, topic_id: 101, slug: "fixture", post_number: 4, data: { topic_title: "测试 <消息>", display_username: "alice" } },
    { id: 32, read: false, data: { display_username: "bob" } },
  ];
  await withPage(t, async (route, url) => {
    if (url.pathname === "/notifications/totals.json") {
      return route.fulfill({ json: { unread_notifications: notifications.filter((row) => !row.read).length } });
    }
    if (url.pathname === "/notifications") {
      assert.equal(url.searchParams.get("silent"), "true");
      return route.fulfill({ json: { notifications } });
    }
    if (url.pathname === "/notifications/read") {
      assert.equal(route.request().method(), "PUT");
      assert.equal(route.request().headers()["x-csrf-token"], "fixture-token");
      assert.equal(url.searchParams.get("id"), "31");
      if (++writes === 1) return route.fulfill({ status: 403, json: { errors: ["fixture"] } });
      notifications[0].read = true;
      return route.fulfill({ json: { success: "OK" } });
    }
    if (url.pathname === "/notifications/mark-read") {
      assert.equal(route.request().method(), "PUT");
      assert.equal(route.request().headers()["x-csrf-token"], "fixture-token");
      assert.equal(url.searchParams.has("id"), false);
      notifications.forEach((row) => { row.read = true; });
      writes++;
      return route.fulfill({ json: { success: "OK" } });
    }
    return route.fulfill({ json: { topic_list: { topics: [] } } });
  }, async (page) => {
    await page.goto("https://linux.do/latest");
    const bell = page.getByRole("button", { name: /消息通知/ });
    await bell.click({ timeout: 3000 });
    const panel = page.getByRole("region", { name: "我的消息" });
    const ignore = panel.getByRole("button", { name: "忽略", exact: true }).first();
    const link = panel.getByRole("link", { name: /测试 <消息>/ });
    assert.equal(await link.getAttribute("href"), "/t/fixture/101/4");
    assert.equal(writes, 0);
    await ignore.click();
    await panel.getByText(/忽略失败/).waitFor();
    assert.equal(await panel.getByRole("button", { name: "忽略", exact: true }).count(), 2);
    await ignore.click();
    await panel.getByText("已读", { exact: true }).first().waitFor();
    await page.waitForFunction(() => document.querySelector(".tt-bell-count")?.textContent === "1");
    assert.equal(await panel.getByRole("button", { name: "忽略", exact: true }).count(), 1);
    await panel.getByRole("button", { name: "全部忽略" }).click();
    await panel.getByText("已将通知标记为已读。").waitFor();
    await page.waitForFunction(() => document.querySelector(".tt-bell-count")?.hidden === true);
    assert.equal(writes, 3);
    await page.keyboard.press("Escape");
    assert.equal(await panel.isVisible(), false);
    assert.equal(await bell.getAttribute("aria-expanded"), "false");
    await bell.press("Enter");
    await link.click();
    await page.waitForURL("https://linux.do/t/fixture/101/4");
    assert.equal(await panel.isVisible(), false);
  });
});

test("新帖默认话题，所有/回复使用对应接口，保留分页和浏览器返回语义", async (t) => {
  const requested = [];
  await withPage(t, async (route, url) => {
    if (url.pathname === "/new.json") {
      const subset = url.searchParams.get("subset") || "all";
      const next = url.searchParams.has("page");
      requested.push([subset, next]);
      return route.fulfill({ json: { topic_list: {
        topics: [{ id: next ? 102 : 101, title: `fixture-${subset}${next ? "-next" : ""}` }],
        more_topics_url: subset === "topics" && !next ? "/new?page=1" : null,
      } } });
    }
    if (url.pathname === "/notifications/totals.json") return route.fulfill({ json: { unread_notifications: 0 } });
    return route.fulfill({ json: { topic_list: { topics: [{ id: 100, title: "fixture-latest" }] } } });
  }, async (page) => {
    await page.goto("https://linux.do/new");
    const topics = page.getByRole("button", { name: "话题", exact: true });
    const all = page.getByRole("button", { name: "所有", exact: true });
    const replies = page.getByRole("button", { name: "回复", exact: true });
    const rows = page.locator(".tt-trow");
    await rows.getByText("fixture-topics", { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await topics.getAttribute("aria-pressed"), "true");
    assert.deepEqual(requested[0], ["topics", false]);
    await page.locator(".tt-main").dispatchEvent("scroll");
    await rows.getByText("fixture-topics-next", { exact: true }).waitFor();
    await page.locator(".tt-list-status").getByText("── end of results ──").waitFor();
    assert.ok(requested.some(([subset, next]) => subset === "topics" && next));
    await all.click();
    await rows.getByText("fixture-all", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("subset"), "all");
    assert.equal(await all.getAttribute("aria-pressed"), "true");
    await replies.click();
    await rows.getByText("fixture-replies", { exact: true }).waitFor();
    await page.reload();
    await rows.getByText("fixture-replies", { exact: true }).waitFor();
    await page.goBack();
    await rows.getByText("fixture-all", { exact: true }).waitFor();
    assert.equal(await all.getAttribute("aria-pressed"), "true");
  });
});

test("新帖更新提示只检查当前子集，点击才刷新，失败可重试", async (t) => {
  let latest = [{ id: 201, title: "fixture-existing", last_posted_at: "2026-12-15T06:00:00Z", posts_count: 1 }];
  let fail = false;
  const requests = [];
  await withPage(t, async (route, url) => {
    if (url.pathname === "/new.json") {
      const subset = url.searchParams.get("subset");
      requests.push(subset);
      if (fail) return route.fulfill({ status: 503, json: { errors: ["fixture"] } });
      return route.fulfill({ json: { topic_list: { topics: subset === "topics" ? latest : [{ id: 202, title: "fixture-reply" }] } } });
    }
    return route.fulfill({ json: { unread_notifications: 0 } });
  }, async (page) => {
    await page.clock.install();
    await page.goto("https://linux.do/new");
    const rows = page.locator(".tt-trow");
    await rows.getByText("fixture-existing", { exact: true }).waitFor();
    const refresh = page.getByRole("button", { name: "刷新", exact: true });
    await refresh.waitFor({ timeout: 3000 });
    const unchangedTick = page.waitForResponse((r) => r.url().includes("/new.json"));
    await page.clock.fastForward(60_000);
    await unchangedTick;
    assert.equal(await refresh.isVisible(), true);

    latest = [{ ...latest[0], title: "fixture-existing updated", posts_count: 2 }];
    const tick = page.waitForResponse((r) => r.url().includes("/new.json"));
    await page.clock.fastForward(60_000);
    await tick;
    const update = page.getByRole("button", { name: /有更新/ });
    await update.waitFor();
    assert.equal(await rows.getByText("fixture-existing", { exact: true }).count(), 1);
    assert.equal(await rows.getByText("fixture-existing updated", { exact: true }).count(), 0);

    fail = true;
    await update.click();
    const retry = page.getByRole("button", { name: /刷新失败/ });
    await retry.waitFor();
    assert.equal(await rows.getByText("fixture-existing", { exact: true }).count(), 1);
    fail = false;
    await retry.click();
    await rows.getByText("fixture-existing updated", { exact: true }).waitFor();
    await refresh.waitFor();
    assert.ok(requests.every((subset) => subset === "topics"));

    await page.getByRole("button", { name: "回复", exact: true }).click();
    await rows.getByText("fixture-reply", { exact: true }).waitFor();
    const replyTick = page.waitForResponse((r) => r.url().includes("subset=replies"));
    await page.clock.fastForward(60_000);
    await replyTick;
    assert.equal(requests.at(-1), "replies");
    assert.equal(await refresh.isVisible(), true);
  });
});
