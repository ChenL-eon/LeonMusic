// 账号同步纯函数回归测试（Tauri 端 ↔ LeonMusic Web 的数据映射）。
//
// 直接加载真实的 `src/utils/accountSync.ts`（TypeScript 转译），覆盖：
// - 在线曲目 id 双向映射（netease/ne、qq、kugou/kg、netease 插件导入的 QQ 歌单）
// - 设置字段清洗与 clamp（保持两端同名同义）
// - 远端歌单 / 在线曲目清洗与首次合并（云端优先，本机独有保留）
//
// 运行：node --test scripts/tests/account-sync-map.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const projectRequire = createRequire(path.join(root, "package.json"));
const ts = projectRequire("typescript");

function load(relative) {
  const file = path.join(root, relative);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const req = (name) => {
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    return projectRequire(name);
  };
  new Function("require", "module", "exports", code)(req, module, module.exports);
  return module.exports;
}

const sync = load("src/utils/accountSync.ts");

function pluginTrack(id, pluginId, trackId, extra = {}) {
  return {
    id,
    source: { kind: "plugin", pluginId },
    pluginTrackId: trackId ?? null,
    title: "歌名",
    artist: "歌手",
    album: "专辑",
    durationMs: 200000,
    coverUrl: "https://example.com/cover.jpg",
    format: "flac",
    bitrate: 999000,
    sampleRate: 44100,
    vip: true,
    addedAt: 111,
    ...extra,
  };
}

