import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
let serial = 0;

/** Load one isolated plugin and restore the test process's host afterwards. */
async function withPlugin(fetchMock, run, storage = new Map()) {
  const original = { host: globalThis.host, fetch: globalThis.fetch };
  globalThis.host = {
    t: (value) => value,
    crypto: { md5: () => "signed" },
    storage: {
      get: (key) => structuredClone(storage.get(key)),
      set: (key, value) => storage.set(key, structuredClone(value)),
      remove: (key) => storage.delete(key),
    },
  };
  globalThis.fetch = fetchMock;
  try {
    const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#home-${serial++}`);
    await run(module);
  } finally {
    Object.assign(globalThis, original);
  }
}

const response = (data) => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) });
const video = (id) => ({ bvid: `BV${id}`, goto: "av", title: `Video ${id}`, pic: "//i.example/cover.jpg", owner: { mid: 7, name: "UP" }, duration: 123 });

test("created folders stay separate from paged subscriptions and both subscription types open", async () => {
  const session = { active: true, cookie: "SESSDATA=fixture; DedeUserID=123" };
  const pages = [];
  await withPlugin((input, options) => {
    const url = new URL(input);
    const query = Object.fromEntries(url.searchParams);
    switch (url.pathname) {
      case "/x/web-interface/nav":
        return response({ isLogin: true, mid: 123, uname: "Listener" });
      case "/x/v3/fav/folder/created/list-all":
        return response({ list: [{ id: 10, title: "Owned" }] });
      case "/x/v3/fav/folder/info":
        return response({ id: 10, title: "Owned" });
      case "/x/v3/fav/folder/collected/list":
        assert.equal(options.headers.Cookie, session.cookie);
        assert.deepEqual(query, { up_mid: "123", pn: query.pn, ps: "20", platform: "web" });
        pages.push(query.pn);
        if (query.pn === "1") return response({ has_more: true, list: [{ id: 42, type: 21, mid: 7,
          title: "Season", upper: { name: "Creator" }, cover: "//archive.biliimg.com/season.jpg", media_count: 21 },
        { id: 42, fid: 4, type: 11, title: "Saved Folder" }] });
        if (query.pn === "2") return response({ has_more: true, list: [{ id: 50, type: 11, state: 1 }] });
        return response({ has_more: false, list: [{ id: 65, type: 11, title: "Final folder" }] });
      case "/x/v3/fav/resource/list":
        assert.equal(query.media_id, "42");
        return response({ info: { id: 42, title: "Saved Folder", upper: { mid: 7 } }, medias: [video("folder")] });
      case "/x/polymer/web-space/seasons_archives_list":
        assert.deepEqual(query, { mid: "7", season_id: "42", sort_reverse: "false", page_num: query.page_num,
          page_size: "20", web_location: "333.1387" });
        return response({ meta: { title: "Season" }, page: { total: 21 },
          archives: [{}, video(query.page_num === "1" ? "seasonFirst" : "seasonLast")] });
      default:
        throw new Error(`Unexpected ${url.pathname}`);
    }
  }, async (plugin) => {
    const owned = await plugin.browse({ page: "favorites" });
    assert.deepEqual(owned.sections[0].playlists.map(item => item.id), ["10"]);
    assert.equal(owned.sections[0].playlists[0].mine, true);
    const { links, morePage } = (await plugin.browse({ page: "subscriptions" })).sections[0];
    assert.deepEqual(links.map(item => item.page), ["subscription-items:season:7:42", "subscription-items:42"]);
    assert.equal(links[0].imageUrl, "https://archive.biliimg.com/season.jpg");
    assert.equal(links[0].subtitle, "Creator");
    const last = (await plugin.browse({ page: morePage })).sections[0];
    assert.deepEqual(pages, ["1", "2", "3"]);
    assert.deepEqual(last.links.map(item => item.page), ["subscription-items:65"]);
    assert.equal(last.morePage, undefined);
    const folder = await plugin.browse({ page: links[1].page });
    assert.equal(folder.title, "Saved Folder");
    assert.equal(folder.sections[0].tracks[0].id, "BVfolder");
    const first = await plugin.browse({ page: links[0].page });
    assert.equal(first.title, "Season");
    assert.equal(first.sections[0].trackLayout, "videos");
    assert.equal(first.sections[0].tracks[0].id, "BVseasonFirst");
    const seasonEnd = await plugin.browse({ page: first.sections[0].morePage });
    assert.equal(seasonEnd.sections[0].tracks[0].id, "BVseasonLast");
    assert.equal(seasonEnd.sections[0].morePage, undefined);
  }, new Map([["session", session]]));
});

