<script setup lang="ts">
/** 移动端外壳：一级页 + 二级页 + 全屏播放覆盖层 + 悬浮胶囊导航。
 *  桌面完全不走这里（App.vue 按 860px 断点分流），改动不会波及侧栏布局。 */
import { computed, onMounted, onUnmounted, ref, shallowRef, watch, type Component } from "vue";

import Icon from "@/components/Icon.vue";
import AccountView from "@/views/Account.vue";
import Library from "@/views/Library.vue";
import PlaylistView from "@/views/PlaylistView.vue";
import MobileHome from "@/mobile/MobileHome.vue";
import MobileSettings from "@/mobile/MobileSettings.vue";
import MobileListPage from "@/mobile/MobileListPage.vue";
import MobileMe from "@/mobile/MobileMe.vue";
import MobileNav from "@/mobile/MobileNav.vue";
import MobilePlayer from "@/mobile/MobilePlayer.vue";
import MobileSearch from "@/mobile/MobileSearch.vue";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore, type Page } from "@/stores/ui";
import { playlistMenu } from "@/utils/playlistMenu";
import "@/mobile/mobile.css";

defineProps<{ booting: boolean; showBoot: boolean; bootError: string }>();

type MobileTab = "home" | "search" | "favorites" | "me";
type ListKind = "recent" | "cached";

const ui = useUiStore();
const library = useLibraryStore();
const player = usePlayerStore();
const settings = useSettingsStore();

/** 二级页自己的背景层（见 scoped 里的 .m-sub::before）。
 *  必须在这里再铺一份：.m-sub 是盖在一级页之上的整页，靠「透明」去透背景
 *  的话，透出来的是下面那层的歌曲行，不是照片。 */
const subBgStyle = computed(() =>
  settings.bgUrl ? { "--m-sub-img": `url("${settings.bgUrl}")` } : {},
);

const TABS: MobileTab[] = ["home", "search", "favorites", "me"];
const SUB_PAGES: Page[] = ["library", "playlist", "account", "settings"];
const SUB_TITLES: Record<string, string> = {
  library: "本地音乐",
  playlist: "歌单",
  account: "账号与登录",
  settings: "设置",
  recent: "最近播放",
  cached: "已缓存",
};
const SUB_VIEWS: Partial<Record<Page, Component>> = {
  library: Library,
  playlist: PlaylistView,
  account: AccountView,
  // 移动端走独立的分组设置壳；桌面 Settings.vue 一行不动
  settings: MobileSettings,
};

/** 当前二级页组件实例。设置页暴露 back() 让系统返回先消费「详情 → 分类」。 */
const subView = shallowRef<{ back?: () => boolean } | null>(null);

const lastTab = ref<MobileTab>("home");
const listKind = ref<ListKind | null>(null);
/** 「我喜欢」不再是底栏 tab，记下从哪个分区进的，返回时回到原处。 */
const favoritesReturn = ref<MobileTab>("home");
const playerOpen = ref(false);
const searchKeyword = ref("");
const searchKey = ref(0);

/** 应用内导航栈：记录每个「前进」动作发生时的页面快照，
 *  返回（返回按钮 / 安卓侧滑手势）逐级弹出，实现「回到上一个页面」。 */
type NavEntry = { page: Page; list: ListKind | null; searchKey?: number; searchKeyword?: string };
const navStack = ref<NavEntry[]>([]);

function pushNav(extra?: Partial<NavEntry>) {
  navStack.value.push({ page: ui.page, list: listKind.value, ...extra });
}

/** 安卓系统返回（全面屏侧滑 / 返回键）由 WryActivity 转发给 WebView 的
 *  history.goBack()；SPA 没有历史条目时它会直接结束 Activity（现象=回到桌面）。
 *  预压一条占位历史，popstate 里改走应用内返回，再补一条占位——
 *  返回手势永远只消费 WebView 历史，应用本身永不退出。 */
function onSysBack() {
  if (playerOpen.value) {
    playerOpen.value = false;
  } else if (isSub.value) {
    // 设置页有两级：系统返回先让详情页退回分类首页，分类首页才退出设置。
    // 其它二级页没有 back()（或返回 false），照旧走 outer back()。
    const consumed = ui.page === "settings" && subView.value?.back?.() === true;
    if (!consumed) back();
  }
  // 一级页：吞掉返回（不退出应用）
  history.pushState({ mguard: true }, "");
}

/** ui store 的默认页是桌面的 'now'。初始化阶段碰到它只回首页，
 *  不能当成「运行期跳转播放页」，否则移动端一启动就弹出全屏播放层。 */
let bootstrapped = false;
onMounted(() => {
  if (!TABS.includes(ui.page as MobileTab) && !SUB_PAGES.includes(ui.page)) {
    ui.go("home");
  }
  bootstrapped = true;
  history.pushState({ mguard: true }, "");
  window.addEventListener("popstate", onSysBack);
});

// 桌面窗口拖到 860px 以下会挂载这个壳，拖回去又卸载。
// 不解绑的话每来回一次就多一个 popstate 监听，两个闭包各自 pushState
// 并各弹一层页面，返回手势会一次退两页。
onUnmounted(() => {
  window.removeEventListener("popstate", onSysBack);
});