function webTrack(id, source, onlineId, extra = {}) {
  return {
    id,
    title: "网页歌名",
    artist: "网页歌手",
    album: "网页专辑",
    durationMs: 180000,
    format: "flac",
    bitrate: 320000,
    sampleRate: 44100,
    fileName: `${source}://${onlineId}`,
    fileSize: 0,
    cover: "https://example.com/w.jpg",
    addedAt: 222,
    favorite: false,
    lastPlayedAt: null,
    playCount: 0,
    lrcText: null,
    source,
    onlineId,
    vip: false,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 在线曲目 id 映射
// ---------------------------------------------------------------------------

test("tauriOnlineIdentity：识别网易云 / QQ / 酷狗及外部歌单前缀", () => {
  const ne = sync.tauriOnlineIdentity(pluginTrack("netease:123", "netease", "123"));
  assert.deepEqual(ne, {
    source: "netease",
    onlineId: "123",
    tauriId: "netease:123",
    webId: "ne:123",
  });

  const qq = sync.tauriOnlineIdentity(pluginTrack("qq:0039Mn", "qq", "0039Mn"));
  assert.equal(qq.webId, "qq:0039Mn");
  assert.equal(qq.tauriId, "qq:0039Mn");

  // 网易云插件导入的 QQ 歌单：pluginTrackId 带真实音源前缀
  const imported = sync.tauriOnlineIdentity(pluginTrack("netease:qq:0039Mn", "netease", "qq:0039Mn"));
  assert.equal(imported.source, "qq");
  assert.equal(imported.onlineId, "0039Mn");
  assert.equal(imported.webId, "qq:0039Mn");
  assert.equal(imported.tauriId, "qq:0039Mn");

  // pluginTrackId 缺失时从 track.id 去掉宿主前缀后仍能识别
  const noRaw = sync.tauriOnlineIdentity(pluginTrack("netease:qq:0039Mn", "netease", null));
  assert.equal(noRaw.webId, "qq:0039Mn");

  // 防御：插件把宿主前缀也拼进 raw
  const prefixed = sync.tauriOnlineIdentity(pluginTrack("netease:qq:0039Mn", "netease", "netease:qq:0039Mn"));
  assert.equal(prefixed.webId, "qq:0039Mn");

  // kg 与 kugou 同义
  const kg = sync.tauriOnlineIdentity(pluginTrack("netease:kg:abc", "netease", "kg:abc"));
  assert.equal(kg.source, "kugou");
  assert.equal(kg.onlineId, "abc");
  assert.equal(kg.webId, "kg:abc");
  assert.equal(kg.tauriId, "kugou:abc");

  assert.equal(sync.tauriOnlineIdentity(null), null);
  assert.equal(
    sync.tauriOnlineIdentity({ id: "local:1", source: { kind: "local" } }),
    null,
  );
});

test("webTrackToTauriTrack：Web 曲目转 Tauri Track（酷狗跳过）", () => {
  const ne = sync.webTrackToTauriTrack(webTrack("ne:55", "netease", "55"));
  assert.equal(ne.id, "netease:55");
  assert.deepEqual(ne.source, { kind: "plugin", pluginId: "netease" });
  assert.equal(ne.pluginTrackId, "55");
  assert.equal(ne.coverUrl, "https://example.com/w.jpg");
  assert.equal(ne.format, "flac");
  assert.equal(ne.addedAt, 222);

  const qq = sync.webTrackToTauriTrack(webTrack("qq:mid", "qq", "mid"));
  assert.equal(qq.id, "qq:mid");
  assert.equal(qq.source.pluginId, "qq");

  // onlineId 缺失时从 id 推断
  const fallback = sync.webTrackToTauriTrack(webTrack("ne:77", "netease", ""));
  assert.equal(fallback.id, "netease:77");
  assert.equal(fallback.pluginTrackId, "77");

  // 酷狗没有对应内置插件，跳过元数据
  assert.equal(sync.webTrackToTauriTrack(webTrack("kg:1", "kugou", "1")), null);
});

test("tauriTrackToWebTrack：Tauri 在线曲目转 Web 曲目", () => {
  const w = sync.tauriTrackToWebTrack(pluginTrack("netease:9", "netease", "9"), true);
  assert.equal(w.id, "ne:9");
  assert.equal(w.onlineId, "9");
  assert.equal(w.source, "netease");
  assert.equal(w.favorite, true);
  assert.equal(w.fileName, "netease://9");
  assert.equal(w.cover, "https://example.com/cover.jpg");
  assert.equal(w.addedAt, 111);
  assert.equal(w.vip, true);
  assert.equal(w.lrcText, null);
  assert.equal(sync.tauriTrackToWebTrack({ id: "local:1", source: { kind: "local" } }, true), null);
});

test("tauriTracksToWebOnline：去重合并收藏标记", () => {
  const a = pluginTrack("netease:1", "netease", "1");
  const a2 = pluginTrack("netease:1", "netease", "1");
  const nested = pluginTrack("netease:qq:mid", "netease", "qq:mid");
  const out = sync.tauriTracksToWebOnline([a, nested], new Set(["netease:1"]));
  assert.equal(out.length, 2);
  assert.equal(out.find((t) => t.id === "ne:1").favorite, true);
  assert.equal(out.find((t) => t.id === "qq:mid").favorite, false);

  const out2 = sync.tauriTracksToWebOnline([a, a2], new Set(["netease:1"]));
  assert.equal(out2.length, 1);
  assert.equal(out2[0].favorite, true);
});

test("曲目 id 双向转换：netease↔ne、外部前缀、未知 id 原样保留", () => {
  assert.equal(sync.tauriTrackIdToWeb("netease:123"), "ne:123");
  assert.equal(sync.tauriTrackIdToWeb("netease:qq:mid"), "qq:mid");
  assert.equal(sync.tauriTrackIdToWeb("netease:kg:abc"), "kg:abc");
  assert.equal(sync.tauriTrackIdToWeb("qq:mid"), "qq:mid");
  assert.equal(sync.tauriTrackIdToWeb("local:abc"), "local:abc");
  // 导出映射优先（DB 真实在线曲目）
  const map = new Map([["netease:qq:mid", "qq:mid"]]);
  assert.equal(sync.tauriTrackIdToWeb("netease:qq:mid", map), "qq:mid");

  assert.equal(sync.webTrackIdToTauri("ne:123"), "netease:123");
  assert.equal(sync.webTrackIdToTauri("qq:mid"), "qq:mid");
  assert.equal(sync.webTrackIdToTauri("kg:abc"), "kg:abc");
  assert.equal(sync.webTrackIdToTauri("local:abc"), "local:abc");
  assert.equal(sync.webTrackIdToTauri(sync.tauriTrackIdToWeb("netease:42")), "netease:42");
});

test("歌单双向转换：保留原始 id（含跨端悬空引用）", () => {
  const tauri = [
    { id: "p1", name: "我喜欢的歌单", trackIds: ["netease:1", "netease:qq:mid", "local:x"], createdAt: 10, updatedAt: 20 },
  ];
  const web = sync.tauriPlaylistsToWeb(tauri, new Map([["netease:1", "ne:1"]]));
  assert.deepEqual(web[0].trackIds, ["ne:1", "qq:mid", "local:x"]);
  assert.equal(web[0].name, "我喜欢的歌单");
  assert.equal(web[0].updatedAt, 20);

  const back = sync.webPlaylistsToTauri(web);
  assert.deepEqual(back[0].trackIds, ["netease:1", "qq:mid", "local:x"]);
  assert.equal(back[0].id, "p1");
});

test("onlineWebIdMap：按导出曲目生成 id 映射", () => {
  const map = sync.onlineWebIdMap([
    pluginTrack("netease:1", "netease", "1"),
    pluginTrack("netease:qq:mid", "netease", "qq:mid"),
  ]);
  assert.equal(map.get("netease:1"), "ne:1");
  assert.equal(map.get("netease:qq:mid"), "qq:mid");
});

// ---------------------------------------------------------------------------
// 设置字段
// ---------------------------------------------------------------------------

test("settingsToWeb：只导出两端共有字段，透明度百分比 → 0-1", () => {
  const out = sync.settingsToWeb({
    theme: "dark",
    accent: "#7c5cff",
    volume: 0.7,
    speed: 1.25,
    repeat: "all",
    shuffle: true,
    lyricFontSize: 34,
    lyricAlign: "center",
    bgEnabled: true,
    bgOpacity: 35,
    bgImage: "bg.jpg",
    closeToTray: true,
    cacheLimitMb: 1024,
  });
  assert.deepEqual(out, {
    theme: "dark",
    accent: "#7c5cff",
    volume: 0.7,
    speed: 1.25,
    repeat: "all",
    shuffle: true,
    lyricFontSize: 34,
    lyricAlign: "center",
    bgEnabled: true,
    bgOpacity: 0.35,
  });
  assert.equal("bgImage" in out, false);
  assert.equal("cacheLimitMb" in out, false);

  assert.equal(sync.settingsToWeb({ bgOpacity: 200 }).bgOpacity, 0.85);
  assert.equal(sync.settingsToWeb({ bgOpacity: 1 }).bgOpacity, 0.05);
});

test("webSettingsToTauriPatch：忽略未知字段，数值 clamp 与取整", () => {
  const p = sync.webSettingsToTauriPatch({
    theme: "neon",
    accent: "red",
    volume: 2,
    speed: 10,
    repeat: "one",
    shuffle: false,
    lyricFontSize: 999,
    lyricAlign: "right",
    bgEnabled: true,
    bgOpacity: 0.35,
    bgImage: "x.jpg",
    cacheLimitMb: 1,
  });
  assert.deepEqual(p, {
    volume: 1,
    speed: 2,
    repeat: "one",
    shuffle: false,
    lyricFontSize: 56,
    bgEnabled: true,
    bgOpacity: 35,
  });
  assert.equal("bgImage" in p, false);
  assert.equal(p.theme, undefined);
  assert.equal(p.accent, undefined);
  assert.equal(p.lyricAlign, undefined);

  const low = sync.webSettingsToTauriPatch({ speed: -1, volume: -0.5, lyricFontSize: 1, bgOpacity: 2 });
  assert.deepEqual(low, { volume: 0, speed: 0.5, lyricFontSize: 20, bgOpacity: 100 });

  const nan = sync.webSettingsToTauriPatch({ volume: NaN, speed: "fast", bgOpacity: null });
  assert.deepEqual(nan, {});
});

test("设置往返：settingsToWeb → webSettingsToTauriPatch 保持同名同值", () => {
  const src = {
    theme: "light",
    accent: "#123456",
    volume: 0.42,
    speed: 1.1,
    repeat: "off",
    shuffle: true,
    lyricFontSize: 28,
    lyricAlign: "left",
    bgEnabled: true,
    bgOpacity: 42,
  };
  const back = sync.webSettingsToTauriPatch(sync.settingsToWeb(src));
  assert.deepEqual(back, src);
});

// ---------------------------------------------------------------------------
// 远端数据清洗与合并
// ---------------------------------------------------------------------------

test("normalizeWebPlaylists：过滤非法条目、去重、去悬空 id 类型", () => {
  const out = sync.normalizeWebPlaylists([
    null,
    { id: "", name: "x" },
    { id: "p1", name: "  ", trackIds: ["ne:1", 2, "", null], createdAt: 5, updatedAt: 6 },
    { id: "p1", name: "重复 id", trackIds: [] },
    { id: "p2", name: "歌单2", trackIds: "bad" },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, "p1");
  assert.equal(out[0].name, "未命名歌单");
  assert.deepEqual(out[0].trackIds, ["ne:1"]);
  assert.equal(out[1].name, "歌单2");
  assert.deepEqual(out[1].trackIds, []);
  assert.deepEqual(sync.normalizeWebPlaylists("bad"), []);
  assert.deepEqual(sync.normalizeWebPlaylists(null), []);
});

test("normalizeWebOnlineTracks：过滤未知来源 / 缺 id，补齐默认字段", () => {
  const out = sync.normalizeWebOnlineTracks([
    { id: "xx:1", source: "unknown", onlineId: "1" },
    { id: "ne:1", source: "netease", onlineId: "" },
    { id: "ne:2", source: "netease", onlineId: "2", title: "", artist: "", favorite: 1, vip: 0 },
    { id: "ne:2", source: "netease", onlineId: "2", title: "重复" },
    { id: "kg:3", source: "kugou", onlineId: "3", title: "酷狗", favorite: true },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, "ne:2");
  assert.equal(out[0].title, "未知歌曲");
  assert.equal(out[0].artist, "未知歌手");
  assert.equal(out[0].favorite, true);
  assert.equal(out[0].vip, false);
  assert.equal(out[0].fileName, "netease://2");
  assert.equal(out[1].source, "kugou");
  assert.equal(out[1].favorite, true);
  assert.deepEqual(sync.normalizeWebOnlineTracks({}), []);
});

test("mergeWebPlaylists：同 id 以云端为准，本机独有保留并提示上传", () => {
  const local = [
    { id: "p1", name: "本机旧名", trackIds: ["local:1"], createdAt: 1, updatedAt: 1 },
    { id: "p2", name: "仅本机", trackIds: ["ne:9"], createdAt: 2, updatedAt: 2 },
  ];
  const remote = [
    { id: "p1", name: "云端名", trackIds: ["ne:1"], createdAt: 1, updatedAt: 5 },
  ];
  const { list, localOnly } = sync.mergeWebPlaylists(local, remote);
  assert.equal(localOnly, true);
  assert.equal(list.length, 2);
  assert.equal(list.find((p) => p.id === "p1").name, "云端名");
  assert.deepEqual(list.find((p) => p.id === "p1").trackIds, ["ne:1"]);
  assert.equal(list.find((p) => p.id === "p2").name, "仅本机");

  // 本机全部已被云端覆盖 → 不需要回推
  const covered = sync.mergeWebPlaylists([local[0]], remote);
  assert.equal(covered.localOnly, false);
  assert.equal(covered.list.length, 1);

  // 不修改入参
  assert.equal(remote[0].name, "云端名");
  assert.equal(local[0].name, "本机旧名");
});

test("mergeWebOnlineTracks：同 id 云端收藏状态优先，仅本机曲目保留", () => {
  const local = [
    webTrack("ne:1", "netease", "1", { favorite: true, title: "本机" }),
    webTrack("qq:localOnly", "qq", "localOnly", { favorite: false }),
  ];
  const remote = [webTrack("ne:1", "netease", "1", { favorite: false, title: "云端" })];
  const { list, localOnly } = sync.mergeWebOnlineTracks(local, remote);
  assert.equal(localOnly, true);
  assert.equal(list.length, 2);
  assert.equal(list.find((t) => t.id === "ne:1").favorite, false);
  assert.equal(list.find((t) => t.id === "ne:1").title, "云端");
  assert.equal(list.find((t) => t.id === "qq:localOnly").favorite, false);

  const covered = sync.mergeWebOnlineTracks([local[0]], remote);
  assert.equal(covered.localOnly, false);
  assert.equal(covered.list.length, 1);
});

test("playlistSignature：只随歌单元信息变化", () => {
  const base = [{ id: "p1", name: "A", updatedAt: 1, system: false, trackIds: ["a"] }];
  const same = [{ id: "p1", name: "A", updatedAt: 1, system: false, trackIds: ["b"] }];
  const renamed = [{ id: "p1", name: "B", updatedAt: 1, system: false, trackIds: ["a"] }];
  assert.equal(sync.playlistSignature(base), sync.playlistSignature(same));
  assert.notEqual(sync.playlistSignature(base), sync.playlistSignature(renamed));
});
