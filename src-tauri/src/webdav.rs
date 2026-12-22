use crate::error::{AppError, AppResult};
use crate::models::{DeletedArchive, RetentionPolicy, WebDavSettings, WebDavTestReport};
use crate::retention::{parse_owned_archive_name, OwnedArchive, RetentionOutcome};
use crate::store::{normalize_remote_dir, validate_webdav_url};
use percent_encoding::percent_decode_str;
use reqwest::blocking::{Body, Client, Response};
use reqwest::header::{CONTENT_LENGTH, CONTENT_TYPE};
use reqwest::Method;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};
use url::Url;

const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop><d:getcontentlength/></d:prop>
</d:propfind>"#;

pub struct WebDavClient {
    base: Url,
    remote_parts: Vec<String>,
    username: String,
    password: String,
    http: Client,
}

fn sanitize_body(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > 220 {
        format!("{}…", collapsed.chars().take(220).collect::<String>())
    } else {
        collapsed
    }
}

fn response_error(method: &str, url: &Url, response: Response) -> AppError {
    let status = response.status();
    let body = sanitize_body(&response.text().unwrap_or_default());
    let code = if status.as_u16() == 401 || status.as_u16() == 403 {
        "webdav_auth_failed"
    } else {
        "webdav_error"
    };
    let detail = if body.is_empty() {
        String::new()
    } else {
        format!("：{body}")
    };
    AppError::new(
        code,
        format!("WebDAV {method} {url} 返回 HTTP {status}{detail}"),
    )
}

fn check_status(
    method: &str,
    url: &Url,
    response: Response,
    accepted: &[u16],
) -> AppResult<Response> {
    let status = response.status().as_u16();
    if accepted.contains(&status) {
        Ok(response)
    } else {
        Err(response_error(method, url, response))
    }
}

impl WebDavClient {
    pub fn new(
        settings: &WebDavSettings,
        password: &str,
        allow_insecure_loopback: bool,
    ) -> AppResult<Self> {
        let raw = settings.url.trim();
        let mut base = Url::parse(raw).map_err(|_| AppError::invalid("WebDAV 地址不是有效 URL"))?;
        let is_https = base.scheme() == "https";
        let is_loopback_http = allow_insecure_loopback
            && base.scheme() == "http"
            && matches!(base.host_str(), Some("127.0.0.1") | Some("localhost"));
        if !is_https && !is_loopback_http {
            return Err(AppError::invalid(
                "WebDAV 必须使用 https:// 地址（测试仅允许本机回环 HTTP）",
            ));
        }
        if is_https {
            validate_webdav_url(raw)?;
        } else if !base.username().is_empty() || base.password().is_some() {
            return Err(AppError::invalid("WebDAV 地址不能包含用户名或密码"));
        }
        if base.host_str().unwrap_or("").is_empty() {
            return Err(AppError::invalid("WebDAV 地址缺少主机名"));
        }
        if base.query().is_some() || base.fragment().is_some() {
            return Err(AppError::invalid("WebDAV 基础地址不能包含查询参数或片段"));
        }
        if settings.username.trim().is_empty() {
            return Err(AppError::invalid("WebDAV 用户名不能为空"));
        }
        if password.is_empty() {
            return Err(AppError::new(
                "webdav_password_missing",
                "尚未保存 WebDAV 应用专用密码",
            ));
        }
        if !base.path().ends_with('/') {
            let path = format!("{}/", base.path());
            base.set_path(&path);
        }
        let remote_dir = normalize_remote_dir(&settings.remote_dir)?;
        let remote_parts = remote_dir.split('/').map(str::to_string).collect();
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(600))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("ai-usage-backup/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::new("webdav_error", format!("无法初始化 WebDAV 客户端：{e}")))?;
        Ok(Self {
            base,
            remote_parts,
            username: settings.username.trim().to_string(),
            password: password.to_string(),
            http,
        })
    }

    fn collection_url(&self, count: usize) -> AppResult<Url> {
        let mut url = self.base.clone();
        {
            let mut segments = url
                .path_segments_mut()
                .map_err(|_| AppError::invalid("WebDAV 基础地址不能作为目录 URL"))?;
            segments.pop_if_empty();
            for part in self.remote_parts.iter().take(count) {
                segments.push(part);
            }
        }
        Ok(url)
    }

    pub fn file_url(&self, file_name: &str) -> AppResult<Url> {
        if file_name.is_empty() || file_name.contains('/') || file_name.contains('\\') {
            return Err(AppError::invalid("WebDAV 文件名不合法"));
        }
        let mut url = self.collection_url(self.remote_parts.len())?;
        url.path_segments_mut()
            .map_err(|_| AppError::invalid("WebDAV 目录地址不合法"))?
            .push(file_name);
        Ok(url)
    }

