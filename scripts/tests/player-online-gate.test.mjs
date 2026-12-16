// 在线播放登录门禁的窗口作用域回归测试。
//
// 桌面歌词窗也调用 `player.init()`，但它不初始化同步账号，`onlineAccess` 恒为 false。
// 若歌词窗参与在线门禁，主窗口一播在线歌曲，歌词窗收到同一份快照就会调用
// `player_stop`，表现为「点播放立刻回到 0 秒且无任何报错」。
//
// 运行：node --test scripts/tests/player-online-gate.test.mjs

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
const { createPinia, setActivePinia } = projectRequire("pinia");

// init() 会启动位置插值的 rAF 循环；Node 环境给个空实现
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

const EVT = {
  state: "leon://player/state",
  queue: "leon://player/queue",
};

/** 最近一次 init 注册的事件处理器 */
const handlers = new Map();
let stopCalls = 0;
const toasts = [];

const api = {
  EVT,
  on: async (event, cb) => {
    handlers.set(event, cb);
    return () => {};
  },
  player: {
    snapshot: async () => ({
      status: "idle",
      track: null,
      positionMs: 0,
      durationMs: 0,
      volume: 0.85,
      speed: 1,
      pitchSemitones: 0,
      gainDb: 0,
      repeat: "all",
      shuffle: false,
      queueIndex: null,
      queueLen: 0,
      outputSampleRate: 0,
      error: null,
      quality: null,
      revision: 0,
    }),
    queue: async () => ({ items: [], current: null, repeat: "all", shuffle: false }),
    stop: async () => {
      stopCalls += 1;
    },
    lyrics: async () => ({ kind: "plain", lines: [], offsetMs: 0 }),
    fetchRemoteLyrics: async () => ({ kind: "plain", lines: [], offsetMs: 0 }),
  },
  settings: {
    get: async () => ({}),
    platformInfo: async () => null,
  },
  plugins: {
    loginInfo: async () => ({ loggedIn: false }),
  },
};

const cache = new Map();
function load(relative, mocks = {}) {
  const file = path.join(root, relative);
  if (cache.has(file)) return cache.get(file);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} };
  cache.set(file, module.exports);
  const req = (name) => {
    if (name in mocks) return mocks[name];
    if (name === "@/api/ipc") return api;
    if (name === "@/stores/ui") {
      return { useUiStore: () => ({ toast: (...args) => toasts.push(args) }) };
    }
    if (name === "@/types") return load("src/types/index.ts");
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    return projectRequire(name);
  };
  new Function("require", "module", "exports", code)(req, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}

function freshStore(onlineAccess) {
  setActivePinia(createPinia());
  load("src/utils/onlineAccess.ts").setOnlineAccess(onlineAccess);
  handlers.clear();
  stopCalls = 0;
  toasts.length = 0;
  const { usePlayerStore } = load("src/stores/player.ts");
  return usePlayerStore();
}

function onlinePlayingPayload() {
  return {
    status: "playing",
    track: {
      id: "netease:1",
      source: { kind: "plugin", pluginId: "netease" },
      title: "在线曲目",
      artist: "",
      album: "",
      durationMs: 1000,
      addedAt: 0,
    },
    positionMs: 100,
    durationMs: 1000,
    volume: 0.85,
    speed: 1,
    pitchSemitones: 0,
    gainDb: 0,
    repeat: "all",
    shuffle: false,
    queueIndex: 0,
    queueLen: 1,
    outputSampleRate: 48000,
    error: null,
    quality: null,
    revision: 1,
  };
}

test("歌词窗（onlineGate: false）：未登录也不停掉主窗口的在线播放", async () => {
  const store = freshStore(false);
  await store.init({ onlineGate: false });

  handlers.get(EVT.state)(onlinePlayingPayload());

  assert.equal(stopCalls, 0, "歌词窗不能调用 player_stop");
  assert.equal(toasts.length, 0, "歌词窗不能弹未登录提示");
});

test("主窗口（默认 init）：未登录继续播在线曲目时仍会拦下并提示", async () => {
  const store = freshStore(false);
  await store.init();

  handlers.get(EVT.state)(onlinePlayingPayload());

  assert.equal(stopCalls, 1, "主窗口应停掉未登录的在线播放");
  assert.equal(toasts.length, 1, "主窗口应提示需要登录同步账号");
});
