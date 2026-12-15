/**
 * Tauri 客户端 ↔ LeonMusic Web 云同步数据映射（纯函数）。
 *
 * Web 端同步 schema：settings / playlists / onlineTracks / cookie。
 * Tauri 端本地曲库与音频文件不上云；只同步用户歌单、收藏或歌单引用到的在线曲目、
 * 可跨端对齐的通用设置字段以及可选的网易云 Cookie。
 *
 * 在线曲目 id 对齐：
 *   Tauri  `netease:<songId>`       ↔ Web `ne:<songId>`
 *   Tauri  `qq:<mid>`               ↔ Web `qq:<mid>`
 *   Tauri  `netease:qq:<mid>`（网易云插件导入的 QQ 歌单）→ Web `qq:<mid>`
 *   Web 的酷狗曲目 `kg:<id>` 在 Tauri 端没有对应插件，导入时跳过元数据，
 *   但歌单里的原始 id 会原样保留并回传。
 */
import type { Playlist, Settings, SyncPlaylist, Track } from "@/types";

export type WebOnlineSource = "netease" | "qq" | "kugou";

export interface WebSyncTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  format: string | null;
  bitrate: number | null;
  sampleRate: number | null;
  fileName: string;
  fileSize: number;
  cover: string | null;
  addedAt: number;
  favorite: boolean;
  lastPlayedAt: number | null;
  playCount: number;
  lrcText: string | null;
  source: WebOnlineSource;
  onlineId: string;
  vip: boolean;
}

export interface WebPlaylist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SyncSection<T> {
  value: T;
  updatedAt: number;
}

export interface WebSyncSections {
  settings: SyncSection<Record<string, unknown>> | null;
  playlists: SyncSection<WebPlaylist[]> | null;
  onlineTracks: SyncSection<WebSyncTrack[]> | null;
  cookie: SyncSection<string> | null;
}

export type SyncSectionName = "settings" | "playlists" | "onlineTracks" | "cookie";
export const SYNC_SECTION_NAMES: SyncSectionName[] = [
  "settings",
  "playlists",
  "onlineTracks",
  "cookie",
];
export type SyncPayload = Partial<Record<SyncSectionName, unknown>>;

const SOURCE_WEB_PREFIX: Record<WebOnlineSource, string> = {
  netease: "ne:",
  qq: "qq:",
  kugou: "kg:",
};
const SOURCE_TAURI_PREFIX: Record<WebOnlineSource, string> = {
  netease: "netease:",
  qq: "qq:",
  kugou: "kugou:",
};

export interface OnlineIdentity {
  source: WebOnlineSource;
  onlineId: string;
  /** Tauri 侧 Track.id */
  tauriId: string;
  /** Web 侧 Track.id */
  webId: string;
}

/** 解析 Tauri Track 的在线来源与实际音源 id（兼容外部歌单前缀 `qq:<mid>` / `netease:qq:<mid>`） */
export function tauriOnlineIdentity(t: Track | null | undefined): OnlineIdentity | null {
  if (!t || t.source.kind !== "plugin") return null;
  const pluginId = t.source.pluginId;
  let raw = String(t.pluginTrackId ?? "").trim();
  let src: string = pluginId;
  if (!raw) {
    raw = t.id.startsWith(`${pluginId}:`) ? t.id.slice(pluginId.length + 1) : t.id;
  }
  // 最多剥 3 层前缀：`qq:mid`（netease 插件导入的 QQ 歌单）、
  // 带宿主前缀的 `netease:qq:mid`、以及 kg/kugou 同义前缀。
  for (let depth = 0; depth < 3; depth++) {
    const m = /^(netease|qq|kugou|kg):(.+)$/.exec(raw);
    if (!m) break;
    const next = m[1] === "kg" ? "kugou" : m[1];
    if (next !== src) src = next;
    raw = m[2];
  }
  if (src !== "netease" && src !== "qq" && src !== "kugou") return null;
  const onlineId = raw.trim();
  if (!onlineId) return null;
  const source = src as WebOnlineSource;
  return {
    source,
    onlineId,
    tauriId: `${SOURCE_TAURI_PREFIX[source]}${onlineId}`,
    webId: `${SOURCE_WEB_PREFIX[source]}${onlineId}`,
  };
}

/** Web 曲目 id 是否对应 Tauri 可解析的在线音源（酷狗暂无内置插件，跳过元数据） */
export function webTrackToTauriTrack(t: WebSyncTrack): Track | null {
  let source: WebOnlineSource | null = null;
  let onlineId = t.onlineId;
  if (t.source === "netease" && /^ne:/.test(t.id)) {
    source = "netease";
    if (!onlineId) onlineId = t.id.slice(3);
  } else if (t.source === "qq") {
    source = "qq";
    if (!onlineId && /^qq:/.test(t.id)) onlineId = t.id.slice(3);
  } else if (t.source === "kugou") {
    return null;
  }
  if (!source || !onlineId) return null;
  const pluginId = source;
  return {
    id: `${SOURCE_TAURI_PREFIX[source]}${onlineId}`,
    source: { kind: "plugin", pluginId },
    title: t.title || "未知歌曲",
    artist: t.artist || "未知歌手",
    album: t.album || "",
    durationMs: Number(t.durationMs) || 0,
    coverPath: null,
    coverUrl: t.cover || null,
    filePath: null,
    pluginTrackId: onlineId,
    format: t.format,
    bitrate: t.bitrate,
    sampleRate: t.sampleRate,
    channels: null,
    vip: !!t.vip,
    addedAt: Number(t.addedAt) || Date.now(),
  };
}

