<script setup lang="ts">
/** 移动端聚合首页：顶部 chip + 大搜索框 + 双封面卡 + 推荐歌曲流。
 *  数据全部来自现有 store / IPC，不新增接口；「电台」是本地曲库的另一种切片。
 *  「推荐」tab 在网易云登录后取每日推荐（与桌面首页同源），未登录回落本地最近播放。 */
import { computed, onActivated, onMounted, ref, watch } from "vue";

import CoverArt from "@/components/CoverArt.vue";
import Icon from "@/components/Icon.vue";
import OnlineLockCard from "@/components/OnlineLockCard.vue";
import MobileTrackRow from "@/mobile/MobileTrackRow.vue";
import { plugins as pluginApi } from "@/api/ipc";
import { useAccountSyncStore } from "@/stores/accountSync";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import { ONLINE_LOGIN_TIP } from "@/utils/onlineAccess";
import type { RecommendFeed, RemotePlaylistMeta, Track } from "@/types";

const NETEASE = "netease";

const emit = defineEmits<{
  (e: "open-search", keyword?: string): void;
  (e: "open-settings"): void;
}>();

const library = useLibraryStore();
const player = usePlayerStore();
const ui = useUiStore();
const sync = useAccountSyncStore();
/** 在线音源门禁：未登录 LeonMusic 同步账号时只保留本地内容 */
const canOnline = computed(() => sync.loggedIn);
const tab = ref<"recommend" | "radio">("recommend");

/** 云端推荐：null = 还没拉到（未登录 / 失败），此时回落本地切片。
 *  网易云账号未绑定时接口仍返回「推荐新歌 / 个性推荐歌单」，同样展示。 */
const remote = ref<RecommendFeed | null>(null);
/** 官方排行榜（免登录可用，但同样以同步账号登录为前提） */
const toplists = ref<RemotePlaylistMeta[]>([]);
const openingId = ref("");
let loadedAt = 0;
const FEED_STALE_MS = 10 * 60 * 1000;

async function loadFeed(silent = false) {
  if (!canOnline.value) {
    remote.value = null;
    toplists.value = [];
    loadedAt = 0;
    return;
  }
  try {
    // 推荐流与排行榜并行拉取；榜单失败不阻塞推荐
    const [f, tl] = await Promise.all([
      pluginApi.recommendFeed(NETEASE, 12),
      pluginApi.toplists(NETEASE).catch(() => [] as RemotePlaylistMeta[]),
    ]);
    remote.value = f;
    toplists.value = tl.slice(0, 12);
    loadedAt = Date.now();
  } catch {
    if (!silent) {
      remote.value = null;
      toplists.value = [];
    }
  }
}

onMounted(() => void loadFeed());
/* 页面被 KeepAlive 缓存：没拿到云端流（未登录→刚登录 / 首拉失败）或
 * 数据超过 10 分钟时，切回首页静默补拉——登录完成回到首页必须能刷出推荐 */
onActivated(() => {
  const fresh = loadedAt && Date.now() - loadedAt < FEED_STALE_MS;
  if (!fresh || !remote.value?.tracks.length || !toplists.value.length) void loadFeed(true);
});

// 登录 / 退出同步账号时切换在线推荐：登录后自动拉取，退出后回到本地数据
watch(canOnline, (on) => {
  if (on) void loadFeed();
  else {
    remote.value = null;
    toplists.value = [];
    loadedAt = 0;
  }
});

/** 云端曲目：只要有货就展示（网易云未绑定账号时是「推荐新歌」） */
const remoteTracks = computed<Track[]>(() =>
  remote.value?.tracks.length ? remote.value.tracks.slice(0, 10) : [],
);
/** 云端推荐歌单：登录网易云后是每日推荐歌单，未绑定是「个性推荐歌单」 */
const remotePlaylists = computed<RemotePlaylistMeta[]>(() => remote.value?.playlists ?? []);

/** 未登录同步账号时只保留本地曲目，避免在线曲目出现在列表里却点播被拦 */
const localFavorites = computed(() => library.favorites.filter((t) => t.source.kind === "local"));
const localRecent = computed(() => library.recent.filter((t) => t.source.kind === "local"));