test("subscriptions require an active account and discard a response after sign-out", async () => {
  let finish;
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  await withPlugin((input) => {
    if (new URL(input).pathname === "/x/web-interface/nav") return response({ isLogin: true, mid: 123 });
    return new Promise(resolve => {
      finish = resolve;
      requested();
    });
  }, async plugin => {
    const pending = plugin.browse({ page: "subscriptions" });
    await started;
    plugin.signOut();
    finish(response({ list: [{ id: 10, type: 11, title: "Private" }] }));
    await assert.rejects(pending, { code: "signIn" });
    await assert.rejects(plugin.browse({ page: "subscriptions" }), { code: "signIn" });
  }, new Map([["session", { active: true, cookie: "SESSDATA=fixture; DedeUserID=123" }]]));
});

test("subscription links open a video grid and preserve pagination through a failed page and an empty page", async () => {
  let collectionReads = 0;
  let failSecondPage = true;
  const pages = [];
  const session = { active: true, cookie: "SESSDATA=fixture; DedeUserID=123" };
  await withPlugin(input => {
    const url = new URL(input);
    if (url.pathname === "/x/web-interface/nav") return response({ isLogin: true, mid: 123 });
    if (url.pathname === "/x/v3/fav/folder/collected/list") {
      collectionReads++;
      const list = [{ id: 42, type: 21, mid: 7, title: "Season" }];
      if (collectionReads > 1) list.push({ id: 65, type: 11, title: "New folder" });
      return response({ count: list.length, list, has_more: false });
    }
    assert.equal(url.pathname, "/x/polymer/web-space/seasons_archives_list");
    assert.equal(url.searchParams.get("season_id"), "42");
    const page = Number(url.searchParams.get("page_num"));
    pages.push(page);
    if (page === 2 && failSecondPage) {
      failSecondPage = false;
      throw new Error("Temporary failure");
    }
    return response({ meta: { title: "Season" }, page: { total: 41 },
      archives: page === 2 ? [{}] : [video(`season${page}`)] });
  }, async plugin => {
    const { sections: [outer] } = await plugin.browse({ page: "subscriptions" });
    assert.deepEqual(outer.links.map(folder => folder.page), ["subscription-items:season:7:42"]);
    assert.equal(outer.playlists, undefined);
    assert.equal(outer.tracks, undefined);
    assert.deepEqual(pages, []);

    const { sections: [first] } = await plugin.browse({ page: outer.links[0].page });
    assert.equal(first.trackLayout, "videos");
    assert.deepEqual(first.tracks.map(track => track.id), ["BVseason1"]);
    await assert.rejects(plugin.browse({ page: first.morePage }), /Temporary failure/);
    const { sections: [last] } = await plugin.browse({ page: first.morePage });
    assert.deepEqual(last.tracks.map(track => track.id), ["BVseason3"]);
    assert.equal(last.morePage, undefined);

    const { sections: [updated] } = await plugin.browse({ page: "subscriptions" });
    assert.deepEqual(updated.links.map(folder => folder.page), ["subscription-items:season:7:42", "subscription-items:65"]);
    assert.equal(updated.tracks, undefined);
    assert.deepEqual(pages, [1, 2, 2, 3]);
    assert.equal(collectionReads, 2);
  }, new Map([["session", session]]));
});