export function tauriTrackToWebTrack(t: Track, favorite: boolean): WebSyncTrack | null {
  const id = tauriOnlineIdentity(t);
  if (!id) return null;
  return {
    id: id.webId,
    title: t.title || "未知歌曲",
    artist: t.artist || "未知歌手",
    album: t.album || "",
    durationMs: Number(t.durationMs) || 0,
    format: t.format ?? null,
    bitrate: t.bitrate ?? null,
    sampleRate: t.sampleRate ?? null,
    fileName: `${id.source}://${id.onlineId}`,
    fileSize: 0,
    cover: t.coverUrl || null,
    addedAt: Number(t.addedAt) || Date.now(),
    favorite: !!favorite,
    lastPlayedAt: null,
    playCount: 0,
    lrcText: null,
    source: id.source,
    onlineId: id.onlineId,
    vip: !!t.vip,
  };
}

/** 把导出或刚写入的在线曲目集合拍成 Web onlineTracks（按 webId 去重） */
export function tauriTracksToWebOnline(
  tracks: Track[],
  favoriteIds: Set<string>,
): WebSyncTrack[] {
  const map = new Map<string, WebSyncTrack>();
  for (const t of tracks) {
    const web = tauriTrackToWebTrack(t, favoriteIds.has(t.id));
    if (!web) continue;
    const prev = map.get(web.id);
    if (prev) {
      if (web.favorite) prev.favorite = true;
      continue;
    }
    map.set(web.id, web);
  }
  return [...map.values()];
}

/** 歌单里的 Tauri 原始 track id → Web 曲目 id（未知 / 本地 id 原样保留，让对端按悬空引用处理） */
export function tauriTrackIdToWeb(
  id: string,
  onlineWebIdByTauriId?: Map<string, string>,
): string {
  const mapped = onlineWebIdByTauriId?.get(id);
  if (mapped) return mapped;
  const nestedQq = /^netease:qq:(.+)$/.exec(id);
  if (nestedQq) return `qq:${nestedQq[1]}`;
  const nestedKg = /^netease:(?:kugou|kg):(.+)$/.exec(id);
  if (nestedKg) return `kg:${nestedKg[1]}`;
  if (id.startsWith("netease:")) return `ne:${id.slice("netease:".length)}`;
  return id;
}

/** Web 歌单里的曲目 id → Tauri 原始 track id（`ne:` → `netease:`；其余原样） */
export function webTrackIdToTauri(id: string): string {
  if (id.startsWith("ne:")) return `netease:${id.slice(3)}`;
  return id;
}

export function tauriPlaylistsToWeb(
  lists: SyncPlaylist[],
  onlineWebIdByTauriId?: Map<string, string>,
): WebPlaylist[] {
  return lists.map((p) => ({
    id: p.id,
    name: p.name,
    trackIds: p.trackIds.map((id) => tauriTrackIdToWeb(id, onlineWebIdByTauriId)),
    createdAt: Number(p.createdAt) || Date.now(),
    updatedAt: Number(p.updatedAt) || Date.now(),
  }));
}

export function webPlaylistsToTauri(lists: WebPlaylist[]): SyncPlaylist[] {
  return lists.map((p) => ({
    id: p.id,
    name: p.name,
    trackIds: p.trackIds.map(webTrackIdToTauri),
    createdAt: Number(p.createdAt) || Date.now(),
    updatedAt: Number(p.updatedAt) || Date.now(),
  }));
}

/** 生成 Tauri track id → Web track id 映射（来自 DB 导出的在线曲目） */
export function onlineWebIdMap(tracks: Track[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const t of tracks) {
    const id = tauriOnlineIdentity(t);
    if (id) map.set(t.id, id.webId);
  }
  return map;
}

// ---------- 设置字段映射 ----------
export function settingsToWeb(s: Settings): Record<string, unknown> {
  const opacity = Math.min(0.85, Math.max(0.05, (Number(s.bgOpacity) || 35) / 100));
  return {
    theme: s.theme,
    accent: s.accent,
    volume: s.volume,
    speed: s.speed,
    repeat: s.repeat,
    shuffle: s.shuffle,
    lyricFontSize: s.lyricFontSize,
    lyricAlign: s.lyricAlign,
    bgEnabled: s.bgEnabled,
    bgOpacity: Number(opacity.toFixed(3)),
  };
}