/** 首页列表：优先每日推荐，没有再用最近播放 / 收藏 / 本地库补齐。 */
const feed = computed<Track[]>(() => {
  const pick = (...groups: Track[][]) => {
    const seen = new Set<string>();
    return groups.flat().filter((t) => !seen.has(t.id) && seen.add(t.id)).slice(0, 10);
  };
  if (tab.value === "recommend" && remoteTracks.value.length) return remoteTracks.value;
  const recent = canOnline.value ? library.recent : localRecent.value;
  const favs = canOnline.value ? library.favorites : localFavorites.value;
  return tab.value === "recommend"
    ? pick(recent, favs, library.tracks)
    : pick(library.tracks, recent);
});

/** 「猜你喜欢」tile 的播放列表：登录后用全部收藏，未登录只用本地收藏 */
const quickFavorites = computed<Track[]>(() => {
  const favs = canOnline.value ? library.favorites : localFavorites.value;
  return favs.length ? favs : feed.value;
});

const sectionTitle = computed(() => {
  if (tab.value === "radio") return "本地曲库";
  if (remoteTracks.value.length) return remote.value?.loggedIn ? "每日推荐" : "推荐新歌";
  return "为你推荐";
});

/** 双封面卡：登录态下优先用每日推荐的云封面（coverUrl 可直接显示）；
 *  本地库歌曲的封面可能没扫描出来（coverPath 为空），只在未登录时兜底。 */
const tileA = computed(
  () =>
    remoteTracks.value[0] ??
    (canOnline.value ? library.favorites[0] : localFavorites.value[0]) ??
    (canOnline.value ? library.recent[0] : localRecent.value[0]) ??
    library.tracks[0] ??
    null,
);
const tileB = computed(
  () =>
    remoteTracks.value[1] ??
    library.tracks[library.tracks.length - 1] ??
    (canOnline.value ? library.recent[1] : localRecent.value[1]) ??
    tileA.value,
);

const tileASub = computed(() => {
  if (remoteTracks.value.length) return remote.value?.loggedIn ? "今日推荐" : "推荐新歌";
  const favCount = canOnline.value ? library.favorites.length : localFavorites.value.length;
  return favCount ? `${favCount} 首收藏` : "从收藏开始";
});
const tileBSub = computed(() =>
  remoteTracks.value.length ? (remote.value?.loggedIn ? "每日推荐" : "推荐新歌") : "本地曲库",
);

function playCount(n: number): string {
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
  if (n >= 10000) return `${Math.round(n / 10000)}万`;
  return String(n);
}

/** 点推荐歌单 / 排行榜：拉详情直接开播（移动端不单独做歌单详情页） */
async function openCloudPlaylist(p: RemotePlaylistMeta) {
  if (openingId.value) return;
  if (!canOnline.value) {
    ui.toast(ONLINE_LOGIN_TIP, "error", { strong: true });
    return;
  }
  openingId.value = p.id;
  try {
    const detail = await pluginApi.cloudPlaylist(NETEASE, p.id);
    if (!detail.tracks.length) {
      ui.toast("这个歌单还没有歌曲", "info");
      return;
    }
    if (await player.playTracks(detail.tracks, 0)) ui.toast(`正在播放「${detail.name}」`);
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : String(e), "error");
  } finally {
    openingId.value = "";
  }
}

function playAll(list: Track[]) {
  if (!canOnline.value) list = list.filter((t) => t.source.kind === "local");
  if (!list.length) {
    ui.toast(
      canOnline.value
        ? "还没有可播放的歌曲，先去在线搜索吧"
        : "本地曲库还没有歌曲，先去「本地音乐」导入吧",
      "info",
    );
    return;
  }
  void player.playTracks(list, 0);
}

async function playRow(t: Track) {
  const i = feed.value.findIndex((x) => x.id === t.id);
  if (await player.playTracks(feed.value, Math.max(0, i))) ui.toast("已开始播放");
}

async function fav(t: Track) {
  // 云端红心联动（网易云插件 2.14.0）：插件曲目直接同步网易云
  try {
    const on = await library.toggleFavoriteTrack(t);
    ui.toast(on ? "已加入我喜欢的音乐" : "已取消喜欢", "success");
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : "收藏失败", "error");
  }
}

/** 私人FM：按账号口味推一批歌直接开播（需要登录 LeonMusic 同步账号）。 */
const fmLoading = ref(false);
async function playFm() {
  if (fmLoading.value) return;
  if (!canOnline.value) {
    ui.toast(ONLINE_LOGIN_TIP, "error", { strong: true });
    return;
  }
  fmLoading.value = true;
  try {
    const tracks = await pluginApi.personalFm(NETEASE);
    if (!tracks.length) {
      ui.toast("私人FM没有返回歌曲，稍后再试", "info");
      return;
    }
    await player.playTracks(tracks, 0);
    ui.toast(`私人FM · ${tracks.length} 首`);
  } catch (e) {
    ui.toast(String(e), "error");
  } finally {
    fmLoading.value = false;
  }
}