    fn send(
        &self,
        method: Method,
        url: &Url,
        headers: &[(&str, &str)],
        body: Option<Body>,
    ) -> AppResult<Response> {
        let mut request = self
            .http
            .request(method, url.clone())
            .basic_auth(&self.username, Some(&self.password));
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        if let Some(body) = body {
            request = request.body(body);
        }
        request.send().map_err(|error| {
            AppError::new(
                "webdav_error",
                format!("WebDAV 请求失败：{error}（地址 {}）", url.as_str()),
            )
        })
    }

    pub fn ensure_collection(&self) -> AppResult<bool> {
        let mut created = false;
        for count in 1..=self.remote_parts.len() {
            let url = self.collection_url(count)?;
            let response = self.send(Method::from_bytes(b"MKCOL").unwrap(), &url, &[], None)?;
            let status = response.status().as_u16();
            match status {
                200 | 201 | 204 | 405 => {
                    if status == 201 {
                        created = true;
                    }
                }
                _ => return Err(response_error("MKCOL", &url, response)),
            }
        }
        Ok(created)
    }

    fn put_file(&self, url: &Url, local_path: &Path, content_type: &str) -> AppResult<()> {
        let file = File::open(local_path)
            .map_err(|e| AppError::io(format!("无法打开待上传文件 {}", local_path.display()), e))?;
        let size = file
            .metadata()
            .map_err(|e| AppError::io("无法读取待上传文件大小", e))?
            .len();
        let size_text = size.to_string();
        let body = Body::new(file);
        let response = self.send(
            Method::PUT,
            url,
            &[
                ("Content-Length", &size_text),
                ("Content-Type", content_type),
            ],
            Some(body),
        )?;
        check_status("PUT", url, response, &[200, 201, 204])?;
        Ok(())
    }

    fn put_bytes(&self, url: &Url, bytes: Vec<u8>, content_type: &str) -> AppResult<()> {
        let size = bytes.len().to_string();
        let response = self.send(
            Method::PUT,
            url,
            &[("Content-Length", &size), ("Content-Type", content_type)],
            Some(Body::from(bytes)),
        )?;
        check_status("PUT", url, response, &[200, 201, 204])?;
        Ok(())
    }

    fn move_file(&self, from: &Url, to: &Url) -> AppResult<()> {
        let method = Method::from_bytes(b"MOVE").unwrap();
        let response = self.send(
            method,
            from,
            &[("Destination", to.as_str()), ("Overwrite", "F")],
            None,
        )?;
        let status = response.status().as_u16();
        if status == 405 || status == 501 {
            return Err(AppError::new(
                "webdav_move_unsupported",
                "服务器不支持 MOVE",
            ));
        }
        check_status("MOVE", from, response, &[200, 201, 204])?;
        Ok(())
    }

    fn delete_url(&self, url: &Url) -> AppResult<()> {
        let response = self.send(Method::DELETE, url, &[], None)?;
        check_status("DELETE", url, response, &[200, 202, 204, 404])?;
        Ok(())
    }

    fn verify_remote(
        &self,
        url: &Url,
        expected_sha256: &str,
        expected_size: u64,
    ) -> AppResult<()> {
        let response = self.send(Method::GET, url, &[], None)?;
        let status = response.status().as_u16();
        if status == 405 || status == 501 {
            let response = self.send(Method::HEAD, url, &[], None)?;
            if response.status().as_u16() == 405 || response.status().as_u16() == 501 {
                return Err(AppError::new(
                    "webdav_error",
                    "服务器不支持 GET/HEAD，无法回读校验上传结果",
                ));
            }
            let response = check_status("HEAD", url, response, &[200])?;
            let length = response
                .headers()
                .get(CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok());
            if length == Some(expected_size) {
                return Ok(());
            }
            return Err(AppError::new(
                "webdav_verify_failed",
                "远程文件大小回读不一致",
            ));
        }
        let mut response = check_status("GET", url, response, &[200])?;
        let mut hasher = Sha256::new();
        let mut total = 0_u64;
        let mut buffer = vec![0_u8; 128 * 1024];
        loop {
            let count = response
                .read(&mut buffer)
                .map_err(|e| AppError::new("webdav_error", format!("回读远程文件失败：{e}")))?;
            if count == 0 {
                break;
            }
            hasher.update(&buffer[..count]);
            total = total.saturating_add(count as u64);
        }
        let digest = hex::encode(hasher.finalize());
        if total != expected_size || !digest.eq_ignore_ascii_case(expected_sha256) {
            return Err(AppError::new(
                "webdav_verify_failed",
                "远程文件回读的大小或 SHA-256 与本地快照不一致",
            ));
        }
        Ok(())
    }