/** 把远端设置映射成 Tauri 可接受的补丁（只含两边都有的字段，忽略不认识的） */
export function webSettingsToTauriPatch(raw: Record<string, unknown>): Partial<Settings> {
  const p: Partial<Settings> = {};
  if (raw.theme === "system" || raw.theme === "light" || raw.theme === "dark") p.theme = raw.theme;
  if (typeof raw.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.accent)) p.accent = raw.accent;
  if (typeof raw.volume === "number" && Number.isFinite(raw.volume)) {
    p.volume = Math.min(1, Math.max(0, raw.volume));
  }
  if (typeof raw.speed === "number" && Number.isFinite(raw.speed)) {
    p.speed = Math.min(2, Math.max(0.5, raw.speed));
  }
  if (raw.repeat === "off" || raw.repeat === "all" || raw.repeat === "one") p.repeat = raw.repeat;
  if (typeof raw.shuffle === "boolean") p.shuffle = raw.shuffle;
  if (typeof raw.lyricFontSize === "number" && Number.isFinite(raw.lyricFontSize)) {
    p.lyricFontSize = Math.round(Math.min(56, Math.max(20, raw.lyricFontSize)));
  }
  if (raw.lyricAlign === "left" || raw.lyricAlign === "center") p.lyricAlign = raw.lyricAlign;
  if (typeof raw.bgEnabled === "boolean") p.bgEnabled = raw.bgEnabled;
  if (typeof raw.bgOpacity === "number" && Number.isFinite(raw.bgOpacity)) {
    p.bgOpacity = Math.round(Math.min(100, Math.max(5, raw.bgOpacity * 100)));
  }
  return p;
}

// ---------- 远端数据清洗 ----------
export function normalizeWebPlaylists(raw: unknown): WebPlaylist[] {
  if (!Array.isArray(raw)) return [];
  const out: WebPlaylist[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as Partial<WebPlaylist>;
    if (typeof p.id !== "string" || !p.id || typeof p.name !== "string") continue;
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      name: p.name.trim() || "未命名歌单",
      trackIds: Array.isArray(p.trackIds)
        ? p.trackIds.filter((x): x is string => typeof x === "string" && !!x)
        : [],
      createdAt: Number(p.createdAt) || Date.now(),
      updatedAt: Number(p.updatedAt) || Date.now(),
    });
  }
  return out;
}

export function normalizeWebOnlineTracks(raw: unknown): WebSyncTrack[] {
  if (!Array.isArray(raw)) return [];
  const out: WebSyncTrack[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Partial<WebSyncTrack>;
    const source = r.source;
    if (source !== "netease" && source !== "qq" && source !== "kugou") continue;
    if (typeof r.id !== "string" || !r.id || typeof r.onlineId !== "string" || !r.onlineId) continue;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      title: typeof r.title === "string" && r.title ? r.title : "未知歌曲",
      artist: typeof r.artist === "string" && r.artist ? r.artist : "未知歌手",
      album: typeof r.album === "string" ? r.album : "",
      durationMs: Number(r.durationMs) || 0,
      format: typeof r.format === "string" ? r.format : null,
      bitrate: typeof r.bitrate === "number" ? r.bitrate : null,
      sampleRate: typeof r.sampleRate === "number" ? r.sampleRate : null,
      fileName:
        typeof r.fileName === "string" && r.fileName
          ? r.fileName
          : `${source}://${r.onlineId}`,
      fileSize: Number(r.fileSize) || 0,
      cover: typeof r.cover === "string" && r.cover ? r.cover : null,
      addedAt: Number(r.addedAt) || Date.now(),
      favorite: !!r.favorite,
      lastPlayedAt: typeof r.lastPlayedAt === "number" ? r.lastPlayedAt : null,
      playCount: Number(r.playCount) || 0,
      lrcText: typeof r.lrcText === "string" && r.lrcText.trim() ? r.lrcText : null,
      source,
      onlineId: r.onlineId,
      vip: !!r.vip,
    });
  }
  return out;
}

/** 首次登录合并：同一 id 以云端为准，只在本机存在的条目保留（随后推上去） */
export function mergeWebPlaylists(
  local: WebPlaylist[],
  remote: WebPlaylist[],
): { list: WebPlaylist[]; localOnly: boolean } {
  const ids = new Set(remote.map((p) => p.id));
  const list = remote.map((p) => ({ ...p, trackIds: [...p.trackIds] }));
  let localOnly = false;
  for (const p of local) {
    if (!ids.has(p.id)) {
      list.push({ ...p, trackIds: [...p.trackIds] });
      localOnly = true;
    }
  }
  return { list, localOnly };
}

export function mergeWebOnlineTracks(
  local: WebSyncTrack[],
  remote: WebSyncTrack[],
): { list: WebSyncTrack[]; localOnly: boolean } {
  const ids = new Set(remote.map((t) => t.id));
  const list = remote.map((t) => ({ ...t }));
  let localOnly = false;
  for (const t of local) {
    if (!ids.has(t.id)) {
      list.push({ ...t });
      localOnly = true;
    }
  }
  return { list, localOnly };
}

/** 便于判断歌单是否真的变化（忽略纯引用同一数据时的对象身份差异） */
export function playlistSignature(lists: Playlist[]): string {
  return JSON.stringify(
    lists.map((p) => [p.id, p.name, p.updatedAt, p.system]),
  );
}
