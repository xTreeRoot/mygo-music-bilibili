/** Exercise favorite-write pacing, restriction responses and partial batches with synthetic sessions. */
import test from "node:test";
import assert from "node:assert/strict";

let sequence = 0;
const response = data => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) });

async function fixture(t, mutate, run) {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const original = { host: globalThis.host, fetch: globalThis.fetch };
  const storage = new Map([["session", { active: true, cookie: "SESSDATA=fixture; DedeUserID=42; bili_jct=csrf" }]]);
  const calls = [];
  globalThis.host = {
    t: value => value,
    storage: {
      get: key => structuredClone(storage.get(key)),
      set: (key, value) => storage.set(key, structuredClone(value)),
    },
  };
  globalThis.fetch = async (address, options = {}) => {
    const path = new URL(address).pathname;
    calls.push({ path, at: Date.now(), method: options.method });
    if (options.method === "POST") return mutate(address, options);
    if (path === "/x/web-interface/nav") return response({ isLogin: true, mid: 42 });
    if (path === "/x/v3/fav/folder/info") return response({ id: 8, title: "Fixture", upper: { mid: 42 }, attr: 2 });
    if (path === "/x/web-interface/view") return response({ aid: 7, cid: 9 });
    if (path === "/x/v3/fav/resource/list") return response({ info: { id: 8 }, medias: [] });
    assert.fail(`Unexpected request ${path}`);
  };
  try {
    const plugin = await import(`../index.js?limits=${++sequence}`);
    await run(plugin, calls, storage);
  } finally {
    Object.assign(globalThis, original);
  }
}

const add = plugin => plugin.addToPlaylist({ id: "8", trackIds: ["BVfixture"] });

test("rapid writes stop before more requests; spaced writes work", async t => {
  await fixture(t, () => response({}), async (plugin, calls) => {
    await add(plugin);
    const firstCount = calls.length;
    await assert.rejects(add(plugin), /至少 7 秒/);
    assert.equal(calls.length, firstCount);
    t.mock.timers.tick(7000);
    await add(plugin);
    assert.equal(calls.filter(call => call.method === "POST").length, 2);
  });
});

for (const status of [412, 429]) {
  test(`HTTP ${status} pauses writes without replaying or disabling the session`, async t => {
    let blocked = true;
    await fixture(t, () => blocked
      ? { ok: false, status, headers: { get: () => "900" } }
      : response({}), async (plugin, calls, storage) => {
      await assert.rejects(add(plugin), error => error.code === "network" && error.message.includes(`HTTP ${status}`) && /至少 900 秒/.test(error.message));
      const count = calls.length;
      await assert.rejects(add(plugin), /至少 900 秒/);
      assert.equal(calls.length, count);
      assert.equal(calls.filter(call => call.method === "POST").length, 1);
      assert.equal(storage.get("session").active, true);
      assert.deepEqual((await plugin.playlist({ id: "8" })).tracks, []);
      t.mock.timers.tick(899000);
      await assert.rejects(add(plugin), /至少 1 秒/);
      t.mock.timers.tick(1000);
      blocked = false;
      await add(plugin);
      assert.equal(calls.filter(call => call.method === "POST").length, 2);
    });
  });
}

test("HTTP restriction without Retry-After still pauses later mutations", async t => {
  await fixture(t, () => ({ ok: false, status: 412 }), async (plugin, calls) => {
    await assert.rejects(add(plugin), /HTTP 412.*至少 300 秒/);
    const count = calls.length;
    await assert.rejects(plugin.createPlaylist({ name: "Other" }), /HTTP 412/);
    await assert.rejects(plugin.deletePlaylist({ id: "8" }), /HTTP 412/);
    assert.equal(calls.length, count);
  });
});

test("HTTP-date Retry-After is respected", async t => {
  await fixture(t, () => ({ ok: false, status: 429, headers: { get: () => new Date(Date.now() + 600000).toUTCString() } }), async plugin => {
    await assert.rejects(add(plugin), /至少 600 秒/);
  });
});

test("concurrent mutations do not overlap or leave delayed background writes", async t => {
  let finish, started;
  const writing = new Promise(resolve => { started = resolve; });
  await fixture(t, () => new Promise(resolve => { finish = resolve; started(); }), async (plugin, calls) => {
    const first = add(plugin);
    await writing;
    const count = calls.length;
    await assert.rejects(add(plugin), /正在处理/);
    assert.equal(calls.length, count);
    finish(response({}));
    await first;
    t.mock.timers.tick(7000);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
  });
});

test("a throttled batch reports the completed prefix without writing the remainder", async t => {
  await fixture(t, () => response({}), async (plugin, calls) => {
    await assert.rejects(plugin.addToPlaylist({ id: "8", trackIds: ["BVfirst", "BVsecond"] }), /已完成 1\/2 项/);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
    assert.equal(calls.filter(call => call.path === "/x/web-interface/view").length, 1);
  });
});

test("an uncertain network response is not replayed", async t => {
  await fixture(t, () => { throw new Error("response lost"); }, async (plugin, calls) => {
    await assert.rejects(add(plugin), /response lost/);
    await assert.rejects(add(plugin), /至少 7 秒/);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
  });
});

test("a late restriction response does not reactivate a signed-out session", async t => {
  let finish, started;
  const writing = new Promise(resolve => { started = resolve; });
  await fixture(t, () => new Promise(resolve => { finish = resolve; started(); }), async (plugin, calls, storage) => {
    const result = add(plugin);
    await writing;
    await plugin.signOut();
    finish({ ok: false, status: 412 });
    await assert.rejects(result, { code: "signIn" });
    assert.equal(storage.get("session").active, false);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
  });
});
