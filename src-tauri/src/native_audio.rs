//! Windows x64 播放器。前端仅持有槽位编号，文件访问复用曲库索引和同源音频代理。

#[cfg(all(windows, target_arch = "x86_64"))]
mod bass;
#[cfg(all(windows, target_arch = "x86_64"))]
mod eq;

#[cfg(all(windows, target_arch = "x86_64"))]
pub use bass::{reset, shutdown};

#[cfg(all(windows, target_arch = "x86_64"))]
pub use bass::background::{background_active, background_command};

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn background_active() -> bool {
    false
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn background_command(_action: &str, _position: Option<f64>) -> bool {
    false
}

#[tauri::command]
pub async fn native_audio(
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("仅主窗口可控制播放".into());
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        use tauri::Manager;
        if request["op"] == "waitForEnd" {
            let ms = request["ms"].as_u64().ok_or("缺少曲尾等待时间")?;
            bass::background::wait_for_end(ms).await;
            return Ok(serde_json::Value::Null);
        }
        if matches!(
            request.get("op").and_then(serde_json::Value::as_str),
            Some("takeover" | "release" | "recover")
        ) {
            return bass::background::request(window.app_handle(), request).await;
        }
        let command = serde_json::from_value(request).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || bass::execute(command))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = request;
        Err("当前平台使用系统音频播放器".into())
    }
}
