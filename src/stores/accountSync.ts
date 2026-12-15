/**
 * LeonMusic 同步账号 store（与 LeonMusic Web 共用同一套邀请码账号）。
 *
 * 同步范围：设置（通用字段）、用户歌单、收藏 / 歌单引用到的在线曲目元数据、可选的网易云 Cookie。
 * 本地音频文件不上云；采用与 Web 端相同的模块级 LWW（服务端按 updatedAt 覆盖）。
 */
import { defineStore } from "pinia";
import { computed, nextTick, reactive, ref, watch, type WatchStopHandle } from "vue";

import { accountSync, errorText, library as libraryApi } from "@/api/ipc";
import {
  SYNC_SECTION_NAMES,
  mergeWebOnlineTracks,
  mergeWebPlaylists,
  normalizeWebOnlineTracks,
  normalizeWebPlaylists,
  onlineWebIdMap,
  settingsToWeb,
  tauriOnlineIdentity,
  tauriPlaylistsToWeb,
  tauriTracksToWebOnline,
  webPlaylistsToTauri,
  webSettingsToTauriPatch,
  webTrackToTauriTrack,
  type SyncPayload,
  type SyncSectionName,
  type WebSyncSections,
  type WebSyncTrack,
} from "@/utils/accountSync";
import type { Settings, Track } from "@/types";

import { setOnlineAccess } from "@/utils/onlineAccess";
import { useLibraryStore } from "./library";
import { useSettingsStore } from "./settings";
import { useUiStore } from "./ui";

const SERVER_KEY = "leonmusic.sync.server";
const TOKEN_KEY = "leonmusic.sync.token";
const USER_KEY = "leonmusic.sync.user";
const META_KEY = "leonmusic.sync.meta";
const COOKIE_KEY = "leonmusic.sync.cookie";

const SECTION_LABEL: Record<SyncSectionName, string> = {
  settings: "设置",
  playlists: "歌单",
  onlineTracks: "在线收藏",
  cookie: "网易云 Cookie",
};

export interface SyncUser {
  username: string;
  role: "admin" | "user";
}

interface SyncMeta {
  username: string;
  sections: Partial<Record<SyncSectionName, number>>;
}

class SyncApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "SyncApiError";
    this.status = status;
  }
}