    pub fn upload_file(
        &self,
        local_path: &Path,
        file_name: &str,
        expected_sha256: &str,
        expected_size: u64,
    ) -> AppResult<()> {
        self.ensure_collection()?;
        let final_url = self.file_url(file_name)?;
        let temp_name = format!("ai-usage-backup-upload-{}.part", uuid::Uuid::new_v4().simple());
        let temp_url = self.file_url(&temp_name)?;
        if let Err(error) = self.put_file(&temp_url, local_path, "application/zip") {
            let _ = self.delete_url(&temp_url);
            return Err(error);
        }
        match self.move_file(&temp_url, &final_url) {
            Ok(()) => {}
            Err(error) if error.code == "webdav_move_unsupported" => {
                let _ = self.delete_url(&temp_url);
                if let Err(error) = self.put_file(&final_url, local_path, "application/zip") {
                    let _ = self.delete_url(&final_url);
                    return Err(error);
                }
            }
            Err(error) => {
                let _ = self.delete_url(&temp_url);
                return Err(error);
            }
        }
        if let Err(error) = self.verify_remote(&final_url, expected_sha256, expected_size) {
            let _ = self.delete_url(&final_url);
            return Err(error);
        }
        Ok(())
    }

    pub fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool {
        let Ok(url) = self.file_url(file_name) else {
            return false;
        };
        let Ok(response) = self.send(Method::HEAD, &url, &[], None) else {
            return false;
        };
        if response.status().as_u16() != 200 {
            return false;
        }
        response
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok())
            == Some(expected_size)
    }

    pub fn list_owned_archives(&self, device: &str) -> AppResult<Vec<OwnedArchive>> {
        let url = self.collection_url(self.remote_parts.len())?;
        let method = Method::from_bytes(b"PROPFIND").unwrap();
        let response = self.send(
            method,
            &url,
            &[("Depth", "1"), ("Content-Type", "application/xml; charset=utf-8")],
            Some(Body::from(PROPFIND_BODY.as_bytes().to_vec())),
        )?;
        let response = check_status("PROPFIND", &url, response, &[200, 207])?;
        let xml = response
            .text()
            .map_err(|e| AppError::new("webdav_error", format!("读取 PROPFIND 响应失败：{e}")))?;
        let doc = roxmltree::Document::parse(&xml)
            .map_err(|e| AppError::new("webdav_error", format!("PROPFIND 响应不是有效 XML：{e}")))?;
        let mut archives = Vec::new();
        for item in doc.descendants().filter(|node| {
            node.is_element() && node.tag_name().name().eq_ignore_ascii_case("response")
        }) {
            let href = item
                .descendants()
                .find(|node| node.is_element() && node.tag_name().name().eq_ignore_ascii_case("href"))
                .and_then(|node| node.text())
                .map(str::trim)
                .unwrap_or("");
            let size = item
                .descendants()
                .find(|node| {
                    node.is_element()
                        && node
                            .tag_name()
                            .name()
                            .eq_ignore_ascii_case("getcontentlength")
                })
                .and_then(|node| node.text())
                .and_then(|text| text.trim().parse::<u64>().ok());
            let Some(size) = size else {
                continue;
            };
            let path = href.split('?').next().unwrap_or(href).trim_end_matches('/');
            let last = path.rsplit('/').next().unwrap_or("");
            let name = percent_decode_str(last).decode_utf8_lossy().to_string();
            let Some((timestamp, suffix)) = parse_owned_archive_name(&name, device) else {
                continue;
            };
            archives.push(OwnedArchive {
                name,
                size,
                timestamp,
                suffix,
            });
        }
        archives.sort_by(|a, b| {
            a.timestamp
                .cmp(&b.timestamp)
                .then_with(|| a.suffix.cmp(&b.suffix))
        });
        Ok(archives)
    }

    pub fn delete_file(&self, file_name: &str) -> AppResult<()> {
        let url = self.file_url(file_name)?;
        self.delete_url(&url)
    }
}