test("playlist and search preserve the next API offset after filtering invalid entries", async () => {
  const folderPages = [];
  const searchPages = [];
  await withPlugin((input) => {
    const url = new URL(input);
    if (url.pathname === "/x/v3/fav/resource/list") {
      const page = url.searchParams.get("pn");
      folderPages.push(page);
      return response({ info: { id: 42, media_count: 21 }, has_more: page === "1", medias: [{}, video(page)] });
    }
    if (url.pathname === "/x/web-interface/wbi/search/type") {
      const page = url.searchParams.get("page");
      searchPages.push(page);
      return response({ numPages: 2, result: [{ bvid: "", title: "invalid" }, { ...video(page), title: '1 < 2 <em class="keyword">入戏</em>' }] });
    }
    return discovery(input);
  }, async (plugin) => {
    const first = await plugin.playlist({ id: "42" });
    assert.equal(first.more, true);
    assert.equal(first.tracks.length, 1);
    assert.equal(first.trackCount, 21);
    const second = await plugin.playlist({ id: "42", offset: first.nextOffset });
    assert.equal(second.more, false);
    assert.notEqual(first.tracks[0].id, second.tracks[0].id);
    assert.deepEqual(folderPages, ["1", "2"]);
    const search = await plugin.search({ query: "入戏", kind: "tracks", offset: 0 });
    assert.equal(search.tracks[0].name, "1 < 2 入戏");
    assert.equal(search.more, true);
    const last = await plugin.search({ query: "入戏", kind: "tracks", offset: search.nextOffset });
    assert.equal(last.more, false);
    assert.deepEqual(searchPages, ["1", "2"]);
  });
});

/** Respond using the documented discovery endpoints and their different schemas. */
function discovery(input) {
  const url = new URL(input);
  switch (url.pathname) {
    case "/x/web-interface/nav":
      return response({ wbi_img: { img_url: `https://i.example/${"a".repeat(32)}.png`, sub_url: `https://i.example/${"b".repeat(32)}.png` } });
    case "/x/web-interface/wbi/index/top/feed/rcmd":
      return response({ item: Array.from({ length: 10 }, (_, i) => video(`recommend${i}`)) });
    case "/x/copyright-music-publicity/toplist/all_period":
      return response({ list: { 2026: [{ ID: "100", priod: 231 }, { ID: 9, priod: 7 }], 2025: [{ ID: 11, priod: 9 }] } });
    case "/x/copyright-music-publicity/toplist/music_list":
      assert.equal(url.searchParams.get("list_id"), "100");
      return response({ list: [{ creation_bvid: "BVchart", creation_title: "Chart song", creation_cover: "//i.example/chart.jpg", creation_up: 123, creation_nickname: "Singer", creation_duration: 211 }] });
    case "/x/web-interface/ranking/v2":
      assert.equal(url.searchParams.get("rid"), "1003");
      return response({ list: [video("rank")] });
    case "/x/frontend/finger/spi":
      return response({ b_3: "visitor-id", b_4: "visitor/four" });
    case "/x/web-interface/region/feed/rcmd":
      assert.equal(url.searchParams.get("from_region"), "1003");
      return response({ archives: [video("fresh"), video("fresh"), { ...video("ad"), goto: "ad" }, { title: "no ID" }, video(`page${url.searchParams.get("display_id")}`)] });
    default:
      throw new Error(`Unexpected ${url.pathname}`);
  }
}

test("home exposes four playable sections and latest weekly chart metadata", async () => {
  await withPlugin(discovery, async (plugin) => {
    const home = await plugin.home();
    assert.equal(home.sections.length, 4);
    assert.equal(home.sections[0].tracks.length, 6);
    assert.ok(home.sections.every((section) => section.trackLayout === "videos" && section.morePage));
    const chart = await plugin.browse({ page: "chart" });
    assert.equal(chart.subtitle, "Week 231");
    const track = chart.sections[0].tracks[0];
    assert.equal(track.name, "Chart song");
    assert.equal(track.duration, 211000);
    assert.equal(track.artists[0].id, "123");
    assert.equal(track.album.imageUrl, "https://i.example/chart.jpg");
  });
});

