<script setup lang="ts">
/** LeonMusic 同步账号卡片：与 Web 端共用的邀请码账号（设置 / 歌单 / 在线收藏曲目 / 可选网易云 Cookie）。 */
import { computed, nextTick, ref, watch } from "vue";

import Icon from "@/components/Icon.vue";
import SourceSelect from "@/components/SourceSelect.vue";
import { useAccountSyncStore } from "@/stores/accountSync";

/** 官方同步服务器（「LeonMusic」下拉项对应的地址） */
const OFFICIAL_SERVER = "https://music.234999.xyz";

const SYNC_SERVER_OPTIONS = [
  { id: "official", name: "LeonMusic" },
  { id: "custom", name: "自定义链接" },
];

const sync = useAccountSyncStore();

const mode = ref<"login" | "register">("login");
type ServerChoice = "official" | "custom";
const savedServer = sync.server.trim().replace(/\/+$/, "");
/** 没填过或填的是官方地址 → 默认选中 LeonMusic；其它地址（旧域名 / 自建）归为自定义链接 */
const serverChoice = ref<ServerChoice>(
  savedServer && savedServer !== OFFICIAL_SERVER ? "custom" : "official",
);
const customServer = ref(serverChoice.value === "custom" ? savedServer : "");
const customInput = ref<HTMLInputElement | null>(null);

// 切到「自定义链接」时直接把光标放进地址输入框，省一次点击
watch(serverChoice, async (v) => {
  if (v !== "custom") return;
  await nextTick();
  customInput.value?.focus();
});
const username = ref("");
const password = ref("");
const invite = ref("");

const statusText = computed(() => {
  if (sync.syncing) return "正在同步…";
  if (sync.lastError) return `同步失败：${sync.lastError}`;
  if (sync.pending) return "有本地改动待同步，点击「立即同步」上传";
  if (sync.lastSyncAt) {
    return `上次同步：${new Date(sync.lastSyncAt).toLocaleTimeString("zh-CN", { hour12: false })}`;
  }
  return "已登录，需要时点击「立即同步」";
});

function switchMode(m: "login" | "register"): void {
  if (mode.value === m) return;
  mode.value = m;
  invite.value = "";
}

async function submit(): Promise<void> {
  const server = serverChoice.value === "official" ? OFFICIAL_SERVER : customServer.value;
  try {
    if (mode.value === "login") {
      await sync.login(server, username.value, password.value);
    } else {
      await sync.register(server, username.value, password.value, invite.value);
    }
    password.value = "";
    invite.value = "";
  } catch {
    // 错误信息已写入 sync.lastError，卡片内联展示
  }
}

async function onCookieToggle(e: Event): Promise<void> {
  const checked = (e.target as HTMLInputElement).checked;
  await sync.setCookieEnabled(checked);
}
</script>

