<script setup lang="ts">
/** 未登录 LeonMusic 同步账号时的在线音源锁定卡（桌面 / 移动端共用）。
 *  和网页端一致：在线搜索、推荐、歌词、在线播放与在线歌单导入都要求登录同步账号；
 *  本地曲库、歌单与本地歌曲不受影响。 */
import Icon from "@/components/Icon.vue";
import { useUiStore } from "@/stores/ui";

withDefaults(
  defineProps<{
    /** 说明文字，缺省为在线音源的通用说明 */
    description?: string;
    /** 是否显示「去登录」按钮（账号页本身不需要） */
    action?: boolean;
    compact?: boolean;
  }>(),
  {
    description:
      "在线搜索、推荐、歌词与播放在线歌曲需要登录 LeonMusic 同步账号；本地曲库、歌单和本地歌曲不受影响，可直接使用。",
    action: true,
    compact: false,
  },
);

const ui = useUiStore();
function goLogin(): void {
  ui.go("account");
}
</script>

<template>
  <div class="online-lock" :class="{ compact }" role="note">
    <div class="lock-ico"><Icon name="lock" :size="compact ? 16 : 20" /></div>
    <div class="lock-text">
      <b>登录后使用在线音源</b>
      <span>{{ description }}</span>
    </div>
    <button v-if="action" class="btn primary small" type="button" @click="goLogin">去登录</button>
  </div>
</template>

<style scoped>
.online-lock {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 18px;
  margin: 8px 0 4px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--accent) 9%, var(--panel));
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  /* 轻量的主题色投影：不用全局 --shadow（那是给弹层/主面板的大投影，
     放在这种扁平提示卡上会在底部拖出一大圈发灰的糊影） */
  box-shadow:
    0 1px 2px rgba(20, 20, 40, 0.04),
    0 6px 16px -10px color-mix(in srgb, var(--accent) 45%, transparent);
}
.online-lock.compact {
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
}
.lock-ico {
  flex: none;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  color: #fff;
  background: linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 68%, #000));
}
.online-lock.compact .lock-ico {
  width: 34px;
  height: 34px;
  border-radius: 10px;
}
.lock-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lock-text b {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text);
}
.lock-text span {
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-2);
}
.online-lock.compact .lock-text b {
  font-size: 13px;
}
.online-lock :deep(.btn) {
  flex: none;
}
/* 卡片内主按钮的投影收窄，避免大团紫色光晕压到卡片底边之外 */
.online-lock :deep(.btn.primary) {
  box-shadow: 0 4px 10px -6px color-mix(in srgb, var(--accent) 70%, transparent);
}
@media (max-width: 520px) {
  .online-lock {
    flex-wrap: wrap;
  }
  .online-lock :deep(.btn) {
    margin-left: 54px;
  }
}
</style>
