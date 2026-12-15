/**
 * 在线音源访问门禁（与「LeonMusic 同步账号」登录态同步，见 stores/accountSync.ts）。
 *
 * 未登录同步账号时客户端只保留本地功能（本地文件 / 本地歌单 / 本地收藏 / 最近播放），
 * 在线搜索、在线歌曲播放与歌词、首页在线推荐、在线歌单导入与插件账号登录都会锁住。
 * 放在无依赖模块里，避免 player / library 与 accountSync 互相引用形成循环依赖。
 */
import { ref } from "vue";

/** 当前是否允许使用在线音源（由 accountSync store 按登录态维护） */
export const onlineAccess = ref(false);

export function setOnlineAccess(allowed: boolean): void {
  onlineAccess.value = allowed;
}

export function onlineAllowed(): boolean {
  return onlineAccess.value;
}

/** 统一的未登录提示文案 */
export const ONLINE_LOGIN_TIP = "在线音源需要登录 LeonMusic 同步账号后使用";