test("fresh pages deduplicate videos and use visitor cookies without enabling a signed-out account", async () => {
  const session = { active: false, cookie: "SESSDATA=disabled-session" };
  const storage = new Map([["session", session]]);
  let visits = 0;
  const seenPages = [];
  await withPlugin((input, options) => {
    const url = new URL(input);
    assert.ok(!String(options.headers.Cookie).includes("disabled-session"));
    if (url.pathname === "/x/frontend/finger/spi") visits++;
    if (url.pathname === "/x/web-interface/region/feed/rcmd") {
      assert.match(options.headers.Cookie, /buvid3=visitor-id/);
      assert.match(options.headers.Cookie, /buvid4=visitor%2Ffour/);
      assert.equal(options.headers.Origin, "https://www.bilibili.com");
      seenPages.push(url.searchParams.get("display_id"));
    }
    return discovery(input);
  }, async (plugin) => {
    const fresh = await plugin.browse({ page: "fresh" });
    assert.deepEqual(fresh.sections[0].tracks.map((track) => track.id), ["BVfresh", "BVpage1", "BVpage2"]);
    assert.equal(visits, 1);
    assert.deepEqual(seenPages, ["1", "2"]);
    assert.deepEqual(storage.get("session"), session);
  }, storage);
});

test("one failed region keeps the other regions available; all failed requests surface a retryable error", async () => {
  await withPlugin((input) => {
    if (new URL(input).pathname === "/x/web-interface/ranking/v2") throw new Error("offline");
    return discovery(input);
  }, async (plugin) => {
    const home = await plugin.home();
    assert.ok(home.sections[0].tracks.length);
    assert.equal(home.sections[2].tracks.length, 0);
    assert.match(home.sections[2].empty, /Refresh/);
  });
  await withPlugin(() => { throw new Error("offline"); }, async (plugin) => {
    await assert.rejects(plugin.home(), /try again later/);
  });
});

// 平台部分入口返回明文 HTTP 封面，移动端默认拒绝明文图片连接。
test("discovery normalizes HTTP and scheme-relative covers to HTTPS", async () => {
  await withPlugin((input, options) => {
    const url = new URL(input);
    if (url.pathname === "/x/web-interface/region/feed/rcmd") return response({ archives: [
      {...video("http"), pic:"http://i0.hdslb.com/http-cover.jpg"},
      {...video("relative"), pic:"//i1.hdslb.com/relative-cover.jpg"}
    ] });
    return discovery(input, options);
  }, async plugin => {
    const page = await plugin.browse({page:"fresh"});
    assert.deepEqual(page.sections[0].tracks.map(track => track.album.imageUrl), [
      "https://i0.hdslb.com/http-cover.jpg", "https://i1.hdslb.com/relative-cover.jpg"
    ]);
  });
});

test("interaction totals use public video statistics and preserve hidden counters", async () => {
  for (const [stat, expected] of [[{like:120,reply:30},{likes:120,comments:30}], [{like:-1,reply:0},{comments:0}], [{},{ }]]) {
    await withPlugin(async input => {
      const url = new URL(input);
      assert.equal(url.pathname, "/x/web-interface/view");
      return response({ aid: 1, cid: 2, stat });
    }, async plugin => assert.deepEqual(await plugin.interactionSummary({trackId:"BV123"}), expected));
  }
});