/** 桌面视图里少数地方会调 ui.go('now')（播放后跳播放页）。
 *  移动端没有「正在播放」这个一级页，改成打开全屏覆盖层并留在当前 tab。 */
watch(
  () => ui.page,
  (p) => {
    if (p === "now") {
      if (!bootstrapped) {
        ui.go("home");
        return;
      }
      playerOpen.value = true;
      listKind.value = null;
      ui.go(lastTab.value);
      return;
    }
    if (TABS.includes(p as MobileTab)) {
      lastTab.value = p as MobileTab;
      listKind.value = null;
    } else if (SUB_PAGES.includes(p)) {
      listKind.value = null;
    }
  },
  { immediate: true },
);

const primaryTab = computed<MobileTab>(() =>
  TABS.includes(ui.page as MobileTab) ? (ui.page as MobileTab) : lastTab.value,
);
/** 搜索 / 我喜欢已不在底栏：进入时仍高亮所属分区，避免底栏失去选中态。 */
const navActive = computed<MobileTab>(() => {
  const p = primaryTab.value;
  if (p === "search") return "home";
  if (p === "favorites") return favoritesReturn.value;
  return p;
});
const isSub = computed(() => listKind.value !== null || SUB_PAGES.includes(ui.page));
const subTitle = computed(() => {
  if (listKind.value) return SUB_TITLES[listKind.value];
  if (ui.page === "playlist") return library.activePlaylist?.name ?? "歌单";
  return SUB_TITLES[ui.page] ?? "";
});
const listTracks = computed(() => {
  if (listKind.value === "recent") return library.recent;
  // 「已缓存」用后端按真实缓存文件查出的列表；在线曲目不等于已下载
  if (listKind.value === "cached") return library.cachedTracks;
  return [];
});

/** 打开过歌单详情后，歌单被删除（activePlaylist 变回 null）时退回上一级，
 *  避免停留在「我的歌单」网格（移动端网格没有新建/管理入口）。 */
let hadActivePlaylist = false;
watch(
  () => library.activePlaylist,
  (p) => {
    if (p) {
      hadActivePlaylist = true;
      return;
    }
    if (hadActivePlaylist) {
      hadActivePlaylist = false;
      if (ui.page === "playlist") back();
    }
  },
);

function openSearch(keyword?: string) {
  pushNav({ searchKey: searchKey.value, searchKeyword: searchKeyword.value });
  searchKeyword.value = keyword ?? "";
  searchKey.value += 1;
  ui.go("search");
}

function openSub(page: Page) {
  pushNav();
  listKind.value = null;
  ui.go(page);
}

/** 移动端歌单详情：桌面视图的头部（含播放全部 / 删除按钮）在窄屏被隐藏，
 *  这里在二级页标题栏补上同样的操作。 */
function askDeletePlaylist() {
  const p = library.activePlaylist;
  if (!p || p.system) return;
  playlistMenu.playlist = p;
  playlistMenu.mode = "delete";
  playlistMenu.x = 0;
  playlistMenu.y = 0;
}

async function playPlaylist() {
  if (await player.playAllTracks(library.playlistTracks)) ui.toast("已开始播放");
}

function openList(kind: ListKind) {
  pushNav();
  listKind.value = kind;
  // 进入缓存列表前刷新一次：下载完成 / 清缓存 / 文件被外部删除后都能即时反映
  if (kind === "cached") void library.refreshCached();
}

function back() {
  const prev = navStack.value.pop();
  if (prev) {
    listKind.value = prev.list;
    if (prev.page === "search") {
      // 恢复进入搜索页前的关键字与挂载 key（key 变化强制 MobileSearch 重建还原）
      searchKeyword.value = prev.searchKeyword ?? "";
      searchKey.value = prev.searchKey ?? searchKey.value;
    }
    if (ui.page !== prev.page) ui.go(prev.page);
  } else {
    // 没有栈记录的兜底：回当前分区一级页
    listKind.value = null;
    ui.go(lastTab.value);
  }
}

function navigate(tab: MobileTab, record = true) {
  if (tab === "favorites") {
    favoritesReturn.value = primaryTab.value === "me" ? "me" : "home";
  }
  if (record) pushNav();
  listKind.value = null;
  ui.go(tab);
}
</script>