pub fn remote_retention(
    client: &WebDavClient,
    device: &str,
    policy: &RetentionPolicy,
    protected_name: Option<&str>,
) -> AppResult<RetentionOutcome> {
    if policy.max_count.is_none() && policy.max_total_bytes.is_none() {
        return Ok(RetentionOutcome::default());
    }
    let mut candidates = client.list_owned_archives(device)?;
    let before_count = candidates.len();
    let before_bytes: u64 = candidates.iter().map(|archive| archive.size).sum();
    let mut outcome = RetentionOutcome {
        before_count,
        before_bytes,
        remaining_count: before_count,
        remaining_bytes: before_bytes,
        ..Default::default()
    };
    if candidates.is_empty() {
        return Ok(outcome);
    }
    let protected = protected_name
        .filter(|name| candidates.iter().any(|archive| archive.name == *name))
        .map(str::to_string)
        .unwrap_or_else(|| candidates.last().unwrap().name.clone());
    let protected_size = candidates
        .iter()
        .find(|archive| archive.name == protected)
        .map(|archive| archive.size)
        .unwrap_or(0);
    let mut total_count = before_count;
    let mut total_bytes = before_bytes;
    let mut failed: HashSet<String> = HashSet::new();
    let over_limit = |count: usize, bytes: u64| {
        policy
            .max_count
            .map(|limit| count > limit as usize)
            .unwrap_or(false)
            || policy
                .max_total_bytes
                .map(|limit| bytes > limit)
                .unwrap_or(false)
    };
    while over_limit(total_count, total_bytes) {
        let position = candidates
            .iter()
            .position(|archive| archive.name != protected && !failed.contains(&archive.name));
        let Some(position) = position else {
            break;
        };
        let archive = &candidates[position];
        match client.delete_file(&archive.name) {
            Ok(()) => {
                outcome.deleted.push(DeletedArchive {
                    name: archive.name.clone(),
                    size_bytes: archive.size,
                });
                total_count = total_count.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(archive.size);
                candidates.remove(position);
            }
            Err(error) => {
                outcome.delete_failures = true;
                outcome
                    .warnings
                    .push(format!("无法删除远程旧归档 {}：{}", archive.name, error.message));
                failed.insert(archive.name.clone());
            }
        }
    }
    if let Some(limit) = policy.max_total_bytes {
        if protected_size > limit {
            outcome.warnings.push(format!(
                "最新远程快照 {protected} 大小为 {protected_size} 字节，超过总大小上限 {limit} 字节；已保留最新一份并发出警告。"
            ));
        }
    }
    outcome.remaining_count = total_count;
    outcome.remaining_bytes = total_bytes;
    Ok(outcome)
}

pub fn test_connection(
    settings: &WebDavSettings,
    password: &str,
    allow_insecure_loopback: bool,
) -> WebDavTestReport {
    let started = Instant::now();
    let client = match WebDavClient::new(settings, password, allow_insecure_loopback) {
        Ok(client) => client,
        Err(error) => {
            return WebDavTestReport {
                ok: false,
                message: error.message,
                remote_directory_created: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    };
    let mut created = false;
    match client.ensure_collection() {
        Ok(value) => created = value,
        Err(error) => {
            return WebDavTestReport {
                ok: false,
                message: error.message,
                remote_directory_created: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    }
    let probe_name = format!(
        "ai-usage-backup-connection-probe-{}.txt",
        uuid::Uuid::new_v4().simple()
    );
    let probe_url = match client.file_url(&probe_name) {
        Ok(url) => url,
        Err(error) => {
            return WebDavTestReport {
                ok: false,
                message: error.message,
                remote_directory_created: created,
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    };
    let probe_bytes = b"ai-usage-backup connection probe\n".to_vec();
    let outcome = (|| -> AppResult<()> {
        client.put_bytes(&probe_url, probe_bytes.clone(), "text/plain; charset=utf-8")?;
        let response = client.send(Method::GET, &probe_url, &[], None)?;
        let response = check_status("GET", &probe_url, response, &[200])?;
        let body = response
            .text()
            .map_err(|e| AppError::new("webdav_error", format!("读取连接测试探针失败：{e}")))?;
        if body.as_bytes() != probe_bytes.as_slice() {
            return Err(AppError::new("webdav_error", "连接测试探针回读内容不一致"));
        }
        client.delete_url(&probe_url)?;
        Ok(())
    })();
    match outcome {
        Ok(()) => WebDavTestReport {
            ok: true,
            message: "连接成功，远程目录可写，上传与回读校验通过。".to_string(),
            remote_directory_created: created,
            elapsed_ms: started.elapsed().as_millis() as u64,
        },
        Err(error) => {
            let _ = client.delete_url(&probe_url);
            WebDavTestReport {
                ok: false,
                message: error.message,
                remote_directory_created: created,
                elapsed_ms: started.elapsed().as_millis() as u64,
            }
        }
    }
}