<template>
  <section class="sync-card card">
    <div class="sync-head">
      <div class="sync-title">
        <Icon name="user" :size="16" />
        <strong>LeonMusic 同步账号</strong>
      </div>
      <span class="sync-state" :class="{ on: sync.loggedIn }">
        {{ sync.loggedIn ? "已连接" : "未登录" }}
      </span>
    </div>

    <p class="sync-desc">
      与 LeonMusic Web 共用同一套邀请码账号：跨设备同步设置、歌单、收藏的在线曲目元数据与可选的网易云
      Cookie。本地导入的音频文件不上传，也不会被其它设备覆盖。仅在登录时自动同步一次，之后的本地改动和云端更新都需要点击「立即同步」才会同步。
    </p>

    <template v-if="!sync.loggedIn">
      <div class="sync-field">
        <label>同步服务器</label>
        <SourceSelect
          v-model="serverChoice"
          variant="field"
          :options="SYNC_SERVER_OPTIONS"
          aria-label="同步服务器"
        />
        <p v-if="serverChoice === 'official'" class="sync-server-url">{{ OFFICIAL_SERVER }}</p>
        <input
          v-else
          ref="customInput"
          v-model="customServer"
          class="sync-input"
          type="url"
          inputmode="url"
          spellcheck="false"
          autocomplete="off"
          aria-label="自定义同步服务器地址"
          placeholder="https://你的域名 或 http://127.0.0.1:5178"
        />
      </div>

      <div class="sync-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'login'"
          :class="{ active: mode === 'login' }"
          @click="switchMode('login')"
        >
          登录
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'register'"
          :class="{ active: mode === 'register' }"
          @click="switchMode('register')"
        >
          邀请码注册
        </button>
      </div>

      <form class="sync-form" @submit.prevent="submit">
        <input
          v-model="username"
          class="sync-input"
          type="text"
          autocomplete="username"
          placeholder="用户名（2-24 位，中英文 / 数字 / _ . -）"
          aria-label="用户名"
        />
        <input
          v-model="password"
          class="sync-input"
          type="password"
          :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
          placeholder="密码（8-128 位）"
          aria-label="密码"
        />
        <input
          v-if="mode === 'register'"
          v-model="invite"
          class="sync-input"
          type="text"
          autocomplete="off"
          placeholder="邀请码（如 LM-XXXX-XXXX）"
          aria-label="邀请码"
        />
        <button class="btn primary small" type="submit" :disabled="sync.busy">
          {{ sync.busy ? "处理中…" : mode === "login" ? "登录并同步" : "注册并同步" }}
        </button>
      </form>

      <div v-if="sync.lastError" class="sync-err">{{ sync.lastError }}</div>
      <div class="sync-hint">
        还没有账号？在 Web 站点用邀请码注册，或直接在这里用邀请码注册。站点首次部署需先在 Web 站点初始化管理员。
      </div>
    </template>

    <template v-else>
      <div class="sync-account">
        <div class="sync-user">
          <b>{{ sync.user?.username }}</b>
          <span class="sync-role">{{ sync.user?.role === "admin" ? "管理员" : "成员" }}</span>
        </div>
        <div class="sync-meta">服务器：{{ sync.server }}</div>
        <div class="sync-meta" :class="{ err: !!sync.lastError }">{{ statusText }}</div>
      </div>

      <div class="sync-actions">
        <button class="btn primary small" type="button" :disabled="sync.syncing" @click="sync.syncNow()">
          <Icon name="refresh" :size="14" />
          {{ sync.syncing ? "同步中…" : "立即同步" }}
        </button>
        <button class="btn ghost small" type="button" @click="sync.logout()">退出登录</button>
      </div>

      <label class="sync-cookie">
        <input type="checkbox" :checked="sync.cookieEnabled" @change="onCookieToggle" />
        <span>
          同步网易云 Cookie：把本机网易云登录态加密保存到账号，开启后其他设备可免扫码复用（默认关闭）
        </span>
      </label>
    </template>
  </section>
</template>

<style scoped>
.sync-card {
  padding: 18px 20px;
  margin-bottom: 14px;
}
.sync-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sync-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  color: var(--text);
}
.sync-state {
  font-size: 11.5px;
  padding: 3px 10px;
  border-radius: 999px;
  color: var(--text-3);
  background: var(--panel-2);
  border: 1px solid var(--border);
  flex: none;
}
.sync-state.on {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.sync-desc {
  margin: 10px 0 14px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
}
.sync-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}
.sync-field label {
  font-size: 11.5px;
  color: var(--text-2);
}
.sync-server-url {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-3);
  word-break: break-all;
}
.sync-input {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text);
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.15s;
}
.sync-input:focus {
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
}
.sync-input::placeholder {
  color: var(--text-3);
}
.sync-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  margin-bottom: 10px;
  border-radius: 999px;
  background: var(--panel-2);
  border: 1px solid var(--border);
}
.sync-tabs button {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  padding: 5px 14px;
  border-radius: 999px;
  cursor: pointer;
}
.sync-tabs button.active {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
}
.sync-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}
.sync-form .sync-input {
  flex: 1 1 180px;
  width: auto;
}
.sync-form .btn {
  height: 36px;
  white-space: nowrap;
  flex: none;
}
.sync-err {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.5;
  color: #e5484d;
  word-break: break-word;
}
.sync-hint {
  margin-top: 10px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
}
.sync-account {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}
.sync-user {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  color: var(--text);
}
.sync-role {
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.sync-meta {
  font-size: 12px;
  color: var(--text-2);
}
.sync-meta.err {
  color: #e5484d;
}
.sync-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.sync-actions .btn {
  height: 34px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sync-cookie {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
  cursor: pointer;
}
.sync-cookie input {
  margin-top: 3px;
  accent-color: var(--accent);
  flex: none;
}
@media (max-width: 700px) {
  .sync-card {
    padding: 14px;
  }
  .sync-form .sync-input {
    flex-basis: 100%;
  }
  .sync-form .btn {
    width: 100%;
  }
}
</style>