async function more(t: Track) {
  if (await player.addToQueue([t], false)) ui.toast(`「${t.title}」已加入队列`);
}
</script>

<template>
  <div class="m-page home">
    <div class="m-top">
      <div class="chips">
        <button class="m-chip" :class="{ on: tab === 'recommend' }" @click="tab = 'recommend'">
          推荐
        </button>
        <button class="m-chip" :class="{ on: tab === 'radio' }" @click="tab = 'radio'">
          电台
        </button>
      </div>
      <button class="m-round" aria-label="设置" @click="emit('open-settings')">
        <Icon name="settings" :size="20" />
      </button>
    </div>

    <button class="search m-card" @click="emit('open-search')">
      <Icon name="search" :size="19" />
      <span>搜索歌曲，歌手</span>
    </button>

    <OnlineLockCard
      v-if="!canOnline"
      compact
      description="在线搜索、每日推荐与私人 FM 需要登录 LeonMusic 同步账号；本地曲库与本地歌曲不受影响，可直接播放。"
    />

    <div class="tiles">
      <button class="tile" @click="playAll(quickFavorites)">
        <CoverArt
          :cover-path="tileA?.coverPath"
          :cover-url="tileA?.coverUrl"
          size="100%"
          radius="0"
          class="bg"
        />
        <span class="veil" />
        <span class="txt">
          <b>猜你喜欢</b>
          <small>{{ tileASub }}</small>
        </span>
        <span class="play"><Icon name="play" :size="16" filled /></span>
      </button>

      <button class="tile" @click="playAll(library.tracks.length ? library.tracks : feed)">
        <CoverArt
          :cover-path="tileB?.coverPath"
          :cover-url="tileB?.coverUrl"
          size="100%"
          radius="0"
          class="bg"
        />
        <span class="veil" />
        <span class="txt">
          <b>新碟上架</b>
          <small>{{ tileBSub }}</small>
        </span>
        <span class="play"><Icon name="play" :size="16" filled /></span>
      </button>
    </div>

    <button v-if="canOnline" class="fm-card" :disabled="fmLoading" @click="playFm">
      <span class="fm-icon"><Icon name="radio" :size="20" /></span>
      <span class="fm-txt">
        <b>私人FM</b>
        <small>{{ fmLoading ? "正在挑歌…" : "按你的口味随机推歌" }}</small>
      </span>
      <Icon name="play" :size="16" filled class="fm-play" />
    </button>

    <section v-if="canOnline && remotePlaylists.length" class="pl-block">
      <div class="m-section">
        <h2>{{ remote?.loggedIn ? "推荐歌单" : "个性推荐歌单" }}</h2>
        <span class="pl-count">{{ remotePlaylists.length }} 个</span>
      </div>
      <div class="pl-scroll">
        <button
          v-for="p in remotePlaylists"
          :key="p.id"
          class="pl-card"
          :disabled="openingId === p.id"
          :title="p.name"
          @click="openCloudPlaylist(p)"
        >
          <span class="pl-cover">
            <CoverArt :cover-url="p.coverUrl" size="100%" radius="12px" />
            <span v-if="openingId === p.id" class="pl-opening">解析中…</span>
          </span>
          <span class="pl-name">{{ p.name }}</span>
          <span class="pl-sub">{{ playCount(p.playCount) }} 播放</span>
        </button>
      </div>
    </section>

    <section v-if="canOnline && toplists.length" class="pl-block">
      <div class="m-section">
        <h2>排行榜</h2>
        <span class="pl-count">官方榜单</span>
      </div>
      <div class="pl-scroll">
        <button
          v-for="p in toplists"
          :key="p.id"
          class="pl-card"
          :disabled="openingId === p.id"
          :title="p.name"
          @click="openCloudPlaylist(p)"
        >
          <span class="pl-cover">
            <CoverArt :cover-url="p.coverUrl" size="100%" radius="12px" />
            <span v-if="openingId === p.id" class="pl-opening">解析中…</span>
          </span>
          <span class="pl-name">{{ p.name }}</span>
          <span class="pl-sub">{{ playCount(p.trackCount) }} 首</span>
        </button>
      </div>
    </section>

    <div class="m-section">
      <h2>{{ sectionTitle }}</h2>
      <button class="m-round primary" aria-label="播放全部" @click="playAll(feed)">
        <Icon name="play" :size="18" filled />
      </button>
    </div>

    <div v-if="feed.length" class="rows">
      <MobileTrackRow
        v-for="t in feed"
        :key="t.id"
        :track="t"
        :fav="library.isFav(t)"
        :current="player.snap.track?.id === t.id"
        @play="playRow"
        @favorite="fav"
        @more="more"
      />
    </div>
    <div v-else-if="!library.ready" class="rows sk">
      <div v-for="i in 6" :key="i" class="sk-row">
        <div class="sk-cover" />
        <div class="sk-text">
          <div class="sk-line" style="width: 62%" />
          <div class="sk-line" style="width: 36%" />
        </div>
      </div>
    </div>
    <div v-else class="m-empty">
      <Icon name="music" :size="34" />
      <div>还没有歌曲</div>
      <button class="m-chip on" @click="emit('open-search')">去在线搜索</button>
    </div>
  </div>