test('player author entry reuses UP profile and advances works without repeating the first page', async () => {
  const pages = [];
  await withPlugin(input => {
    const url = new URL(input);
    if (url.pathname === '/x/web-interface/nav' || url.pathname === '/x/frontend/finger/spi') return discovery(input);
    if (url.pathname === '/x/space/wbi/acc/info') return response({ mid: 7, name: 'Fixture UP', face: '//i.example/avatar.jpg', sign: 'Creator introduction' });
    if (url.pathname === '/x/relation/stat') return response({ follower: 12 });
    if (url.pathname === '/x/space/wbi/arc/search') {
      const page = Number(url.searchParams.get('pn')); pages.push(page);
      return response({ list: { vlist: Array.from({ length: page === 1 ? 25 : 1 }, (_, i) => video(`page${page}item${i}`)) }, page: { count: 26 } });
    }
    throw Error(url.pathname);
  }, async plugin => {
    const first = await plugin.artist({ id: '7' });
    assert.equal(first.artist.name, 'Fixture UP');
    assert.equal(first.artist.imageUrl, 'https://i.example/avatar.jpg');
    assert.equal(first.more, true);
    assert.equal(first.nextOffset, 25);
    const next = await plugin.artist({ id: '7', offset: 25 });
    assert.equal(next.more, false);
    assert.equal(next.nextOffset, 50);
    assert.notEqual(next.tracks[0].id, first.tracks[0].id);
    assert.deepEqual(pages, [1, 2]);
    await assert.rejects(plugin.artist({ id: '../x' }), { code: 'unavailable' });
    await assert.rejects(plugin.artist({ id: '7', offset: -1 }), { code: 'unavailable' });
  });
});


test('UP profile stays available with an explicit refresh message when works are temporarily restricted', async () => {
  await withPlugin(input => {
    const path = new URL(input).pathname;
    if (path === '/x/web-interface/nav' || path === '/x/frontend/finger/spi') return discovery(input);
    if (path === '/x/space/wbi/acc/info') return response({ mid: 7, name: 'Fixture UP', face: '//i.example/avatar.jpg' });
    if (path === '/x/relation/stat') return response({ follower: 12 });
    if (path === '/x/space/wbi/arc/search') return { ok: false, status: 412 };
    throw Error(path);
  }, async plugin => {
    const result = await plugin.artist({ id: '7' });
    assert.equal(result.artist.name, 'Fixture UP');
    assert.deepEqual(result.tracks, []); assert.equal(result.more, false);
    assert.match(result.empty, /刷新/);
  });
});

test('filtered UP works keep the raw page cursor and failed continuation retries the same page', async () => {
  const pages = [];
  let denied = true;
  await withPlugin(input => {
    const url = new URL(input);
    if (url.pathname === '/x/web-interface/nav' || url.pathname === '/x/frontend/finger/spi') return discovery(input);
    if (url.pathname === '/x/space/wbi/acc/info') return response({ mid: 7, name: 'Fixture UP' });
    if (url.pathname === '/x/relation/stat') return response({ follower: 12 });
    assert.equal(url.pathname, '/x/space/wbi/arc/search');
    const page = Number(url.searchParams.get('pn')); pages.push(page);
    assert.equal(url.searchParams.get('ps'), '25');
    if (page === 2 && denied) { denied = false; return { ok: false, status: 412 }; }
    return response({ list: { vlist: [{ bvid: '', title: 'invalid' }, video('filteredPage' + page)] }, page: { count: 60 } });
  }, async plugin => {
    const first = await plugin.artist({ id: '7' });
    assert.equal(first.tracks.length, 1); assert.equal(first.nextOffset, 25);
    await assert.rejects(plugin.artist({ id: '7', offset: first.nextOffset }));
    const second = await plugin.artist({ id: '7', offset: first.nextOffset });
    assert.equal(second.nextOffset, 50); assert.equal(second.more, true);
    const last = await plugin.artist({ id: '7', offset: second.nextOffset });
    assert.equal(last.more, false);
    assert.deepEqual(pages, [1, 2, 2, 3]);
    assert.equal(new Set([first, second, last].flatMap(page => page.tracks.map(track => track.id))).size, 3);
  });
});