<template>
  <div class="mobile-shell">
    <div v-if="booting" class="boot">
      <template v-if="showBoot">
        <div class="spinner" />
        <div class="m-subtle">正在启动…</div>
      </template>
    </div>
    <div v-else-if="bootError" class="boot">
      <div class="m-empty">
        <div>启动失败</div>
        <div style="font-size: 12px">{{ bootError }}</div>
      </div>
    </div>

    <template v-else>
      <!-- 一级页：二级页/播放页覆盖在它上面，返回时状态还在。
           KeepAlive 缓存已访问的 tab：切回不重挂载、不闪加载；
           search 的 key 每次进入都变，靠 max 做 LRU 淘汰防堆积。 -->
      <transition name="m-fade" mode="out-in">
        <KeepAlive :max="4">
          <MobileHome
            v-if="primaryTab === 'home'"
            key="home"
            @open-search="openSearch"
            @open-settings="openSub('settings')"
          />
          <MobileSearch
            v-else-if="primaryTab === 'search'"
            :key="'search' + searchKey"
            :initial-keyword="searchKeyword"
            @back="back"
          />
          <MobileListPage
            v-else-if="primaryTab === 'favorites'"
            key="favorites"
            title="我喜欢的"
            :tracks="library.favorites"
            empty-text="还没有喜欢的歌曲"
            @back="back"
          />
          <MobileMe
            v-else
            key="me"
            @navigate="navigate"
            @open-sub="openSub"
            @open-list="openList"
          />
        </KeepAlive>
      </transition>

      <!-- 二级页：本地音乐 / 歌单 / 账号 / 设置 / 最近 / 已缓存 -->
      <transition name="m-slide">
        <div v-if="isSub" class="m-sub" :style="subBgStyle">
          <!-- 分组设置页自带头部（返回 + 标题 + 搜索），这里不再重复一层 -->
          <div v-if="ui.page !== 'settings'" class="m-sub-head">
            <button class="m-icon" aria-label="返回" @click="back">
              <Icon name="chevron" :size="22" class="back-chev" />
            </button>
            <b>{{ subTitle }}</b>
            <button
              v-if="ui.page === 'playlist' && library.activePlaylist"
              class="m-icon sub-play"
              aria-label="播放全部"
              :disabled="!library.playlistTracks.length"
              @click="playPlaylist"
            >
              <Icon name="play" :size="19" filled />
            </button>
            <button
              v-if="
                ui.page === 'playlist' &&
                library.activePlaylist &&
                !library.activePlaylist.system
              "
              class="m-icon sub-del"
              aria-label="删除歌单"
              @click="askDeletePlaylist"
            >
              <Icon name="trash" :size="20" />
            </button>
          </div>
          <div class="m-sub-body">
            <KeepAlive :max="4">
              <MobileListPage
                v-if="listKind"
                embedded
                :title="subTitle"
                :tracks="listTracks"
                @back="back"
              />
              <component
                :is="SUB_VIEWS[ui.page]"
                v-else
                :key="ui.page"
                ref="subView"
                @back="back"
                @open-sub="openSub"
              />
            </KeepAlive>
          </div>
        </div>
      </transition>

      <transition name="m-slide-up">
        <MobilePlayer v-if="playerOpen" @close="playerOpen = false" />
      </transition>

      <MobileNav
        :active="navActive"
        :progress="player.progress"
        :cover-path="player.snap.track?.coverPath"
        :cover-url="player.snap.track?.coverUrl"
        :is-playing="player.isPlaying"
        @navigate="navigate"
        @open-player="playerOpen = true"
      />
    </template>
  </div>
</template>

<style scoped>
.boot {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
}
.spinner {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.m-sub {
  z-index: 30;
  background: var(--bg);
  background-image: var(--bg-grad);
}
/* 开背景图时二级页自己铺一份模糊底。
   不能像一级页那样把底衬让成半透明：.m-sub 是 absolute 盖在首页之上的，
   一旦透，透出来的是下面那层的歌曲行（实测「推荐 / 电台」胶囊和每日推荐
   整片浮在设置页后面），不是照片。所以底色保持不透明，另起一层负 z-index
   的模糊图 —— 它落在 .m-sub 的底色之上、内容之下，遮挡关系不变。
   inset 外扩是给 blur 留余量，否则四周会露一圈底色。 */
html[data-custom-bg] .m-sub::before {
  content: "";
  position: absolute;
  inset: -20px;
  z-index: -1;
  background-image: var(--m-sub-img, none);
  background-repeat: no-repeat;
  background-position: center;
  background-size: cover;
  filter: blur(18px) saturate(115%);
  /* 二级页没有蒙层，只能靠 opacity 对齐首页的「照片最终可见度」。
     以前写死 × 0.42（对应首页固定 58% 底衬），首页改成联动后这里若不动，
     滑块拉满时二级页仍比首页暗一倍。--m-photo-visible 与首页共用同一套
     映射（settings store 的 bgOpacityCssVars），两级永远同档。 */
  opacity: var(--m-photo-visible, 0.147);
  pointer-events: none;
}
.m-sub-head b {
  font-size: 16px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub-del {
  color: var(--text-2);
}
.sub-play {
  color: var(--accent);
}
.sub-play:disabled {
  opacity: 0.4;
}
.back-chev {
  transform: rotate(180deg);
}
.m-slide-enter-active,
.m-slide-leave-active,
.m-slide-up-enter-active,
.m-slide-up-leave-active {
  transition: transform 0.26s var(--m-ease), opacity 0.26s var(--m-ease);
}
.m-slide-enter-from,
.m-slide-leave-to {
  transform: translateX(100%);
  opacity: 0.6;
}
.m-slide-up-enter-from,
.m-slide-up-leave-to {
  transform: translateY(100%);
}
</style>
