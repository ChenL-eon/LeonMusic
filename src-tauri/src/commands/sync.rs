//! 账号同步（与 LeonMusic Web 共用账号与云同步接口）。
//!
//! 所有请求走 Rust 侧 HTTP，避免 WebView 的 CORS / 混合内容限制；
//! 仅支持 JSON 请求与 JSON / 文本响应，错误状态码原样返回给前端读取 `{ error }`。

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::models::{SyncPlaylist, Track};
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct SyncHttpResponse {
    pub status: u16,
    pub body: serde_json::Value,
}

/// 通用同步请求命令：method = GET / POST / DELETE，token 走 Authorization: Bearer。
#[tauri::command]
pub async fn sync_request(
    method: String,
    url: String,
    token: Option<String>,
    body: Option<serde_json::Value>,
) -> AppResult<SyncHttpResponse> {
    let url = url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::invalid("同步服务器地址需以 http:// 或 https:// 开头"));
    }
    let method = reqwest::Method::from_bytes(method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| AppError::invalid(format!("HTTP method: {e}")))?;
    let http = crate::net::HttpClient::new();
    let mut req = http
        .client_for(url)
        .request(method, url)
        .header("Accept", "application/json")
        .header("X-Leon-Client", "1");
    if let Some(t) = token.filter(|s| !s.trim().is_empty()) {
        req = req.header("Authorization", format!("Bearer {}", t.trim()));
    }
    if let Some(b) = body {
        req = req.header("Content-Type", "application/json").json(&b);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| AppError::net(format!("同步请求失败：{e}")))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::net(format!("读取同步响应失败：{e}")))?;
    let body = serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text));
    Ok(SyncHttpResponse { status, body })
}

#[tauri::command]
pub fn sync_export_playlists(app: AppHandle) -> AppResult<Vec<SyncPlaylist>> {
    app.state::<AppState>().db.sync_export_playlists()
}

#[tauri::command]
pub fn sync_import_playlists(app: AppHandle, playlists: Vec<SyncPlaylist>) -> AppResult<()> {
    app.state::<AppState>().db.sync_import_playlists(&playlists)?;
    let _ = app.emit(crate::events::EVT_LIBRARY_CHANGED, ());
    Ok(())
}

#[tauri::command]
pub fn sync_export_online_tracks(app: AppHandle) -> AppResult<Vec<Track>> {
    app.state::<AppState>().db.sync_export_plugin_tracks()
}
