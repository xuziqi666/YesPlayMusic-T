//! QQ 音乐的公开曲目、歌词与匿名试听接口。

use crate::{net_guard, settings::Settings};
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use std::{collections::HashSet, time::Duration};
use tauri::State;
use url::Url;

const MUSICU: &str = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const SUGGEST: &str = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg";
const LYRICS: &str = "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg";
const MAX_TRACKS: usize = 60;

async fn client(settings: &Settings) -> Result<Client, String> {
    let proxy = settings.get_root("proxy");
    net_guard::shared_http_client(
        proxy.as_ref().and_then(Value::as_str),
        Duration::from_secs(5),
    )
    .await
}

async fn fetch(request: RequestBuilder) -> Result<Value, String> {
    let response = request
        .header("Referer", "https://y.qq.com/")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "无法连接 QQ 音乐，请稍后重试")?;
    let body = response
        .json::<Value>()
        .await
        .map_err(|_| "QQ 音乐返回的数据格式异常")?;
    if body["code"] != 0 {
        return Err("QQ 音乐暂时无法提供数据".into());
    }
    Ok(body)
}

fn valid_mid(mid: &str) -> bool {
    (1..=64).contains(&mid.len()) && mid.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn check_mid(mid: &str) -> Result<(), String> {
    if !valid_mid(mid) {
        return Err("无效的 QQ 音乐歌曲 ID".into());
    }
    Ok(())
}

fn details_request(mid: &str) -> Value {
    json!({
        "module": "music.pf_song_detail_svr",
        "method": "get_song_detail_yqq",
        "param": {"song_mid": mid, "song_id": 0}
    })
}

fn track(song: &Value) -> Option<Value> {
    let mid = song["mid"].as_str().filter(|s| valid_mid(s))?;
    let name = song["title"].as_str().or_else(|| song["name"].as_str())?;
    let artists: Vec<Value> = match &song["singer"] {
        Value::Array(entries) => entries
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .map(|name| json!({"name":name}))
            .collect(),
        Value::String(name) => vec![json!({"name":name})],
        _ => Vec::new(),
    };
    let cover = song["album"]["mid"]
        .as_str()
        .filter(|s| valid_mid(s))
        .map(|album| format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{album}.jpg"))
        .unwrap_or_default();
    // QQ 歌手、专辑编号与网易云的数字 ID 不共享命名空间。
    Some(json!({
        "id": format!("qq:{mid}"), "source": "qq", "qqMid": mid,
        "name": name, "ar": artists, "al": {
            "name": song["album"]["name"].as_str().unwrap_or_default(), "picUrl": cover
        },
        "dt": song["interval"].as_u64().unwrap_or_default().saturating_mul(1000),
        "playable": true
    }))
}

#[tauri::command]
pub async fn qq_track(settings: State<'_, Settings>, mid: String) -> Result<Option<Value>, String> {
    check_mid(&mid)?;
    let client = client(&settings).await?;
    let payload = json!({"comm": {"format": "json"}, "req_1": details_request(&mid)});
    let response = fetch(client.post(MUSICU).json(&payload)).await?;
    let info = &response["req_1"]["data"]["track_info"];
    Ok(track(info).filter(|song| song["qqMid"] == mid))
}

#[tauri::command]
pub async fn qq_search(
    settings: State<'_, Settings>,
    keyword: String,
    limit: usize,
    offset: usize,
) -> Result<Vec<Value>, String> {
    let term = keyword.trim();
    if term.is_empty() || limit == 0 || offset >= MAX_TRACKS {
        return Ok(Vec::new());
    }
    if term.chars().count() > 128 {
        return Err("请输入不超过 128 个字的搜索词".into());
    }
    let client = client(&settings).await?;
    let hits = fetch(
        client
            .get(SUGGEST)
            .query(&[("format", "json"), ("key", term)]),
    )
    .await?;
    let end = offset.saturating_add(limit).min(MAX_TRACKS);
    let suggestions: Vec<&Value> = hits["data"]["song"]["itemlist"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["mid"].as_str().is_some_and(valid_mid))
        .take(end.min(8))
        .collect();
    let singer = &hits["data"]["singer"]["itemlist"][0];
    let artist_mid = singer["mid"].as_str().filter(|s| valid_mid(s));
    if suggestions.is_empty() && artist_mid.is_none() {
        return Ok(Vec::new());
    }

    // 同一批请求中补齐联想结果的封面、专辑、时长和歌手热门曲目。
    let mut batch = json!({"comm": {"format": "json"}});
    for (index, item) in suggestions.iter().enumerate() {
        batch[format!("req_{index}")] = details_request(item["mid"].as_str().unwrap_or_default());
    }
    if let Some(mid) = artist_mid.filter(|_| suggestions.len() < end) {
        batch["singer"] = json!({
            "module": "music.web_singer_info_svr", "method": "get_singer_detail_info",
            "param": {"sort": 5, "singermid": mid, "sin": 0, "num": end}
        });
    }
    let details = match fetch(client.post(MUSICU).json(&batch)).await {
        Ok(body) => body,
        Err(error) if suggestions.is_empty() => return Err(error),
        Err(_) => Value::Null,
    };
    let matches = suggestions.iter().enumerate().filter_map(|(index, hit)| {
        let info = &details[format!("req_{index}")]["data"]["track_info"];
        track(info)
            .filter(|song| song["qqMid"] == hit["mid"])
            .or_else(|| track(hit))
    });
    let hot = details["singer"]["data"]["songlist"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(track);
    let mut seen = HashSet::new();
    Ok(matches
        .chain(hot)
        .filter(|song| seen.insert(song["id"].as_str().unwrap_or_default().to_owned()))
        .take(end)
        .skip(offset)
        .collect())
}

#[tauri::command]
pub async fn qq_lyrics(settings: State<'_, Settings>, mid: String) -> Result<Value, String> {
    check_mid(&mid)?;
    let client = client(&settings).await?;
    let data = fetch(client.get(LYRICS).query(&[
        ("songmid", mid.as_str()),
        ("format", "json"),
        ("nobase64", "1"),
    ]))
    .await?;
    Ok(json!({
        "lrc": {"lyric": data["lyric"].as_str().unwrap_or_default()},
        "tlyric": {"lyric": data["trans"].as_str().unwrap_or_default()},
        "romalrc": {"lyric": data["roma"].as_str().unwrap_or_default()}
    }))
}

fn audio_source(data: &Value, mid: &str) -> Option<Value> {
    let entry = data["midurlinfo"]
        .as_array()?
        .iter()
        .find(|item| item["songmid"] == mid && item["result"] == 0)?;
    let path = entry["purl"].as_str().filter(|s| !s.trim().is_empty())?;
    let url = data["sip"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .find_map(|origin| {
            let mut url = Url::parse(origin).ok()?.join(path).ok()?;
            let host = url.host_str()?;
            if !host.ends_with(".qq.com")
                || !matches!(url.scheme(), "http" | "https")
                || url.port().is_some()
            {
                return None;
            }
            url.set_scheme("https").ok()?;
            net_guard::validate_public_url(url.as_str()).ok()
        })?;
    let format = url.path().rsplit_once('.').map(|(_, ext)| ext);
    Some(json!({"url": url.as_str(), "format": format}))
}

#[tauri::command]
pub async fn qq_audio(settings: State<'_, Settings>, mid: String) -> Result<Option<Value>, String> {
    check_mid(&mid)?;
    let client = client(&settings).await?;
    let payload = json!({
        "comm": {"format": "json"},
        "req_1": {
            "module": "vkey.GetVkeyServer", "method": "CgiGetVkey",
            "param": {"songmid": [&mid], "songtype": [0], "platform": "20", "loginflag": 0, "guid": "0"}
        }
    });
    let response = fetch(client.post(MUSICU).json(&payload)).await?;
    Ok(audio_source(&response["req_1"]["data"], &mid))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn song_has_own_namespace_and_millisecond_duration() {
        let song = track(&json!({
            "mid":"Abc123", "title":"Example", "interval":213,
            "singer":[{"name":"Artist", "id":42}], "album":{"mid":"DEF456", "name":"Album"}
        }))
        .unwrap();
        assert_eq!(song["id"], "qq:Abc123");
        assert_eq!(song["dt"], 213000);
        assert_eq!(song["ar"][0]["name"], "Artist");
        assert!(song["ar"][0]["id"].is_null());
        assert!(track(&json!({"mid":"../track", "name":"Example"})).is_none());
    }

    #[test]
    fn plays_only_the_address_returned_for_the_requested_song() {
        let mut data = json!({
            "sip":["http://aqqmusic.tc.qq.com/"],
            "midurlinfo":[{"songmid":"Abc123", "result":0, "purl":"sample.mp3"}]
        });
        let source = audio_source(&data, "Abc123").unwrap();
        assert_eq!(source["url"], "https://aqqmusic.tc.qq.com/sample.mp3");
        assert_eq!(source["format"], "mp3");
        assert!(audio_source(&data, "XYZ987").is_none());
        data["midurlinfo"][0]["result"] = json!(104003);
        assert!(audio_source(&data, "Abc123").is_none());
        data["midurlinfo"][0]["result"] = json!(0);
        for invalid in ["", "https://example.org/song.mp3", "file:///song.mp3"] {
            data["midurlinfo"][0]["purl"] = json!(invalid);
            assert!(audio_source(&data, "Abc123").is_none());
        }
    }
}
