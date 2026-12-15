//! 数据访问层（CRUD）。
//!
//! 所有 SQL 都集中在这里，上层只操作结构体。

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::{now_ms, Db};
use crate::error::{AppError, AppResult};
use crate::models::{Playlist, RepeatMode, SyncPlaylist, Track, TrackSource};

fn row_to_track(r: &Row<'_>) -> rusqlite::Result<Track> {
    let kind: String = r.get("source_kind")?;
    let plugin_id: Option<String> = r.get("plugin_id")?;
    let source = match kind.as_str() {
        "plugin" => TrackSource::Plugin {
            plugin_id: plugin_id.unwrap_or_default(),
        },
        "stream" => TrackSource::Stream,
        _ => TrackSource::Local,
    };
    Ok(Track {
        id: r.get("id")?,
        source,
        title: r.get("title")?,
        artist: r.get("artist")?,
        album: r.get("album")?,
        duration_ms: r.get("duration_ms")?,
        cover_path: r.get("cover_path")?,
        cover_url: r.get("cover_url")?,
        file_path: r.get("file_path")?,
        stream_url: None,
        quality_hint: None,
        plugin_track_id: r.get("plugin_track_id")?,
        format: r.get("format")?,
        bitrate: r.get::<_, Option<i64>>("bitrate")?.map(|v| v as u32),
        sample_rate: r.get::<_, Option<i64>>("sample_rate")?.map(|v| v as u32),
        channels: r.get::<_, Option<i64>>("channels")?.map(|v| v as u16),
        vip: r.get::<_, i64>("vip")? != 0,
        added_at: r.get("added_at")?,
    })
}

const TRACK_COLS: &str = "id, source_kind, plugin_id, title, artist, album, duration_ms,
     cover_path, cover_url, file_path, plugin_track_id, format, bitrate, sample_rate,
     channels, vip, added_at";