function read(key: string): string {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function write(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function loadUser(): SyncUser | null {
  const raw = read(USER_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SyncUser>;
    if (!v || typeof v.username !== "string" || !v.username) return null;
    return { username: v.username, role: v.role === "admin" ? "admin" : "user" };
  } catch {
    return null;
  }
}

function loadMeta(): SyncMeta | null {
  const raw = read(META_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SyncMeta>;
    if (!v || typeof v.username !== "string" || !v.username) return null;
    return {
      username: v.username,
      sections: v.sections && typeof v.sections === "object" ? v.sections : {},
    };
  } catch {
    return null;
  }
}

function normalizeServer(input: string): string {
  const s = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/i.test(s)) {
    throw new Error("请输入以 http:// 或 https:// 开头的同步服务器地址");
  }
  return s;
}

function errText(e: unknown): string {
  if (e instanceof SyncApiError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return errorText(e) || "同步失败，请稍后再试";
}

function readSections(resp: Record<string, unknown>): WebSyncSections {
  const out: WebSyncSections = {
    settings: null,
    playlists: null,
    onlineTracks: null,
    cookie: null,
  };
  const raw = resp.sections;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const map = raw as Record<string, unknown>;
  for (const name of SYNC_SECTION_NAMES) {
    const sec = map[name];
    if (!sec || typeof sec !== "object" || Array.isArray(sec)) continue;
    const s = sec as { value?: unknown; updatedAt?: unknown };
    if (!("value" in s)) continue;
    (out as unknown as Record<string, unknown>)[name] = {
      value: s.value,
      updatedAt: Number(s.updatedAt) || 0,
    };
  }
  return out;
}

export const useAccountSyncStore = defineStore("accountSync", () => {
  const settingsStore = useSettingsStore();
  const library = useLibraryStore();
  const ui = useUiStore();

  const OK_TOAST_INTERVAL = 2500;
  const FAIL_TOAST_INTERVAL = 300_000;
  let lastOkToast = { text: "", at: 0 };
  let lastFailToast = { text: "", at: 0 };

  /** 同步成功提示（相同文案 2.5 秒内去重；手动操作的 force=true 总是提示）。 */
  function toastOk(text: string, force = false): void {
    const now = Date.now();
    if (!force && text === lastOkToast.text && now - lastOkToast.at < OK_TOAST_INTERVAL) return;
    lastOkToast = { text, at: now };
    ui.toast(text, "success", { strong: true });
  }

  /** 同步失败提示（同一错误 5 分钟内去重，避免后台轮询刷屏；手动操作 force=true）。 */
  function toastFail(text: string, force = false): void {
    const now = Date.now();
    if (!force && text === lastFailToast.text && now - lastFailToast.at < FAIL_TOAST_INTERVAL) return;
    lastFailToast = { text, at: now };
    ui.toast(text, "error", { strong: true });
  }

  function labels(names: Iterable<SyncSectionName>): string {
    return [...new Set(names)].map((n) => SECTION_LABEL[n]).join("、");
  }

  const server = ref(read(SERVER_KEY));
  const token = ref(read(TOKEN_KEY));
  const user = ref<SyncUser | null>(token.value ? loadUser() : null);
  const cookieEnabled = ref(read(COOKIE_KEY) === "1");
  const ready = ref(false);
  const busy = ref(false);
  const syncing = ref(false);
  const lastError = ref("");
  const lastSyncAt = ref<number | null>(null);
  const loggedIn = computed(() => !!user.value && !!token.value);

  // 在线音源门禁：登录 / 退出 / 会话过期时立即同步给 player / library 等模块
  // flush: "sync"：登录态一变立刻更新门禁，避免同一 tick 内（例如退出登录后
  // 紧接着的播放操作）onlineAllowed() 还停留在旧值。
  watch(loggedIn, (on) => setOnlineAccess(on), { immediate: true, flush: "sync" });

  let meta: SyncMeta | null = loadMeta();
  /** 本地待同步改动（仅标记；不再自动推送，点击「立即同步」时统一上传） */
  const dirty = reactive(new Set<SyncSectionName>());
  const pending = computed(() => dirty.size > 0);
  let applying = false;
  let pushBusy = false;
  let pulling = false;
  let watchersStarted = false;
  const stops: WatchStopHandle[] = [];
  let initPromise: Promise<void> | null = null;

  function persistMeta(): void {
    write(META_KEY, meta ? JSON.stringify(meta) : "");
  }

  function persistUser(): void {
    write(USER_KEY, user.value ? JSON.stringify(user.value) : "");
  }

  async function api(
    method: "GET" | "POST" | "DELETE",
    path: string,
    opts: { body?: unknown; auth?: boolean; base?: string } = {},
  ): Promise<Record<string, unknown>> {
    const base = (opts.base ?? server.value).replace(/\/+$/, "");
    if (!base) throw new Error("请先填写同步服务器地址");
    const res = await accountSync.request(
      method,
      `${base}${path}`,
      opts.auth === false ? null : token.value,
      opts.body,
    );
    const body =
      res.body && typeof res.body === "object" && !Array.isArray(res.body)
        ? (res.body as Record<string, unknown>)
        : null;
    if (!body) throw new SyncApiError(`同步服务返回异常（HTTP ${res.status}）`, res.status);
    if (res.status < 200 || res.status >= 300 || body.ok !== true) {
      const msg =
        typeof body.error === "string" && body.error ? body.error : `同步服务返回 HTTP ${res.status}`;
      throw new SyncApiError(msg, res.status);
    }
    return body;
  }

  // ---------- 网易云 Cookie（插件配置） ----------
  function neteasePlugin() {
    return settingsStore.pluginList.find((p) => p.manifest.id === "netease") ?? null;
  }
  function readNeteaseCookie(): string {
    return neteasePlugin()?.config?.cookie || "";
  }
  async function applyNeteaseCookie(cookie: string): Promise<void> {
    const p = neteasePlugin();
    if (!p) return;
    if ((p.config?.cookie || "") === cookie) return;
    await settingsStore.setPluginConfig("netease", { ...(p.config ?? {}), cookie });
  }

  // ---------- 脏标记 ----------
  function markDirty(name: SyncSectionName): void {
    if (applying || !loggedIn.value) return;
    dirty.add(name);
  }

  function ensureWatchers(): void {
    if (watchersStarted) return;
    watchersStarted = true;
    stops.push(
      watch(
        () => settingsStore.value,
        () => {
          if (!applying && loggedIn.value) markDirty("settings");
        },
        { deep: true },
      ),
    );
    stops.push(
      watch(
        () => [library.playlists, library.playlistTracks, library.favorites],
        () => {
          if (applying || !loggedIn.value) return;
          markDirty("playlists");
          markDirty("onlineTracks");
        },
        { deep: true },
      ),
    );
    stops.push(
      watch(
        () => neteasePlugin()?.config?.cookie ?? "",
        (val, old) => {
          if (val === old || applying || !loggedIn.value || !cookieEnabled.value) return;
          markDirty("cookie");
        },
      ),
    );
  }

  // ---------- 应用远端模块 ----------
  async function applySettingsRemote(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const patch = webSettingsToTauriPatch(raw as Record<string, unknown>);
    const cur = settingsStore.value;
    const changed: Partial<Settings> = {};
    (Object.keys(patch) as (keyof Settings)[]).forEach((k) => {
      if (patch[k] !== undefined && cur[k] !== patch[k]) {
        (changed as Record<string, unknown>)[k] = patch[k];
      }
    });
    if (Object.keys(changed).length) await settingsStore.save(changed);
  }

  async function applyOnlineRemote(remote: WebSyncTrack[]): Promise<void> {
    const mappedTracks: Track[] = [];
    // webId → 远端收藏状态，以及该曲目在本机应写入的歌单收藏 track id
    const wanted = new Map<string, { favorite: boolean; trackId: string }>();
    for (const t of remote) {
      const tt = webTrackToTauriTrack(t);
      if (!tt) continue;
      const ident = tauriOnlineIdentity(tt);
      if (!ident) continue;
      mappedTracks.push(tt);
      const prev = wanted.get(ident.webId);
      if (prev) prev.favorite = prev.favorite || !!t.favorite;
      else wanted.set(ident.webId, { favorite: !!t.favorite, trackId: tt.id });
    }
    if (mappedTracks.length) await libraryApi.upsertTracks(mappedTracks);

    // 本机已收藏的在线曲目：按 webId 对齐（兼容 `netease:qq:<mid>` 这类其它插件导入的曲目 id）
    const favs = await libraryApi.favorites();
    const localFavByWeb = new Map<string, Track>();
    const localOtherFavs: Track[] = [];
    for (const f of favs) {
      if (f.source.kind !== "plugin") continue;
      const ident = tauriOnlineIdentity(f);
      if (ident) {
        localFavByWeb.set(ident.webId, f);
      } else {
        localOtherFavs.push(f);
      }
    }
    const favChanged: Array<Promise<unknown>> = [];
    for (const [webId, want] of wanted) {
      const cur = localFavByWeb.get(webId);
      if (cur) {
        if (want.favorite) want.trackId = cur.id;
        else favChanged.push(libraryApi.setFavorite(cur.id, false));
      } else if (want.favorite) {
        favChanged.push(libraryApi.setFavorite(want.trackId, true));
      }
    }
    // 远端权威：本机收藏但远端已不存在的在线曲目取消收藏（本地文件收藏不动）
    for (const [webId, f] of localFavByWeb) {
      if (!wanted.has(webId)) favChanged.push(libraryApi.setFavorite(f.id, false));
    }
    for (const f of localOtherFavs) {
      const pid = f.source.kind === "plugin" ? f.source.pluginId : "";
      if (pid === "netease" || pid === "qq") favChanged.push(libraryApi.setFavorite(f.id, false));
    }
    if (favChanged.length) await Promise.all(favChanged);
    await library.refresh();
  }

  async function applySection(name: SyncSectionName, value: unknown): Promise<void> {
    if (name === "settings") {
      await applySettingsRemote(value);
    } else if (name === "playlists") {
      const list = webPlaylistsToTauri(normalizeWebPlaylists(value));
      await accountSync.importPlaylists(list);
      await library.refresh();
    } else if (name === "onlineTracks") {
      await applyOnlineRemote(normalizeWebOnlineTracks(value));
    } else if (name === "cookie") {
      if (cookieEnabled.value && typeof value === "string") await applyNeteaseCookie(value);
    }
  }

  // ---------- 推送 ----------
  async function pushNow(opts: { notify?: boolean } = {}): Promise<boolean> {
    const notify = opts.notify !== false;
    if (!loggedIn.value || pushBusy) return true;
    const names = [...dirty];
    if (!names.length) return true;
    pushBusy = true;
    syncing.value = true;
    try {
      const payload: SyncPayload = {};
      const pushed = new Set<SyncSectionName>();
      let dbOnline: Track[] | null = null;
      let webMap: Map<string, string> | null = null;
      const getOnline = async () => {
        if (!dbOnline) {
          dbOnline = await accountSync.exportOnlineTracks();
          webMap = onlineWebIdMap(dbOnline);
        }
        return { tracks: dbOnline, map: webMap as Map<string, string> };
      };

      for (const name of names) {
        if (name === "settings") {
          payload.settings = settingsToWeb(settingsStore.value);
          pushed.add(name);
        } else if (name === "playlists") {
          const { map } = await getOnline();
          const raw = await accountSync.exportPlaylists();
          payload.playlists = tauriPlaylistsToWeb(raw, map);
          pushed.add(name);
        } else if (name === "onlineTracks") {
          const { tracks } = await getOnline();
          const favs = await libraryApi.favorites();
          const favIds = new Set(favs.map((t) => t.id));
          payload.onlineTracks = tauriTracksToWebOnline(tracks, favIds);
          pushed.add(name);
        } else if (name === "cookie") {
          if (!cookieEnabled.value) continue;
          const cookie = readNeteaseCookie();
          if (!cookie) continue;
          payload.cookie = cookie;
          pushed.add(name);
        }
      }
      if (!pushed.size) {
        for (const n of names) dirty.delete(n);
        return true;
      }
      const resp = await api("POST", "/api/sync", { body: { sections: payload } });
      const sections = readSections(resp);
      await ingestSections(sections, pushed, payload);
      const done = [...pushed];
      // 只清除本次推送的模块；推送期间新产生的改动保留为待同步
      for (const n of pushed) dirty.delete(n);
      for (const n of names) if (!pushed.has(n)) dirty.delete(n);
      lastError.value = "";
      lastSyncAt.value = Date.now();
      if (notify) toastOk(`同步成功：${labels(done)}`);
      return true;
    } catch (e) {
      if (e instanceof SyncApiError && e.status === 401) {
        clearSession("登录已过期，请重新登录");
        toastFail("登录已过期，请重新登录", true);
        return false;
      }
      const msg = errText(e);
      lastError.value = msg;
      if (notify) toastFail(`同步失败：${msg}`);
      return false;
    } finally {
      pushBusy = false;
      syncing.value = false;
    }
  }

  async function ingestSections(
    sections: WebSyncSections | null,
    pushed?: Set<SyncSectionName>,
    payload?: SyncPayload,
  ): Promise<void> {
    if (!sections || !user.value) return;
    if (!meta || meta.username !== user.value.username) {
      meta = { username: user.value.username, sections: {} };
    }
    applying = true;
    try {
      for (const name of SYNC_SECTION_NAMES) {
        const sec = sections[name];
        if (!sec) continue;
        if (name === "cookie" && !cookieEnabled.value) continue;
        const at = Number(sec.updatedAt) || 0;
        const known = meta.sections[name] ?? 0;
        if (pushed?.has(name)) {
          const same = JSON.stringify(payload?.[name]) === JSON.stringify(sec.value);
          if (!same) await applySection(name, sec.value);
          meta.sections[name] = at;
        } else if (at > known) {
          await applySection(name, sec.value);
          meta.sections[name] = at;
        }
      }
      persistMeta();
    } finally {
      await nextTick();
      applying = false;
    }
  }

  // ---------- 拉取 / 首次合并 ----------
  async function handleFirstSync(
    sections: WebSyncSections,
    opts: { notifyPush?: boolean } = {},
  ): Promise<{ applied: SyncSectionName[]; pushed: boolean }> {
    const username = user.value?.username;
    if (!username) return { applied: [], pushed: false };
    meta = { username, sections: {} };
    const pushSet = new Set<SyncSectionName>();
    const applied: SyncSectionName[] = [];
    applying = true;
    try {
      // 设置：远端有则采用，无则把本机作为种子上传
      const ssec = sections.settings;
      if (ssec && ssec.value && typeof ssec.value === "object") {
        await applySettingsRemote(ssec.value);
        applied.push("settings");
        meta.sections.settings = Number(ssec.updatedAt) || 0;
      } else {
        pushSet.add("settings");
      }

      const [rawPlaylists, dbOnline, favs] = await Promise.all([
        accountSync.exportPlaylists(),
        accountSync.exportOnlineTracks(),
        libraryApi.favorites(),
      ]);
      const favIds = new Set(favs.map((t) => t.id));
      const localOnline = tauriTracksToWebOnline(dbOnline, favIds);
      const webMap = onlineWebIdMap(dbOnline);
      const localPlaylists = tauriPlaylistsToWeb(rawPlaylists, webMap);

      const psec = sections.playlists;
      if (psec) {
        const remote = normalizeWebPlaylists(psec.value);
        if (!localPlaylists.length) {
          await applySection("playlists", remote);
          applied.push("playlists");
          meta.sections.playlists = Number(psec.updatedAt) || 0;
        } else {
          const { list, localOnly } = mergeWebPlaylists(localPlaylists, remote);
          await applySection("playlists", list);
          applied.push("playlists");
          if (localOnly) pushSet.add("playlists");
          else meta.sections.playlists = Number(psec.updatedAt) || 0;
        }
      } else if (localPlaylists.length) {
        pushSet.add("playlists");
      }

      const tsec = sections.onlineTracks;
      if (tsec) {
        const remote = normalizeWebOnlineTracks(tsec.value);
        if (!localOnline.length) {
          await applySection("onlineTracks", remote);
          applied.push("onlineTracks");
          meta.sections.onlineTracks = Number(tsec.updatedAt) || 0;
        } else {
          const { list, localOnly } = mergeWebOnlineTracks(localOnline, remote);
          await applySection("onlineTracks", list);
          applied.push("onlineTracks");
          if (localOnly) pushSet.add("onlineTracks");
          else meta.sections.onlineTracks = Number(tsec.updatedAt) || 0;
        }
      } else if (localOnline.length) {
        pushSet.add("onlineTracks");
      }

      if (cookieEnabled.value) {
        const csec = sections.cookie;
        const remoteCookie = csec && typeof csec.value === "string" ? csec.value : "";
        if (remoteCookie) {
          await applyNeteaseCookie(remoteCookie);
          applied.push("cookie");
          meta.sections.cookie = Number(csec?.updatedAt) || 0;
        } else if (readNeteaseCookie()) {
          pushSet.add("cookie");
        } else if (csec) {
          meta.sections.cookie = Number(csec.updatedAt) || 0;
        }
      }
      persistMeta();
    } finally {
      await nextTick();
      applying = false;
    }
    dirty.clear();
    for (const n of pushSet) dirty.add(n);
    let pushed = false;
    if (dirty.size) {
      pushed = true;
      await pushNow({ notify: opts.notifyPush !== false });
    }
    lastSyncAt.value = Date.now();
    return { applied, pushed };
  }

  async function pullNow(notify = true): Promise<boolean> {
    if (!loggedIn.value || pulling || pushBusy) return false;
    pulling = true;
    try {
      const resp = await api("GET", "/api/sync");
      const sections = readSections(resp);
      if (!meta || meta.username !== user.value?.username) {
        const res = await handleFirstSync(sections, { notifyPush: notify });
        if (notify && res.applied.length && !res.pushed) {
          toastOk(`已从云端同步：${labels(res.applied)}`);
        }
        return true;
      }
      const changed: SyncSectionName[] = [];
      for (const name of SYNC_SECTION_NAMES) {
        if (name === "cookie" && !cookieEnabled.value) continue;
        const sec = sections[name];
        if (!sec) continue;
        if ((Number(sec.updatedAt) || 0) > (meta.sections[name] ?? 0)) changed.push(name);
      }
      if (changed.length) {
        await ingestSections(sections);
        lastSyncAt.value = Date.now();
        if (notify) toastOk(`已从云端更新：${labels(changed)}`);
      }
      lastError.value = "";
      return true;
    } catch (e) {
      if (e instanceof SyncApiError && e.status === 401) {
        clearSession("登录已过期，请重新登录");
        toastFail("登录已过期，请重新登录", true);
        return false;
      }
      const msg = errText(e);
      lastError.value = msg;
      if (notify) toastFail(`同步失败：${msg}`);
      return false;
    } finally {
      pulling = false;
    }
  }

  async function syncNow(): Promise<void> {
    if (!loggedIn.value) return;
    if (pulling || pushBusy) return;
    lastError.value = "";
    // 手动同步：先拉取云端更新（含首次合并），再把本地待同步改动上传；过程中不单独提示，最后统一反馈
    const pulled = await pullNow(false);
    if (!loggedIn.value) return; // 401 已提示并退出登录
    if (!pulled) {
      if (lastError.value) toastFail(`同步失败：${lastError.value}`, true);
      return;
    }
    if (dirty.size) {
      const pushed = await pushNow({ notify: false });
      if (!loggedIn.value) return;
      if (!pushed) {
        if (lastError.value) toastFail(`同步失败：${lastError.value}`, true);
        return;
      }
    }
    toastOk("同步成功", true);
  }

  // ---------- 会话 ----------
  function clearSession(message = ""): void {
    token.value = "";
    user.value = null;
    write(TOKEN_KEY, "");
    write(USER_KEY, "");
    meta = null;
    persistMeta();
    dirty.clear();
    syncing.value = false;
    lastError.value = message;
  }

  async function login(
    serverInput: string,
    username: string,
    password: string,
  ): Promise<void> {
    busy.value = true;
    lastError.value = "";
    try {
      const base = normalizeServer(serverInput);
      const name = username.trim();
      if (!name) throw new Error("请输入用户名");
      if (!password) throw new Error("请输入密码");
      const resp = await api("POST", "/api/auth/login", {
        base,
        auth: false,
        body: { username: name, password },
      });
      const tok = typeof resp.token === "string" ? resp.token : "";
      if (!tok) throw new Error("同步服务不支持客户端令牌登录，请更新站点上的 server 代码");
      const u = resp.user as Partial<SyncUser> | undefined;
      if (!u || typeof u.username !== "string") throw new Error("同步服务返回的账号信息异常");
      server.value = base;
      write(SERVER_KEY, base);
      token.value = tok;
      write(TOKEN_KEY, tok);
      user.value = { username: u.username, role: u.role === "admin" ? "admin" : "user" };
      persistUser();
      meta = null;
      persistMeta();
      ensureWatchers();
      const ok = await syncFirst();
      if (ok && !lastError.value && user.value) {
        toastOk(`已登录 ${user.value.username}，同步完成`, true);
      } else if (ok && lastError.value) {
        toastFail(`同步失败：${lastError.value}`, true);
      }
    } catch (e) {
      lastError.value = errText(e);
      toastFail(`登录失败：${lastError.value}`, true);
      throw e;
    } finally {
      busy.value = false;
    }
  }

  async function register(
    serverInput: string,
    username: string,
    password: string,
    invite: string,
  ): Promise<void> {
    busy.value = true;
    lastError.value = "";
    try {
      const base = normalizeServer(serverInput);
      const name = username.trim();
      if (!name) throw new Error("请输入用户名");
      if (password.length < 8) throw new Error("密码需为 8-128 位");
      if (!invite.trim()) throw new Error("请输入邀请码");
      const resp = await api("POST", "/api/auth/register", {
        base,
        auth: false,
        body: { username: name, password, invite: invite.trim() },
      });
      const tok = typeof resp.token === "string" ? resp.token : "";
      if (!tok) throw new Error("同步服务不支持客户端令牌登录，请更新站点上的 server 代码");
      const u = resp.user as Partial<SyncUser> | undefined;
      if (!u || typeof u.username !== "string") throw new Error("同步服务返回的账号信息异常");
      server.value = base;
      write(SERVER_KEY, base);
      token.value = tok;
      write(TOKEN_KEY, tok);
      user.value = { username: u.username, role: u.role === "admin" ? "admin" : "user" };
      persistUser();
      meta = null;
      persistMeta();
      ensureWatchers();
      const ok = await syncFirst();
      if (ok && !lastError.value && user.value) {
        toastOk(`已登录 ${user.value.username}，同步完成`, true);
      } else if (ok && lastError.value) {
        toastFail(`同步失败：${lastError.value}`, true);
      }
    } catch (e) {
      lastError.value = errText(e);
      toastFail(`注册失败：${lastError.value}`, true);
      throw e;
    } finally {
      busy.value = false;
    }
  }

  async function syncFirst(): Promise<boolean> {
    try {
      const resp = await api("GET", "/api/sync");
      await handleFirstSync(readSections(resp), { notifyPush: false });
      return true;
    } catch (e) {
      if (e instanceof SyncApiError && e.status === 401) {
        clearSession("登录已过期，请重新登录");
        toastFail("登录已过期，请重新登录", true);
        return false;
      }
      const msg = errText(e);
      lastError.value = msg;
      toastFail(`同步失败：${msg}`, true);
      return false;
    }
  }

  async function logout(): Promise<void> {
    const tok = token.value;
    const base = server.value;
    if (tok && base) {
      void api("POST", "/api/auth/logout", { base, body: {} }).catch(() => {
        /* 本地登出优先：服务端会话清理失败不影响 */
      });
    }
    clearSession("");
    ui.toast("已退出登录", "info");
  }

  async function setCookieEnabled(enabled: boolean): Promise<void> {
    cookieEnabled.value = enabled;
    write(COOKIE_KEY, enabled ? "1" : "");
    ui.toast(enabled ? "已开启网易云 Cookie 同步" : "已关闭网易云 Cookie 同步", "info");
    if (!enabled || !loggedIn.value) return;
    try {
      const resp = await api("GET", "/api/sync");
      const sections = readSections(resp);
      const csec = sections.cookie;
      const at = Number(csec?.updatedAt) || 0;
      if (csec && typeof csec.value === "string" && csec.value) {
        applying = true;
        try {
          await applyNeteaseCookie(csec.value);
          if (!meta || meta.username !== user.value?.username) {
            meta = { username: user.value?.username || "", sections: {} };
          }
          meta.sections.cookie = at;
          persistMeta();
          lastSyncAt.value = Date.now();
        } finally {
          await nextTick();
          applying = false;
        }
      } else if (readNeteaseCookie()) {
        markDirty("cookie");
      }
    } catch (e) {
      lastError.value = errText(e);
      toastFail(`同步失败：${lastError.value}`, true);
    }
  }

  async function init(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        await library.init();
      } catch {
        /* 曲库加载失败不阻塞账号恢复 */
      }
      if (!token.value) {
        ready.value = true;
        return;
      }
      // 只在登录 / 注册时自动同步一次；恢复会话（重启软件）不自动拉取，由用户手动点击「立即同步」
      ensureWatchers();
      try {
        const resp = await api("GET", "/api/auth/me");
        const u = resp.user as Partial<SyncUser> | null | undefined;
        if (!u || typeof u.username !== "string") {
          clearSession("登录已过期，请重新登录");
          toastFail("登录已过期，请重新登录", true);
          return;
        }
        user.value = { username: u.username, role: u.role === "admin" ? "admin" : "user" };
        persistUser();
      } catch (e) {
        if (e instanceof SyncApiError && e.status === 401) {
          clearSession("登录已过期，请重新登录");
          toastFail("登录已过期，请重新登录", true);
          return;
        }
        // 离线 / 服务暂时不可达：保留本地登录态，不自动同步
      } finally {
        ready.value = true;
      }
    })();
    return initPromise;
  }

  return {
    server,
    user,
    cookieEnabled,
    ready,
    busy,
    syncing,
    pending,
    lastError,
    lastSyncAt,
    loggedIn,
    init,
    login,
    register,
    logout,
    syncNow,
    pullNow,
    setCookieEnabled,
  };
});