</template>

<style scoped>
.home {
  padding-left: 20px;
  padding-right: 20px;
}
.chips {
  display: flex;
  gap: 10px;
}
.search {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 50px;
  padding: 0 18px;
  margin: 4px 0 16px;
  color: var(--text-3);
  font-size: 14px;
  text-align: left;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.tile {
  position: relative;
  aspect-ratio: 0.82;
  border-radius: var(--m-r-lg);
  overflow: hidden;
  box-shadow: var(--m-shadow);
  text-align: left;
}
.tile:active {
  transform: scale(0.985);
}
.bg {
  position: absolute;
  inset: 0;
}
.bg :deep(.cover) {
  box-shadow: none;
}
.veil {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.42), transparent 52%, rgba(0, 0, 0, 0.28));
}
.txt {
  position: absolute;
  top: 14px;
  left: 14px;
  right: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: #fff;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.5);
}
.txt b {
  font-size: 15px;
  font-weight: 700;
}
.txt small {
  font-size: 11px;
  opacity: 0.85;
}
.play {
  position: absolute;
  right: 12px;
  bottom: 12px;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.9);
  color: #222;
}
.fm-card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 12px 14px;
  margin: 12px 0 4px;
  border-radius: var(--m-r-lg);
  background: var(--surface, rgba(128, 128, 128, 0.08));
  text-align: left;
}
.fm-card:active {
  transform: scale(0.985);
}
.fm-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: var(--accent, #d64141);
  color: #fff;
  flex-shrink: 0;
}
.fm-txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.fm-txt b {
  font-size: 14px;
  font-weight: 700;
}
.fm-txt small {
  font-size: 11px;
  color: var(--text-3);
}
.fm-play {
  color: var(--text-3);
  flex-shrink: 0;
}
.pl-block {
  margin-top: 14px;
}
.pl-count {
  font-size: 11.5px;
  color: var(--text-3);
}
.pl-scroll {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  padding: 2px 2px 6px;
  margin: 0 -2px;
  scrollbar-width: none;
}
.pl-scroll::-webkit-scrollbar {
  display: none;
}
.pl-card {
  flex: 0 0 116px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
}
.pl-card:active {
  transform: scale(0.97);
}
.pl-cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 12px;
  overflow: hidden;
  background: rgba(128, 128, 128, 0.12);
}
.pl-cover :deep(.cover) {
  box-shadow: none;
}
.pl-opening {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 11px;
}
.pl-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.pl-sub {
  font-size: 11px;
  color: var(--text-3);
}
.rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
/* 曲库还在 IPC 路上时的占位：行高与真实曲目行一致，数据到了不跳动 */
.sk-row {
  display: flex;
  align-items: center;
  gap: 12px;
  /* 与 MobileTrackRow 的 52px 封面 + 7px 纵向 padding 对齐：数据到了不跳 */
  padding: 7px 2px;
}
.sk-cover {
  width: 52px;
  height: 52px;
  border-radius: 10px;
  flex: none;
  background: rgba(128, 128, 128, 0.16);
  animation: sk-pulse 1.4s ease-in-out infinite;
}
.sk-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-line {
  height: 11px;
  border-radius: 6px;
  background: rgba(128, 128, 128, 0.16);
  animation: sk-pulse 1.4s ease-in-out infinite;
}
@keyframes sk-pulse {
  50% {
    opacity: 0.45;
  }
}
</style>