impl Db {
    pub fn upsert_track(&self, t: &Track) -> AppResult<()> {
        let (kind, plugin_id) = match &t.source {
            TrackSource::Local => ("local", None),
            TrackSource::Plugin { plugin_id } => ("plugin", Some(plugin_id.clone())),
            TrackSource::Stream => ("stream", None),
        };
        let now = now_ms();
        self.with(|c| {
            c.execute(
                "INSERT INTO tracks (id, source_kind, plugin_id, title, artist, album,
                    duration_ms, cover_path, cover_url, file_path, plugin_track_id, format,
                    bitrate, sample_rate, channels, vip, added_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)
                 ON CONFLICT(id) DO UPDATE SET
                    title=excluded.title, artist=excluded.artist, album=excluded.album,
                    duration_ms=excluded.duration_ms, cover_path=excluded.cover_path,
                    cover_url=excluded.cover_url, file_path=excluded.file_path,
                    format=excluded.format, bitrate=excluded.bitrate,
                    sample_rate=excluded.sample_rate, channels=excluded.channels,
                    vip=excluded.vip,
                    updated_at=excluded.updated_at",
                params![
                    t.id,
                    kind,
                    plugin_id,
                    t.title,
                    t.artist,
                    t.album,
                    t.duration_ms,
                    t.cover_path,
                    t.cover_url,
                    t.file_path,
                    t.plugin_track_id,
                    t.format,
                    t.bitrate.map(|v| v as i64),
                    t.sample_rate.map(|v| v as i64),
                    t.channels.map(|v| v as i64),
                    t.vip,
                    t.added_at,
                    now
                ],
            )?;
            Ok(())
        })
    }

    /// 流式播放落盘完成后回填缓存路径（不动其它列）。
    pub fn update_track_file_path(&self, track_id: &str, path: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE tracks SET file_path = ?2, updated_at = ?3 WHERE id = ?1",
                params![track_id, path, now_ms()],
            )?;
            Ok(())
        })
    }

    /// 清掉缓存文件绑定（音质档位升级后旧的 320k 缓存不再适用）。
    /// 与「文件被外部删掉」的清理分开：这里文件还在，只是不该再用。
    pub fn clear_track_file_path(&self, track_id: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE tracks SET file_path = NULL, updated_at = ?2 WHERE id = ?1",
                params![track_id, now_ms()],
            )?;
            Ok(())
        })
    }

    /// 批量 upsert（云端歌单导入用）。单个事务，返回写入条数。
    pub fn upsert_tracks(&self, tracks: &[Track]) -> AppResult<usize> {
        if tracks.is_empty() {
            return Ok(0);
        }
        let mut n = 0usize;
        self.tx(|tx| {
            let now = now_ms();
            for t in tracks {
                let (kind, plugin_id) = match &t.source {
                    TrackSource::Local => ("local".to_string(), None),
                    TrackSource::Plugin { plugin_id } => {
                        ("plugin".to_string(), Some(plugin_id.clone()))
                    }
                    TrackSource::Stream => ("stream".to_string(), None),
                };
                tx.execute(
                    "INSERT INTO tracks (id, source_kind, plugin_id, title, artist, album,
                        duration_ms, cover_path, cover_url, file_path, plugin_track_id, format,
                        bitrate, sample_rate, channels, vip, added_at, updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)
                     ON CONFLICT(id) DO UPDATE SET
                        title=excluded.title, artist=excluded.artist, album=excluded.album,
                        duration_ms=excluded.duration_ms, cover_path=excluded.cover_path,
                        cover_url=excluded.cover_url, file_path=excluded.file_path,
                        format=excluded.format, bitrate=excluded.bitrate,
                        sample_rate=excluded.sample_rate, channels=excluded.channels,
                        vip=excluded.vip,
                        updated_at=excluded.updated_at",
                    params![
                        t.id,
                        kind,
                        plugin_id,
                        t.title,
                        t.artist,
                        t.album,
                        t.duration_ms,
                        t.cover_path,
                        t.cover_url,
                        t.file_path,
                        t.plugin_track_id,
                        t.format,
                        t.bitrate.map(|v| v as i64),
                        t.sample_rate.map(|v| v as i64),
                        t.channels.map(|v| v as i64),
                        t.vip,
                        t.added_at,
                        now
                    ],
                )?;
                n += 1;
            }
            Ok(())
        })?;
        Ok(n)
    }

    pub fn get_track(&self, id: &str) -> AppResult<Option<Track>> {
        self.with(|c| {
            let sql = format!("SELECT {TRACK_COLS} FROM tracks WHERE id = ?1");
            Ok(c.query_row(&sql, params![id], row_to_track).optional()?)
        })
    }

    /// 清掉指向已不存在文件的 `file_path`（仅插件源曲目）。
    ///
    /// 缓存文件可能被外部删除：LRU 淘汰、用户手动清理 media 目录、
    /// 或旧版本缓存命名升级后的残留（如 sha1 无扩展名 → sha256+ext）。
    /// 记录不清掉的话，点播会直接「io: 系统找不到指定的文件」，
    /// 且因为 file_path 非空永远不触发重新解析，成了一条死记录。
    /// 本地源曲目不在此列：文件丢了也没有在线兜底，保留原路径让
    /// 引擎给出「文件已丢失」的针对性提示。
    pub fn clear_missing_cache_paths(&self) -> AppResult<usize> {
        let stale: Vec<String> = self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT id, file_path FROM tracks \
                 WHERE plugin_id IS NOT NULL AND plugin_id != '' \
                 AND file_path IS NOT NULL AND file_path != ''",
            )?;
            let it = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(it
                .into_iter()
                .filter(|(_, p)| !std::path::Path::new(p).exists())
                .map(|(id, _)| id)
                .collect())
        })?;
        if stale.is_empty() {
            return Ok(0);
        }
        let n = self.with(|c| {
            let mut total = 0;
            for id in &stale {
                total += c.execute(
                    "UPDATE tracks SET file_path = NULL WHERE id = ?1",
                    params![id],
                )?;
            }
            Ok(total)
        })?;
        tracing::info!("cleared {n} stale track file paths");
        Ok(n)
    }

    pub fn tracks_by_ids(&self, ids: &[String]) -> AppResult<Vec<Track>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        self.with(|c| {
            let mut out = Vec::with_capacity(ids.len());
            let mut stmt = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE id = ?1"))?;
            for id in ids {
                if let Some(t) = stmt.query_row(params![id], row_to_track).optional()? {
                    out.push(t);
                }
            }
            Ok(out)
        })
    }

    pub fn list_tracks(
        &self,
        query: Option<&str>,
        source: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> AppResult<Vec<Track>> {
        self.with(|c| {
            let mut sql = format!("SELECT {TRACK_COLS} FROM tracks WHERE 1=1");
            let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

            if let Some(q) = query.filter(|q| !q.trim().is_empty()) {
                // 匿名占位符：绑定顺序即占位符顺序。写死 ?1/?4 会在
                // 「无关键词 + 插件筛选」时只绑 1 个参数却引用 ?4，
                // 触发 InvalidParameterCount（LM-10）。
                sql.push_str(" AND (title LIKE ? OR artist LIKE ? OR album LIKE ?)");
                let like = format!("%{}%", q.trim());
                args.push(Box::new(like.clone()));
                args.push(Box::new(like.clone()));
                args.push(Box::new(like));
            }
            if let Some(s) = source {
                if s == "local" {
                    sql.push_str(" AND source_kind = 'local'");
                } else if s != "all" {
                    sql.push_str(" AND plugin_id = ?");
                    args.push(Box::new(s.to_string()));
                }
            }
            sql.push_str(" ORDER BY artist, album, title LIMIT ? LIMIT_OFFSET");
            // 简化：不用动态占位符，直接内联整数（非用户输入，安全）
            sql = sql.replace("LIMIT ? LIMIT_OFFSET", &format!("LIMIT {limit} OFFSET {offset}"));

            let mut stmt = c.prepare(&sql)?;
            let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
            let rows = stmt.query_map(refs.as_slice(), row_to_track)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    /// 已缓存到本地的在线曲目（流式落盘完成、`file_path` 已回填）。
    ///
    /// 只认文件**真实存在**的记录：LRU 淘汰、手动清缓存、外部删文件之后
    /// `file_path` 可能还留在库里，直接信它会列出已经不存在的曲目。
    /// 本地导入的曲目有 file_path 但不是「缓存」，按 `source_kind='plugin'` 排除。
    pub fn cached_tracks(&self, limit: i64) -> AppResult<Vec<Track>> {
        self.with(|c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {TRACK_COLS} FROM tracks
                 WHERE source_kind = 'plugin'
                   AND file_path IS NOT NULL AND file_path <> ''
                 ORDER BY added_at DESC, id"
            ))?;
            let rows = stmt.query_map([], row_to_track)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            out.retain(|t| {
                t.file_path
                    .as_deref()
                    .map(|p| std::path::Path::new(p).exists())
                    .unwrap_or(false)
            });
            out.truncate(limit.max(0) as usize);
            Ok(out)
        })
    }

    pub fn count_tracks(&self, query: Option<&str>) -> AppResult<i64> {
        self.with(|c| {
            let n = match query.filter(|q| !q.trim().is_empty()) {
                Some(q) => {
                    let like = format!("%{}%", q.trim());
                    c.query_row(
                        "SELECT COUNT(*) FROM tracks WHERE title LIKE ?1 OR artist LIKE ?2 OR album LIKE ?3",
                        params![like, like, like],
                        |r| r.get(0),
                    )?
                }
                None => c.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))?,
            };
            Ok(n)
        })
    }

    pub fn delete_track(&self, id: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute("DELETE FROM tracks WHERE id = ?1", params![id])?;
            c.execute("DELETE FROM playlist_tracks WHERE track_id = ?1", params![id])?;
            Ok(())
        })
    }

    /// 清空本地曲目。给「重新扫描」与「移除媒体库目录」用；
    /// 注意 `playlist_tracks` 是 ON DELETE CASCADE，歌单里的本地曲目会一起消失。
    #[allow(dead_code)]
    pub fn clear_local_tracks(&self) -> AppResult<()> {
        self.with(|c| {
            c.execute("DELETE FROM tracks WHERE source_kind = 'local'", [])?;
            Ok(())
        })
    }

    // ---- playlists ----

    /// 歌单列表。封面优先用歌单自己记的（云端导入写入 cover_url），
    /// 都没有时回退到歌单内第一首曲目的封面 —— 手动建的本地歌单也有图可看。
    pub fn list_playlists(&self) -> AppResult<Vec<Playlist>> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT p.id, p.name,
                        COALESCE(p.cover_path, (
                            SELECT t.cover_path FROM playlist_tracks pt
                            JOIN tracks t ON t.id = pt.track_id
                            WHERE pt.playlist_id = p.id ORDER BY pt.position LIMIT 1)) AS cover_path,
                        COALESCE(p.cover_url, (
                            SELECT t.cover_url FROM playlist_tracks pt
                            JOIN tracks t ON t.id = pt.track_id
                            WHERE pt.playlist_id = p.id ORDER BY pt.position LIMIT 1)) AS cover_url,
                        p.remote_key,
                        p.system, p.created_at, p.updated_at,
                        (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS cnt
                 FROM playlists p ORDER BY p.system DESC, p.updated_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(Playlist {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    cover_path: r.get(2)?,
                    cover_url: r.get(3)?,
                    remote_key: r.get(4)?,
                    system: r.get::<_, i64>(5)? != 0,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                    track_count: r.get(8)?,
                })
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn create_playlist(&self, name: &str) -> AppResult<Playlist> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        self.with(|c| {
            c.execute(
                "INSERT INTO playlists (id, name, system, created_at, updated_at)
                 VALUES (?1, ?2, 0, ?3, ?3)",
                params![id, name, now],
            )?;
            Ok(())
        })?;
        Ok(Playlist {
            id,
            name: name.to_string(),
            cover_path: None,
            cover_url: None,
            remote_key: None,
            track_count: 0,
            created_at: now,
            updated_at: now,
            system: false,
        })
    }

    /// 记录歌单封面（云端导入时写入网络封面 URL；传 None 清除）。
    pub fn set_playlist_cover_url(&self, id: &str, cover_url: Option<&str>) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE playlists SET cover_url = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, cover_url, now_ms()],
            )?;
            Ok(())
        })
    }

    /// 记录歌单的云端来源（`pluginId:cloudId`），用于「已导入过」检测；传 None 清除。
    pub fn set_playlist_remote_key(&self, id: &str, remote_key: Option<&str>) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE playlists SET remote_key = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, remote_key, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn rename_playlist(&self, id: &str, name: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE playlists SET name = ?2, updated_at = ?3 WHERE id = ?1 AND system = 0",
                params![id, name, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn delete_playlist(&self, id: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute("DELETE FROM playlists WHERE id = ?1 AND system = 0", params![id])?;
            c.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?1", params![id])?;
            Ok(())
        })
    }

    pub fn playlist_tracks(&self, playlist_id: &str) -> AppResult<Vec<Track>> {
        self.with(|c| {
            let sql = format!(
                "SELECT {} FROM tracks t JOIN playlist_tracks pt ON pt.track_id = t.id
                 WHERE pt.playlist_id = ?1 ORDER BY pt.position",
                TRACK_COLS
                    .split(", ")
                    .map(|col| format!("t.{col}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt.query_map(params![playlist_id], row_to_track)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn add_to_playlist(&self, playlist_id: &str, track_ids: &[String]) -> AppResult<()> {
        let now = now_ms();
        self.tx(|tx| {
            let next: i64 = tx
                .query_row(
                    "SELECT COALESCE(MAX(position)+1, 0) FROM playlist_tracks WHERE playlist_id = ?1",
                    params![playlist_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            for (i, id) in track_ids.iter().enumerate() {
                tx.execute(
                    "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![playlist_id, id, next + i as i64, now],
                )?;
            }
            tx.execute(
                "UPDATE playlists SET updated_at = ?2 WHERE id = ?1",
                params![playlist_id, now],
            )?;
            Ok(())
        })
    }

    pub fn remove_from_playlist(&self, playlist_id: &str, track_ids: &[String]) -> AppResult<()> {
        self.tx(|tx| {
            for id in track_ids {
                tx.execute(
                    "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
                    params![playlist_id, id],
                )?;
            }
            Ok(())
        })
    }

    /// 原子替换歌单曲目：保留歌单本体（id / 名称 / 封面 / remoteKey / system 等字段），
    /// 只清空并重建 `playlist_tracks` 关联。云端歌单「覆盖导入」用它把本地曲目
    /// 换成最新云端列表，避免出现重复歌单；任一步失败整事务回滚。
    pub fn replace_playlist_tracks(
        &self,
        playlist_id: &str,
        track_ids: &[String],
    ) -> AppResult<()> {
        self.tx(|tx| {
            let found = tx
                .query_row(
                    "SELECT 1 FROM playlists WHERE id = ?1 AND system = 0",
                    params![playlist_id],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if !found {
                return Err(AppError::invalid("playlist not found or is system playlist"));
            }
            let now = now_ms();
            tx.execute(
                "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
            )?;
            for (i, id) in track_ids.iter().enumerate() {
                tx.execute(
                    "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![playlist_id, id, i as i64, now],
                )?;
            }
            tx.execute(
                "UPDATE playlists SET updated_at = ?2 WHERE id = ?1",
                params![playlist_id, now],
            )?;
            Ok(())
        })
    }

    /// 账号同步导出：只导出用户歌单（system = 0），trackIds 保留原始字符串
    /// （包括其他设备写入、本机曲库不存在的 id，原样回传避免丢数据）。
    pub fn sync_export_playlists(&self) -> AppResult<Vec<SyncPlaylist>> {
        self.with(|c| {
            let mut out = Vec::new();
            let rows = {
                let mut stmt = c.prepare(
                    "SELECT id, name, created_at, updated_at FROM playlists
                     WHERE system = 0 ORDER BY created_at",
                )?;
                let mapped = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                })?;
                let mut v = Vec::new();
                for row in mapped {
                    v.push(row?);
                }
                v
            };
            for (id, name, created_at, updated_at) in rows {
                let mut stmt = c.prepare(
                    "SELECT track_id FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position",
                )?;
                let ids = stmt
                    .query_map(params![&id], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                out.push(SyncPlaylist {
                    id,
                    name,
                    track_ids: ids,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    /// 账号同步导入：用远端快照整体替换本机用户歌单（系统歌单与本地文件不动）。
    /// 跨设备 id 原样写入 playlist_tracks；曲库查询走 JOIN tracks，未知 id 自然隐藏。
    pub fn sync_import_playlists(&self, lists: &[SyncPlaylist]) -> AppResult<()> {
        let now = now_ms();
        self.tx(|tx| {
            let existing = {
                let mut stmt = tx.prepare("SELECT id FROM playlists WHERE system = 0")?;
                let ids = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                ids
            };
            for old in existing {
                if lists.iter().any(|p| p.id == old) {
                    continue;
                }
                tx.execute(
                    "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                    params![&old],
                )?;
                tx.execute("DELETE FROM playlists WHERE id = ?1", params![&old])?;
            }
            for p in lists {
                let id = p.id.trim();
                if id.is_empty() || id == "favorites" {
                    continue;
                }
                let name = if p.name.trim().is_empty() {
                    "未命名歌单"
                } else {
                    p.name.trim()
                };
                let created = if p.created_at > 0 { p.created_at } else { now };
                let updated = if p.updated_at > 0 { p.updated_at } else { now };
                // 保留已有行的封面 / remoteKey，只更新名称与时间并强制非系统
                let existed = tx
                    .query_row(
                        "SELECT system FROM playlists WHERE id = ?1",
                        params![id],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()?;
                if existed == Some(1) {
                    continue;
                }
                if existed.is_some() {
                    tx.execute(
                        "UPDATE playlists SET name = ?2, updated_at = ?3 WHERE id = ?1",
                        params![id, name, updated],
                    )?;
                } else {
                    tx.execute(
                        "INSERT INTO playlists (id, name, system, created_at, updated_at)
                         VALUES (?1, ?2, 0, ?3, ?4)",
                        params![id, name, created, updated],
                    )?;
                }
                tx.execute(
                    "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                    params![id],
                )?;
                for (i, tid) in p.track_ids.iter().enumerate() {
                    if tid.trim().is_empty() {
                        continue;
                    }
                    tx.execute(
                        "INSERT OR IGNORE INTO playlist_tracks
                            (playlist_id, track_id, position, added_at)
                         VALUES (?1, ?2, ?3, ?4)",
                        params![id, tid, i as i64, updated],
                    )?;
                }
            }
            Ok(())
        })
    }

    /// 账号同步导出：收藏或用户歌单引用到的插件（在线）曲目元数据。
    pub fn sync_export_plugin_tracks(&self) -> AppResult<Vec<Track>> {
        self.with(|c| {
            let cols = TRACK_COLS
                .split(", ")
                .map(|col| format!("t.{col}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "SELECT {cols} FROM tracks t
                 WHERE t.source_kind = 'plugin'
                   AND (t.id IN (SELECT track_id FROM playlist_tracks WHERE playlist_id = 'favorites')
                        OR t.id IN (
                            SELECT pt.track_id FROM playlist_tracks pt
                            JOIN playlists p ON p.id = pt.playlist_id
                            WHERE p.system = 0
                        ))
                 ORDER BY t.added_at DESC, t.id"
            );
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt.query_map([], row_to_track)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn is_favorite(&self, track_id: &str) -> AppResult<bool> {
        self.with(|c| {
            let n: i64 = c.query_row(
                "SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = 'favorites' AND track_id = ?1",
                params![track_id],
                |r| r.get(0),
            )?;
            Ok(n > 0)
        })
    }

    pub fn favorite_ids(&self) -> AppResult<Vec<String>> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT track_id FROM playlist_tracks WHERE playlist_id = 'favorites' ORDER BY position",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    // ---- history ----

    pub fn record_play(&self, track_id: &str, ms_played: i64) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO play_history (track_id, played_at, ms_played) VALUES (?1, ?2, ?3)",
                params![track_id, now_ms(), ms_played],
            )?;
            // 只保留最近 5000 条
            c.execute(
                "DELETE FROM play_history WHERE id NOT IN
                 (SELECT id FROM play_history ORDER BY played_at DESC LIMIT 5000)",
                [],
            )?;
            Ok(())
        })
    }

    /// 最近播放：按每首歌**最后一次**播放时间倒序，先去重再取前 `limit` 首。
    ///
    /// 旧实现先 `LIMIT` 再 `GROUP BY`：反复听同一首歌时，最后 N 条历史全被
    /// 这一首占满，去重后只剩一两首，「最近播放」看起来少了一大半。
    /// 排序也曾误用 `t.added_at`（入库时间），和播放先后无关。
    pub fn recent_tracks(&self, limit: i64) -> AppResult<Vec<Track>> {
        self.with(|c| {
            let sql = format!(
                "SELECT {} FROM tracks t
                 JOIN (
                     SELECT track_id, MAX(played_at) AS last_played
                     FROM play_history
                     GROUP BY track_id
                     ORDER BY last_played DESC
                     LIMIT ?1
                 ) h ON h.track_id = t.id
                 ORDER BY h.last_played DESC",
                TRACK_COLS
                    .split(", ")
                    .map(|col| format!("t.{col}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt.query_map(params![limit], row_to_track)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    // ---- settings ----

    pub fn get_setting(&self, key: &str) -> AppResult<Option<String>> {
        self.with(|c| {
            Ok(c.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?)
        })
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
            Ok(())
        })
    }

    // ---- plugin 配置 ----

    pub fn plugin_row(&self, id: &str) -> AppResult<Option<(bool, String)>> {
        self.with(|c| {
            Ok(c.query_row(
                "SELECT enabled, config_json FROM plugins WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, String>(1)?)),
            )
            .optional()?)
        })
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO plugins (id, enabled, config_json, installed_at)
                 VALUES (?1, ?2, '{}', ?3)
                 ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled",
                params![id, enabled as i64, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn set_plugin_config(&self, id: &str, json: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO plugins (id, enabled, config_json, installed_at)
                 VALUES (?1, 1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json",
                params![id, json, now_ms()],
            )?;
            Ok(())
        })
    }

    // ---- 歌词缓存 ----

    pub fn save_lyrics(&self, track_id: &str, content: &str, kind: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO lyrics_cache (track_id, content, kind, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(track_id) DO UPDATE SET content=excluded.content, kind=excluded.kind,
                    updated_at=excluded.updated_at",
                params![track_id, content, kind, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn load_lyrics(&self, track_id: &str) -> AppResult<Option<String>> {
        self.with(|c| {
            Ok(c.query_row(
                "SELECT content FROM lyrics_cache WHERE track_id = ?1",
                params![track_id],
                |r| r.get(0),
            )
            .optional()?)
        })
    }

    // ---- 缓存索引 ----

    pub fn put_cache(&self, key: &str, url: &str, path: &str, size: i64) -> AppResult<()> {
        let now = now_ms();
        self.with(|c| {
            c.execute(
                "INSERT INTO cache_entries (cache_key, url, file_path, size_bytes, created_at, last_access)
                 VALUES (?1,?2,?3,?4,?5,?5)
                 ON CONFLICT(cache_key) DO UPDATE SET last_access = excluded.last_access,
                    size_bytes = excluded.size_bytes, file_path = excluded.file_path",
                params![key, url, path, size, now],
            )?;
            Ok(())
        })
    }

    pub fn get_cache(&self, key: &str) -> AppResult<Option<(String, i64)>> {
        self.with(|c| {
            Ok(c.query_row(
                "SELECT file_path, size_bytes FROM cache_entries WHERE cache_key = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
        })
    }

    pub fn touch_cache(&self, key: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute(
                "UPDATE cache_entries SET last_access = ?2 WHERE cache_key = ?1",
                params![key, now_ms()],
            )?;
            Ok(())
        })
    }

    pub fn cache_entries_oldest(&self, limit: usize) -> AppResult<Vec<(String, String, i64)>> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT cache_key, file_path, size_bytes FROM cache_entries
                 ORDER BY last_access ASC LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![limit as i64], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn drop_cache(&self, key: &str) -> AppResult<()> {
        self.with(|c| {
            c.execute("DELETE FROM cache_entries WHERE cache_key = ?1", params![key])?;
            Ok(())
        })
    }

    pub fn cache_total_size(&self) -> AppResult<i64> {
        self.with(|c| {
            let n: i64 = c.query_row(
                "SELECT COALESCE(SUM(size_bytes), 0) FROM cache_entries",
                [],
                |r| r.get(0),
            )?;
            Ok(n)
        })
    }
}

// ---------------------------------------------------------------------------
// 设置结构
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub accent: String,
    pub volume: f32,
    pub speed: f32,
    pub pitch: f32,
    pub gain_db: f32,
    pub repeat: RepeatMode,
    pub shuffle: bool,
    pub library_paths: Vec<String>,
    pub lyric_font_size: u32,
    pub lyric_align: String,
    pub lyric_show_translation: bool,
    pub close_to_tray: bool,
    /// 播放页背景来源：`cover` = 当前曲目封面（默认），`off` = 关闭。
    pub now_bg_source: String,
    /// 播放页封面背景的模糊半径（px），0 为不模糊。
    pub now_bg_blur: u32,
    /// 桌面歌词：锁定后窗口鼠标穿透，只能从设置页解除。
    pub dl_locked: bool,
    /// 桌面歌词：排版方向，`horizontal` | `vertical`。
    pub dl_direction: String,
    /// 桌面歌词：对齐方式，`left` | `center` | `right`。
    pub dl_align: String,
    /// 桌面歌词：双行歌词（上一句 + 下一句交替），开启时隐藏翻译。
    pub dl_dual_line: bool,
    /// 桌面歌词：字号（px），工具条 A-/A+ 与设置页共用。
    pub dl_font_size: u32,
    /// 桌面歌词：颜色模式，`theme` = 主题渐变卡拉OK，`custom` = 自定义纯色。
    pub dl_color_mode: String,
    /// 桌面歌词：歌词颜色（自定义模式生效，#RRGGBB[AA]）。
    pub dl_color_lyric: String,
    /// 桌面歌词：翻译/旁行颜色（自定义模式生效）。
    pub dl_color_trans: String,
    /// 桌面歌词：窗口是否置顶。
    pub dl_always_on_top: bool,
    /// 「流媒体」板块总开关：关闭时设置页收起配置，并停用 Emby/Jellyfin/Navidrome。
    pub stream_enabled: bool,
    /// 智能音质：在线曲目开播 / 解析失败时自动降一档音质重试，默认开启。
    pub smart_quality: bool,
    /// 记住搜索平台：开启时把上次选中的搜索音源存到前端 localStorage，
    /// 重启后恢复；关闭则每次启动回落到默认音源（网易云）。
    /// 只控制「是否记住」，音源值本身是纯 UI 偏好，不进设置库。
    pub remember_search_source: bool,
    /// 自定义软件背景：总开关。
    pub bg_enabled: bool,
    /// 已保存到 appData/backgrounds 的图片文件名，空串表示未选择。
    pub bg_image: String,
    /// 背景图不透明度百分比（5–100），35 = 淡淡铺一层不挡文字。
    pub bg_opacity: f32,
    pub cache_limit_mb: u64,
    pub crossfade_ms: u32,
    /// 更新渠道：`cn` = 国内（Gitee，默认），`global` = 国外（GitHub）。
    ///
    /// 只影响「检测更新」走哪个接口、下载走哪个地址；两边的安装包内容一致。
    pub update_channel: String,
    /// 启动时自动检测更新。默认开启；只做一次后台请求，失败静默，
    /// 发现新版才提示，不打断启动流程。
    pub auto_check_update: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            accent: "#7c5cff".into(),
            volume: 0.85,
            speed: 1.0,
            pitch: 0.0,
            gain_db: 0.0,
            repeat: RepeatMode::All,
            shuffle: false,
            library_paths: Vec::new(),
            lyric_font_size: 34,
            lyric_align: "center".into(),
            lyric_show_translation: true,
            close_to_tray: true,
            now_bg_source: "cover".into(),
            now_bg_blur: 60,
            dl_locked: false,
            dl_direction: "horizontal".into(),
            dl_align: "center".into(),
            dl_dual_line: true,
            dl_font_size: 34,
            dl_color_mode: "theme".into(),
            dl_color_lyric: "#ffffff".into(),
            dl_color_trans: "#ffffff".into(),
            dl_always_on_top: true,
            stream_enabled: false,
            smart_quality: true,
            remember_search_source: true,
            bg_enabled: false,
            bg_image: String::new(),
            bg_opacity: 35.0,
            cache_limit_mb: 2048,
            crossfade_ms: 0,
            update_channel: "cn".into(),
            auto_check_update: true,
        }
    }
}

const SETTINGS_KEY: &str = "app.settings";

impl Db {
    pub fn load_settings(&self) -> AppResult<Settings> {
        match self.get_setting(SETTINGS_KEY)? {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(Settings::default()),
        }
    }

    pub fn save_settings(&self, s: &Settings) -> AppResult<()> {
        let json = serde_json::to_string(s)
            .map_err(|e| AppError::invalid(format!("serialize settings: {e}")))?;
        self.set_setting(SETTINGS_KEY, &json)
    }
}

/// 仅用于日志的 Connection 计数（避免 unused import 警告）
#[allow(dead_code)]
fn _c(_c: &Connection) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TrackSource;

    fn make_track(id: &str, source: TrackSource, file_path: Option<String>) -> Track {
        Track {
            id: id.into(),
            source,
            title: "测试曲目".into(),
            artist: String::new(),
            album: String::new(),
            duration_ms: 0,
            cover_path: None,
            cover_url: None,
            file_path,
            stream_url: None,
            quality_hint: None,
            plugin_track_id: None,
            format: None,
            bitrate: None,
            sample_rate: None,
            channels: None,
            vip: false,
            added_at: 0,
        }
    }

    #[test]
    fn replace_playlist_tracks_keeps_playlist_but_swaps_tracks() {
        let dir = std::env::temp_dir().join(format!(
            "leonmusic-replace-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();

        let pl = db.create_playlist("云端导入").unwrap();
        let src = TrackSource::Plugin { plugin_id: "netease".into() };
        for id in ["netease:old1", "netease:old2", "netease:keep"] {
            db.upsert_track(&make_track(id, src.clone(), None)).unwrap();
        }
        db.upsert_track(&make_track("netease:new", src.clone(), None)).unwrap();
        db.add_to_playlist(
            &pl.id,
            &["netease:old1".into(), "netease:old2".into(), "netease:keep".into()],
        )
        .unwrap();
        db.set_playlist_cover_url(&pl.id, Some("https://example.com/c.jpg"))
            .unwrap();
        db.set_playlist_remote_key(&pl.id, Some("netease:123")).unwrap();

        // 云端现在只剩 keep + new，覆盖后本地必须精确同步（顺序也跟云端一致）
        db.replace_playlist_tracks(&pl.id, &["netease:new".into(), "netease:keep".into()])
            .unwrap();
        let ids: Vec<String> = db.playlist_tracks(&pl.id).unwrap().into_iter().map(|t| t.id).collect();
        assert_eq!(ids, vec!["netease:new", "netease:keep"]);

        let after = db.list_playlists().unwrap().into_iter().find(|p| p.id == pl.id).unwrap();
        assert_eq!(after.name, "云端导入", "歌单名保留");
        assert_eq!(after.remote_key.as_deref(), Some("netease:123"), "remoteKey 保留");
        assert_eq!(after.cover_url.as_deref(), Some("https://example.com/c.jpg"), "封面保留");

        // 系统歌单不允许被覆盖，也不应误伤它的曲目
        assert!(db.replace_playlist_tracks("favorites", &["netease:new".into()]).is_err());
        assert_eq!(db.playlist_tracks("favorites").unwrap().len(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_missing_cache_paths_only_touches_stale_plugin_rows() {
        let dir = std::env::temp_dir().join(format!(
            "leonmusic-dbtest-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();

        // 一个真实存在的缓存文件 + 一个必然不存在的路径
        let live = dir.join("live.flac");
        std::fs::write(&live, b"x").unwrap();

        db.upsert_track(&make_track(
            "netease:stale",
            TrackSource::Plugin { plugin_id: "netease".into() },
            Some(dir.join("gone-file").to_string_lossy().into_owned()),
        ))
        .unwrap();
        db.upsert_track(&make_track(
            "netease:live",
            TrackSource::Plugin { plugin_id: "netease".into() },
            Some(live.to_string_lossy().into_owned()),
        ))
        .unwrap();
        db.upsert_track(&make_track(
            "local:lost",
            TrackSource::Local,
            Some(dir.join("lost-local").to_string_lossy().into_owned()),
        ))
        .unwrap();

        let n = db.clear_missing_cache_paths().unwrap();
        assert_eq!(n, 1, "只清失效的插件源记录");

        assert_eq!(
            db.get_track("netease:stale").unwrap().unwrap().file_path,
            None,
            "失效缓存路径被清空（点播会重新解析）"
        );
        assert!(
            db.get_track("netease:live").unwrap().unwrap().file_path.is_some(),
            "文件还在的记录不动"
        );
        assert!(
            db.get_track("local:lost").unwrap().unwrap().file_path.is_some(),
            "本地源文件丢了也不清（引擎给针对性提示）"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remember_search_source_defaults_to_on_for_existing_installs() {
        // 老版本保存的 JSON 里没有这个键；结构体级 #[serde(default)] 必须
        // 从 Default 取值，不能反序列化成 false，否则升级后「记住」凭空关闭。
        assert!(Settings::default().remember_search_source);
        let legacy = serde_json::json!({
            "theme": "dark",
            "accent": "#7c5cff",
            "smartQuality": false,
            "cacheLimitMb": 1024
        });
        let s: Settings = serde_json::from_value(legacy).unwrap();
        assert!(s.remember_search_source, "旧存档按默认开启处理");
        assert!(!s.smart_quality, "已有字段不被默认值覆盖");
        assert_eq!(s.cache_limit_mb, 1024);
        // 回写时新字段要出现在 JSON 里，前端才能读到
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["rememberSearchSource"], true);
    }

    #[test]
    fn auto_check_update_defaults_to_on_for_existing_installs() {
        // 和 rememberSearchSource 同理：老存档没有这个键，结构体级
        // #[serde(default)] 必须给 true，否则升级后自动检测凭空关闭。
        assert!(Settings::default().auto_check_update);
        let legacy = serde_json::json!({
            "theme": "dark",
            "updateChannel": "global"
        });
        let s: Settings = serde_json::from_value(legacy).unwrap();
        assert!(s.auto_check_update, "旧存档按默认开启处理");
        assert_eq!(s.update_channel, "global", "已有字段不被默认值覆盖");
        // 用户关掉后要能持久化：回写的 JSON 里必须是 false
        let off: Settings =
            serde_json::from_value(serde_json::json!({ "autoCheckUpdate": false })).unwrap();
        assert!(!off.auto_check_update);
        let json = serde_json::to_value(&off).unwrap();
        assert_eq!(json["autoCheckUpdate"], false);
    }

    #[test]
    fn custom_background_defaults_for_existing_installs() {
        // 老存档没有 bg* 三个键：应回落到「关闭 / 无图 / 35%」，
        // 而不是因为缺字段导致整份设置反序列化失败或背景意外打开。
        let legacy = serde_json::json!({
            "theme": "light",
            "smartQuality": false,
            "cacheLimitMb": 1024
        });
        let s: Settings = serde_json::from_value(legacy).unwrap();
        assert!(!s.bg_enabled);
        assert_eq!(s.bg_image, "");
        assert_eq!(s.bg_opacity, 35.0);
        assert!(!s.smart_quality, "已有字段不被默认值覆盖");
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["bgEnabled"], false);
        assert_eq!(json["bgOpacity"], 35.0);
    }

    fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
        let dir = std::env::temp_dir().join(format!(
            "leonmusic-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        (dir, db)
    }

    /// LM-04：曲库超过单页上限后，翻页必须能取到全部（前端按页拉全量）。
    /// 305 首是审查给出的边界值：默认页 300 会漏掉最后 5 首。
    #[test]
    fn list_tracks_pagination_covers_more_than_default_page() {
        let (dir, db) = temp_db("pagination");
        for i in 0..305 {
            db.upsert_track(&make_track(&format!("local:{i:03}"), TrackSource::Local, None))
                .unwrap();
        }

        let p0 = db.list_tracks(None, Some("local"), 300, 0).unwrap();
        let p1 = db.list_tracks(None, Some("local"), 300, 300).unwrap();
        assert_eq!(p0.len(), 300, "第一页满 300");
        assert_eq!(p1.len(), 5, "第二页必须能拿到剩下的 5 首");
        assert!(
            p1.iter().all(|t| p0.iter().all(|p| p.id != t.id)),
            "两页不能有重复"
        );

        // 前端一页 1000（后端 clamp 上限）一次拉完
        let all = db.list_tracks(None, Some("local"), 1000, 0).unwrap();
        assert_eq!(all.len(), 305);
        assert_eq!(db.count_tracks(None).unwrap(), 305);

        let mut ids: Vec<String> = all.iter().map(|t| t.id.clone()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 305, "305 首全部可取且不重复");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// LM-05：「已缓存」必须依据真实存在的缓存文件，而不是「所有在线曲目」。
    #[test]
    fn cached_tracks_only_returns_existing_plugin_files() {
        let (dir, db) = temp_db("cached-tracks");
        let live = dir.join("live.flac");
        std::fs::write(&live, b"fLaC").unwrap();
        let gone = dir.join("gone.flac"); // 故意不创建（模拟外部删除 / 清缓存）

        let ne = TrackSource::Plugin {
            plugin_id: "netease".into(),
        };
        db.upsert_track(&make_track(
            "netease:live",
            ne.clone(),
            Some(live.to_string_lossy().into_owned()),
        ))
        .unwrap();
        db.upsert_track(&make_track(
            "netease:gone",
            ne.clone(),
            Some(gone.to_string_lossy().into_owned()),
        ))
        .unwrap();
        // 在线但从未下载：file_path 为空
        db.upsert_track(&make_track("netease:stream", ne, None)).unwrap();

        // 本地曲目有文件路径，但语义上不属于「缓存」
        let local_file = dir.join("local.mp3");
        std::fs::write(&local_file, b"ID3").unwrap();
        db.upsert_track(&make_track(
            "local:1",
            TrackSource::Local,
            Some(local_file.to_string_lossy().into_owned()),
        ))
        .unwrap();

        let cached = db.cached_tracks(100).unwrap();
        let ids: Vec<&str> = cached.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["netease:live"],
            "只列出文件真实存在的在线曲目；未下载、已失效、本地导入都不算"
        );
        assert_eq!(db.cached_tracks(0).unwrap().len(), 0, "limit=0 返回空");

        // 文件被外部删除后即时消失
        std::fs::remove_file(&live).unwrap();
        assert!(db.cached_tracks(100).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// LM-10：query × source 的所有组合都必须正确绑定参数。
    /// 旧实现把插件筛选写死成 `?4`，无关键词时只绑 1 个参数就报
    /// `InvalidParameterCount(1, 4)`。
    #[test]
    fn list_tracks_query_and_source_matrix_binds_correct_params() {
        let (dir, db) = temp_db("filter-matrix");
        let ne = TrackSource::Plugin {
            plugin_id: "netease".into(),
        };
        let qq = TrackSource::Plugin {
            plugin_id: "qq".into(),
        };
        db.upsert_track(&make_track("local:1", TrackSource::Local, None))
            .unwrap();
        db.upsert_track(&make_track("netease:1", ne, None)).unwrap();
        db.upsert_track(&make_track("qq:1", qq, None)).unwrap();

        // 无关键词 + 插件筛选：旧代码在这里报错
        assert_eq!(
            db.list_tracks(None, Some("netease"), 100, 0).unwrap().len(),
            1
        );
        assert_eq!(db.list_tracks(None, Some("qq"), 100, 0).unwrap().len(), 1);
        // 无关键词 + local / all / 不传
        assert_eq!(db.list_tracks(None, Some("local"), 100, 0).unwrap().len(), 1);
        assert_eq!(db.list_tracks(None, Some("all"), 100, 0).unwrap().len(), 3);
        assert_eq!(db.list_tracks(None, None, 100, 0).unwrap().len(), 3);

        // 有关键词 + 各 source（make_track 的 title 都是「测试曲目」）
        assert_eq!(
            db.list_tracks(Some("测试"), Some("netease"), 100, 0)
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.list_tracks(Some("测试"), Some("local"), 100, 0)
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.list_tracks(Some("测试"), Some("all"), 100, 0)
                .unwrap()
                .len(),
            3
        );
        assert_eq!(
            db.list_tracks(Some("不存在"), Some("all"), 100, 0)
                .unwrap()
                .len(),
            0
        );
        // 空白关键词按「没有关键词」处理，参数数量仍要正确
        assert_eq!(
            db.list_tracks(Some("   "), Some("netease"), 100, 0)
                .unwrap()
                .len(),
            1
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// LM-08：最近播放的顺序必须按「最后一次播放时间」，不是入库时间。
    #[test]
    fn recent_tracks_orders_by_last_played_not_added_at() {
        let (dir, db) = temp_db("recent-order");
        // added_at 与播放先后故意相反：A 最早入库但最后播放
        let mut a = make_track("local:a", TrackSource::Local, None);
        a.added_at = 100;
        let mut b = make_track("local:b", TrackSource::Local, None);
        b.added_at = 300;
        db.upsert_track(&a).unwrap();
        db.upsert_track(&b).unwrap();

        play_at(&db, "local:a", 1_000);
        play_at(&db, "local:b", 2_000);
        play_at(&db, "local:a", 3_000); // A 最后播放

        let recent = db.recent_tracks(10).unwrap();
        assert_eq!(
            recent.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["local:a", "local:b"],
            "应按最后播放时间倒序，按 added_at 排会得到 b,a"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// LM-08：先去重再 LIMIT。反复听同一首歌不能把「最近播放」挤成一首。
    #[test]
    fn recent_tracks_dedups_before_limit() {
        let (dir, db) = temp_db("recent-dedup");
        for id in ["local:a", "local:b", "local:c"] {
            db.upsert_track(&make_track(id, TrackSource::Local, None))
                .unwrap();
        }
        // A 连听 10 次（最后那句仍在 A 上），随后 B、C 各一次早于这些？
        // 顺序：B(t=100) → C(t=200) → A 连播 t=300..1200
        play_at(&db, "local:b", 100);
        play_at(&db, "local:c", 200);
        for i in 0..10 {
            play_at(&db, "local:a", 300 + i);
        }

        let recent = db.recent_tracks(2).unwrap();
        assert_eq!(
            recent.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["local:a", "local:c"],
            "先 LIMIT 再去重时，最后 2 条历史都是 A，结果只会剩 1 首"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 直接写 play_history：`record_play` 用 now_ms()，同一毫秒内无法区分先后。
    fn play_at(db: &Db, track_id: &str, played_at: i64) {
        db.with(|c| {
            c.execute(
                "INSERT INTO play_history (track_id, played_at, ms_played) VALUES (?1, ?2, ?3)",
                params![track_id, played_at, 1000],
            )?;
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn sync_playlist_import_export_preserves_raw_ids_and_system_favorites() {
        let (dir, db) = temp_db("sync-playlists");
        let ne = TrackSource::Plugin {
            plugin_id: "netease".into(),
        };
        let qq = TrackSource::Plugin {
            plugin_id: "qq".into(),
        };
        db.upsert_track(&make_track("netease:1", ne.clone(), None)).unwrap();
        db.upsert_track(&make_track("netease:qq:mid", ne, None)).unwrap();
        db.upsert_track(&make_track("qq:2", qq, None)).unwrap();
        db.upsert_track(&make_track("local:1", TrackSource::Local, None)).unwrap();

        let pl = db.create_playlist("我的歌单").unwrap();
        db.add_to_playlist(&pl.id, &["netease:1".into(), "netease:qq:mid".into()])
            .unwrap();
        db.add_to_playlist("favorites", &["netease:1".into(), "local:1".into()])
            .unwrap();
        db.set_playlist_cover_url(&pl.id, Some("https://example.com/c.jpg"))
            .unwrap();
        db.set_playlist_remote_key(&pl.id, Some("netease:123")).unwrap();

        let exported = db.sync_export_playlists().unwrap();
        assert_eq!(exported.len(), 1, "系统歌单不导出");
        assert_eq!(exported[0].id, pl.id);
        assert_eq!(
            exported[0].track_ids,
            vec!["netease:1", "netease:qq:mid"],
            "原始 track id 原样导出"
        );

        // 远端快照：pl 改名并调整顺序（含本机不存在的跨端 id）；新增 p_remote；
        // 本机之后新建的 pl2 不在快照里，应被移除；伪装成 favorites 的条目跳过。
        let pl2 = db.create_playlist("仅本机").unwrap();
        db.add_to_playlist(&pl2.id, &["local:1".into()]).unwrap();
        let remote = vec![
            SyncPlaylist {
                id: pl.id.clone(),
                name: "远端歌单".into(),
                track_ids: vec!["qq:2".into(), "handle:unknown".into(), "netease:1".into()],
                created_at: 0,
                updated_at: 999,
            },
            SyncPlaylist {
                id: "p_remote".into(),
                name: "另一台设备的歌单".into(),
                track_ids: vec!["ne:9".into()],
                created_at: 5,
                updated_at: 6,
            },
            SyncPlaylist {
                id: "favorites".into(),
                name: "伪收藏".into(),
                track_ids: vec!["local:1".into()],
                created_at: 1,
                updated_at: 1,
            },
        ];
        db.sync_import_playlists(&remote).unwrap();

        let after = db.sync_export_playlists().unwrap();
        assert!(
            after.iter().any(|p| p.id == pl.id && p.name == "远端歌单"),
            "已有歌单改名生效"
        );
        assert!(
            after.iter().any(|p| p.id == "p_remote" && p.track_ids == vec!["ne:9"]),
            "新歌单写入（含跨端 id 原样）"
        );
        assert!(
            !after.iter().any(|p| p.id == pl2.id),
            "远端已不存在的用户歌单必须移除"
        );
        assert!(
            !after.iter().any(|p| p.id == "favorites"),
            "系统歌单不会变成用户歌单"
        );
        let p1 = after.iter().find(|p| p.id == pl.id).unwrap();
        assert_eq!(
            p1.track_ids,
            vec!["qq:2", "handle:unknown", "netease:1"],
            "曲目顺序与未知 id 原样保留"
        );
        assert_eq!(p1.created_at, exported[0].created_at, "创建时间不因导入改变");

        let listed = db.list_playlists().unwrap();
        let meta = listed.iter().find(|p| p.id == pl.id).unwrap();
        assert_eq!(meta.cover_url.as_deref(), Some("https://example.com/c.jpg"));
        assert_eq!(meta.remote_key.as_deref(), Some("netease:123"));

        let fav_ids = db.favorite_ids().unwrap();
        assert_eq!(
            fav_ids,
            vec!["netease:1", "local:1"],
            "系统收藏歌单不被远端覆盖"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_export_plugin_tracks_only_includes_referenced_online_tracks() {
        let (dir, db) = temp_db("sync-online-export");
        let ne = TrackSource::Plugin {
            plugin_id: "netease".into(),
        };
        let qq = TrackSource::Plugin {
            plugin_id: "qq".into(),
        };
        let kg = TrackSource::Plugin {
            plugin_id: "kugou".into(),
        };
        db.upsert_track(&make_track("netease:fav", ne.clone(), None)).unwrap();
        db.upsert_track(&make_track("local:fav", TrackSource::Local, None)).unwrap();
        db.upsert_track(&make_track("netease:qq:inpl", ne.clone(), None)).unwrap();
        db.upsert_track(&make_track("qq:inpl", qq, None)).unwrap();
        db.upsert_track(&make_track("netease:orphan", ne, None)).unwrap();
        db.upsert_track(&make_track("netease:kg:orphan", kg, None)).unwrap();

        db.add_to_playlist("favorites", &["netease:fav".into(), "local:fav".into()])
            .unwrap();
        let pl = db.create_playlist("引用").unwrap();
        db.add_to_playlist(
            &pl.id,
            &[
                "netease:qq:inpl".into(),
                "qq:inpl".into(),
                "local:fav".into(),
            ],
        )
        .unwrap();

        let rows = db.sync_export_plugin_tracks().unwrap();
        let mut ids: Vec<String> = rows.iter().map(|t| t.id.clone()).collect();
        ids.sort();
        assert_eq!(
            ids,
            vec!["netease:fav", "netease:qq:inpl", "qq:inpl"],
            "只导出被收藏或用户歌单引用的在线曲目，本地曲目与孤立缓存不导出"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
