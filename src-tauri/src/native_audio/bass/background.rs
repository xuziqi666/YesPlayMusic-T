//! 仅控制线程推进队列。解码和设备回调只通知它复核当前槽位。

use super::{Action, Engine, Target, ENGINE, GENERATION};
use crate::local_music::{entry_to_json, get_entry, LocalTrackEntry};
use crate::settings::Settings;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot, Notify};

type Reply = oneshot::Sender<Result<Value, String>>;

enum Message {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek(f64),
    Volume(f32),
    Release(Reply),
}

struct Owner {
    token: String,
    sender: mpsc::UnboundedSender<Message>,
    ready: bool,
}

static OWNER: Mutex<Option<Owner>> = Mutex::new(None);
static SIGNAL: Notify = Notify::const_new();
// 前端仍负责混合队列时，曲尾通知不能消费原生会话的唤醒信号。
static TRACK_END: Notify = Notify::const_new();

pub(super) unsafe extern "system" fn ended(_: u32, _: u32, _: u32, _: usize) {
    TRACK_END.notify_waiters();
    wake();
}

pub(crate) async fn wait_for_end(ms: u64) {
    let delay = Duration::from_millis(ms.clamp(1, 3000));
    let _ = tokio::time::timeout(delay, TRACK_END.notified()).await;
}

pub(super) fn wake() {
    SIGNAL.notify_one();
}

pub(super) fn cancel() {
    OWNER.lock().unwrap_or_else(|e| e.into_inner()).take();
}

pub fn background_active() -> bool {
    OWNER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|owner| owner.ready)
}

pub fn background_command(action: &str, position: Option<f64>) -> bool {
    let message = match action {
        "play" => Message::Play,
        "pause" => Message::Pause,
        "toggle" => Message::Toggle,
        "next" => Message::Next,
        "previous" => Message::Previous,
        "increaseVolume" => Message::Volume(0.1),
        "decreaseVolume" => Message::Volume(-0.1),
        "seek" => match position.filter(|seconds| seconds.is_finite()) {
            Some(seconds) => Message::Seek(seconds),
            None => return false,
        },
        _ => return false,
    };
    OWNER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|owner| owner.ready && owner.sender.send(message).is_ok())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    token: String,
    id: u32,
    track: String,
    duration: f64,
    list: Vec<String>,
    index: usize,
    play_next: Vec<String>,
    reversed: bool,
    repeat: String,
    volume: f32,
    target: Target,
    normalization: String,
    preload: bool,
    gapless: bool,
    crossfade: f64,
    sleep: Sleep,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sleep {
    mode: String,
    action: String,
    end_at: u64,
}

impl Sleep {
    fn countdown(&self) -> Option<f64> {
        if self.mode != "countdown" {
            return None;
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Some(
            Duration::from_millis(self.end_at)
                .saturating_sub(now)
                .as_secs_f64(),
        )
    }
}

/// 插播不移动主列表锚点。随机顺序已由前端确定，连播中不重新洗牌。
#[derive(Clone, Copy)]
struct Cursor {
    index: usize,
    consumed: usize,
}

impl Plan {
    fn next<'a>(
        &'a self,
        current: &'a str,
        cursor: Cursor,
        automatic: bool,
        previous: bool,
    ) -> Option<(&'a str, Cursor)> {
        if automatic && self.repeat == "one" {
            return Some((current, cursor));
        }
        if !previous {
            if let Some(track) = self.play_next.get(cursor.consumed) {
                return Some((
                    track,
                    Cursor {
                        consumed: cursor.consumed + 1,
                        ..cursor
                    },
                ));
            }
        }
        let index = if previous != self.reversed {
            cursor
                .index
                .checked_sub(1)
                .or_else(|| (self.repeat == "on").then(|| self.list.len() - 1))?
        } else if cursor.index + 1 < self.list.len() {
            cursor.index + 1
        } else if self.repeat == "on" {
            0
        } else {
            return None;
        };
        Some((self.list.get(index)?, Cursor { index, ..cursor }))
    }

    fn gain_db(&self, track: &LocalTrackEntry) -> f32 {
        let db = match self.normalization.as_str() {
            "album" => track.replay_gain_album_db.or(track.replay_gain_track_db),
            "track" => track.replay_gain_track_db.or(track.replay_gain_album_db),
            _ => None,
        };
        db.unwrap_or_default().clamp(-14., 6.)
    }

    fn gain(&self, track: &LocalTrackEntry) -> f32 {
        self.volume.clamp(0., 1.) * 10_f32.powf(self.gain_db(track) / 20.)
    }
}

struct Song {
    id: u32,
    track: LocalTrackEntry,
    duration: f64,
    cursor: Cursor,
    queued: bool,
}

struct Session<'a> {
    engine: &'a Engine,
    generation: u32,
    plan: Plan,
    current: Song,
    standby: Option<Song>,
    outgoing: Option<(u32, Instant)>,
    position: f64,
    playing: bool,
    stalled: bool,
    sleep_fired: bool,
    warning: Option<String>,
}

impl<'a> Session<'a> {
    fn start(engine: &'a Engine, plan: Plan) -> Result<Self, String> {
        if plan.index >= plan.list.len()
            || !plan.track.starts_with("local:")
            || !plan
                .list
                .iter()
                .chain(&plan.play_next)
                .all(|id| id.starts_with("local:"))
        {
            return Err("需要前端参与音源解析".into());
        }
        let track = get_entry(&plan.track).ok_or("本地曲目未找到")?;
        let playback = engine.playback.lock().unwrap_or_else(|e| e.into_inner());
        let &handle = playback.streams.get(&plan.id).ok_or("播放槽位已失效")?;
        if unsafe { (engine.api.active)(handle) } != super::PLAYING {
            return Err("播放状态已改变".into());
        }
        drop(playback);
        let current = Song {
            id: plan.id,
            duration: plan.duration,
            track,
            cursor: Cursor {
                index: plan.index,
                consumed: 0,
            },
            queued: false,
        };
        Ok(Self {
            engine,
            generation: GENERATION.load(Ordering::Acquire),
            plan,
            current,
            standby: None,
            outgoing: None,
            position: 0.,
            playing: true,
            stalled: false,
            sleep_fired: false,
            warning: None,
        })
    }

    fn control(&self, action: Action) -> Result<Value, String> {
        self.engine.control(self.current.id, action)
    }

    fn unload(&self, id: u32) {
        let _ = self.engine.control(id, Action::Unload);
    }

    fn clear_standby(&mut self) {
        if let Some(next) = self.standby.take() {
            self.unload(next.id);
        }
    }

    fn clear_outgoing(&mut self) {
        if let Some((id, _)) = self.outgoing.take() {
            self.unload(id);
        }
    }

    fn prepare(&mut self, automatic: bool, previous: bool) -> Result<(), String> {
        if self.standby.is_some() {
            return Ok(());
        }
        let Some((id, cursor)) = self.plan.next(
            &self.current.track.id,
            self.current.cursor,
            automatic,
            previous,
        ) else {
            return Ok(());
        };
        let track = get_entry(id).ok_or("本地曲目不在曲库中")?;
        let opened = self.engine.open(id, self.generation)?;
        self.standby = Some(Song {
            id: opened["id"].as_u64().ok_or("无法打开预加载槽位")? as u32,
            duration: opened["duration"].as_f64().unwrap_or_default(),
            track,
            cursor,
            queued: false,
        });
        Ok(())
    }

    fn observe_output(&mut self, result: &Value) {
        if let Some(message) = result["warning"].as_str() {
            self.warning = Some(message.to_owned());
            if let Ok(target) = serde_json::from_value(result.clone()) {
                self.plan.target = target;
            }
        }
    }

    fn play(&mut self) -> Result<(), String> {
        let result = self.control(Action::Play {
            target: self.plan.target.clone(),
        })?;
        self.observe_output(&result);
        self.playing = true;
        Ok(())
    }

    fn pause(&mut self, reset: bool) -> Result<(), String> {
        self.clear_standby();
        self.clear_outgoing();
        self.control(Action::Pause)?;
        // 结束计时或中途暂停后，再次按播放键应恢复正常响度。
        self.control(Action::Gain {
            value: self.plan.gain(&self.current.track),
            ms: 0,
        })?;
        self.playing = false;
        self.stalled = false;
        if reset {
            self.control(Action::Seek { position: 0. })?;
            self.position = 0.;
        }
        Ok(())
    }

    fn advance(&mut self, fade_ms: u32) -> Result<(), String> {
        let Some(next) = self.standby.as_ref() else {
            return self.pause(true);
        };
        let gain = self.plan.gain(&next.track);
        if !next.queued {
            let initial = if fade_ms > 0 { 0. } else { gain };
            self.engine.control(
                next.id,
                Action::Gain {
                    value: initial,
                    ms: 0,
                },
            )?;
            let result = self.engine.control(
                next.id,
                Action::Play {
                    target: self.plan.target.clone(),
                },
            )?;
            self.observe_output(&result);
        }
        self.clear_outgoing();
        let next = self.standby.take().unwrap();
        if fade_ms > 0 {
            self.control(Action::Gain {
                value: 0.,
                ms: fade_ms,
            })?;
            self.outgoing = Some((
                self.current.id,
                Instant::now() + Duration::from_millis(fade_ms as u64),
            ));
            self.engine.control(
                next.id,
                Action::Gain {
                    value: gain,
                    ms: fade_ms,
                },
            )?;
        } else {
            self.unload(self.current.id);
        }
        self.current = next;
        self.playing = true;
        self.position = 0.;
        self.stalled = false;
        Ok(())
    }

    fn command(&mut self, message: Message) -> Result<(), String> {
        match message {
            Message::Toggle if self.playing => self.pause(false),
            Message::Toggle => self.play(),
            Message::Pause if self.playing => self.pause(false),
            Message::Play if !self.playing => self.play(),
            Message::Volume(delta) => {
                self.plan.volume = (self.plan.volume + delta).clamp(0., 1.);
                if let Some(next) = self.standby.as_ref().filter(|next| next.queued) {
                    self.engine.control(next.id, Action::Gain {
                        value: self.plan.gain(&next.track),
                        ms: 0,
                    })?;
                }
                // 调低或静音时应同时停止此前的淡出音轨。
                self.clear_outgoing();
                self.control(Action::Gain {
                    value: self.plan.gain(&self.current.track),
                    ms: 20,
                })?;
                Ok(())
            }
            Message::Seek(seconds) => {
                self.clear_standby();
                self.clear_outgoing();
                let position = seconds.clamp(0., self.current.duration);
                self.control(Action::Seek { position })?;
                self.position = position;
                Ok(())
            }
            Message::Next | Message::Previous => {
                self.clear_standby();
                let previous = matches!(message, Message::Previous);
                self.prepare(false, previous)?;
                if previous && self.standby.is_none() {
                    return Ok(());
                }
                self.advance(0)
            }
            _ => Ok(()),
        }
    }

    // 等待结束回调、设备变化或下一次定时动作。常规时钟校准最多每两秒一次。
    fn tick(&mut self) -> Result<Option<Duration>, String> {
        let countdown = self.plan.sleep.countdown();
        if countdown == Some(0.) {
            self.pause(false)?;
            self.sleep_fired = true;
            self.plan.sleep.mode = "off".into();
            return Ok(None);
        }
        if !self.playing {
            return Ok(countdown.map(Duration::from_secs_f64));
        }
        if self
            .outgoing
            .is_some_and(|(_, until)| Instant::now() >= until)
        {
            self.clear_outgoing();
        }
        let status = self.control(Action::Status)?;
        self.observe_output(&status);
        self.stalled = status["stalled"] == true;
        if let Some(position) = status["position"].as_f64() {
            self.position = position;
        }
        let after_track = self.plan.sleep.mode == "afterTrack";
        if status["ended"] == true {
            if after_track {
                self.pause(true)?;
                self.sleep_fired = true;
                self.plan.sleep.mode = "off".into();
                return Ok(None);
            }
            self.prepare(true, false)?;
            self.advance(0)?;
            return Ok(self.playing.then_some(Duration::ZERO));
        }
        if let Some(ms) = status["drainMs"].as_u64() {
            return Ok(Some(Duration::from_millis(ms)));
        }
        let remaining = (self.current.duration - self.position).max(0.);
        let mut wait = 2_f64;
        if let Some((_, until)) = self.outgoing {
            wait = wait.min(
                until
                    .saturating_duration_since(Instant::now())
                    .as_secs_f64(),
            );
        }
        if remaining > 0. && !self.stalled {
            wait = wait.min(remaining);
        }
        let sleep_left = if after_track && self.current.duration > 25. {
            Some(remaining)
        } else {
            countdown
        };
        if let Some(left) = sleep_left {
            wait = wait.min(left);
            if left <= 20. {
                let value = self.plan.gain(&self.current.track) * (left as f32 / 20.).max(0.03);
                self.control(Action::Gain { value, ms: 900 })?;
                wait = wait.min(1.);
            }
        }
        if !after_track && !self.stalled {
            if self.plan.preload && (self.position >= 8. || remaining <= 30.) {
                self.prepare(true, false)?;
            }
            if self.plan.gapless {
                if let Some(next) = &mut self.standby {
                    if !next.queued && remaining <= 2. {
                        let value = self.plan.gain(&next.track);
                        self.engine
                            .control(next.id, Action::Gain { value, ms: 0 })?;
                        next.queued = self
                            .engine
                            .control(
                                next.id,
                                Action::Queue {
                                    previous: self.current.id,
                                },
                            )
                            .is_ok();
                    } else if remaining > 2. {
                        wait = wait.min(remaining - 2.);
                    }
                }
            } else if self.plan.crossfade > 0.
                && self.plan.repeat != "one"
                && self.current.duration >= self.plan.crossfade + 5.
            {
                if remaining > self.plan.crossfade {
                    wait = wait.min(remaining - self.plan.crossfade);
                } else if remaining > 0.3 {
                    self.prepare(true, false)?;
                    if self.standby.is_some() {
                        self.advance((remaining * 1000.) as u32)?;
                        return Ok(Some(Duration::ZERO));
                    }
                }
            }
        }
        Ok(Some(Duration::from_secs_f64(wait.max(0.01))))
    }

    fn checkpoint(&self) -> Value {
        json!({
            "token": self.plan.token,
            "index": self.current.cursor.index,
            "consumed": self.current.cursor.consumed,
            "track": self.current.track.id,
            "progress": self.position,
            "volume": self.plan.volume,
        })
    }

    fn hand_back(&mut self) -> Value {
        let status = self.control(Action::Status).unwrap_or_default();
        self.observe_output(&status);
        if let Some(pos) = status["position"].as_f64() {
            self.position = pos;
        }
        let mut result = self.checkpoint();
        result["id"] = json!(self.current.id);
        result["duration"] = json!(self.current.duration);
        result["gainDb"] = json!(self.plan.gain_db(&self.current.track));
        result["playing"] = json!(self.playing);
        result["stalled"] = json!(self.stalled);
        result["currentTrack"] = entry_to_json(&self.current.track);
        result["sleepFired"] = json!(self.sleep_fired);
        result["warning"] = json!(self.warning);
        result["target"] = json!(self.plan.target);
        if let Some(next) = self.standby.take() {
            result["standby"] = json!({
                "id": next.id,
                "duration": next.duration,
                "gainDb": self.plan.gain_db(&next.track),
                "track": entry_to_json(&next.track),
                "queued": next.queued,
            });
        }
        if let Some((id, until)) = self.outgoing.take() {
            result["outgoing"] = json!({
                "id": id,
                "ms": until.saturating_duration_since(Instant::now()).as_millis(),
            });
        }
        result
    }

    fn publish(&self, app: &AppHandle, changed: bool) {
        let track = &self.current.track;
        let mut state = json!({
            "nativeBackground": true,
            "pendingTasks": self.plan.sleep.mode == "countdown",
            "playing": self.playing,
            "loading": self.stalled,
            "progress": self.position,
        });
        if changed {
            let mut summary = entry_to_json(track);
            summary
                .as_object_mut()
                .unwrap()
                .retain(|key, _| matches!(key.as_str(), "id" | "name" | "dt" | "ar" | "al"));
            state["currentTrack"] = summary;
            crate::tray::set_tooltip(&format!(
                "{} · {} - {}",
                track.title, track.artist, crate::APP_NAME
            ));
            crate::tray::set_playing(app, self.playing);
        }
        tauri::async_runtime::block_on(crate::ipc::update_player_state(app.clone(), state));
    }
}

async fn wait(
    receiver: &mut mpsc::UnboundedReceiver<Message>,
    delay: Option<Duration>,
) -> Option<Message> {
    let timer = async {
        if let Some(duration) = delay {
            tokio::time::sleep(duration).await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        biased;
        message = receiver.recv() => message,
        _ = SIGNAL.notified() => None,
        _ = timer => None,
    }
}

fn run(
    app: AppHandle,
    mut session: Session<'static>,
    mut receiver: mpsc::UnboundedReceiver<Message>,
) {
    let mut last = None;
    let mut saved = Instant::now();
    let mut message = None;
    let mut failed = false;
    while session.generation == GENERATION.load(Ordering::Acquire) {
        if let Some(Message::Release(reply)) = message {
            // BASSmix 可能在消息排队期间已经开始下一首，交回的是实际输出的槽位。
            if !failed && session.playing {
                let _ = session.tick();
            }
            let result = session.hand_back();
            let mut owner = OWNER.lock().unwrap_or_else(|e| e.into_inner());
            if owner
                .as_ref()
                .is_some_and(|o| o.token == session.plan.token)
            {
                owner.take();
            }
            let _ = reply.send(Ok(result));
            break;
        }
        let volume_changed = matches!(message, Some(Message::Volume(_)));
        let step = match message {
            Some(command) => session.command(command).and_then(|_| session.tick()),
            None => session.tick(),
        };
        let delay = match step {
            Ok(delay) => delay,
            Err(reason) => {
                failed = true;
                session.warning = Some(reason);
                let token = session.plan.token.clone();
                crate::dispatch_after_resume(&app, move |app| {
                    let _ = app.emit_to("main", "native-background-release", &token);
                });
                // 接管的曲目与预加载槽位继续归本会话所有，直到 JS 明确取走快照。
                message = tauri::async_runtime::block_on(receiver.recv());
                if message.is_none() {
                    break;
                }
                continue;
            }
        };
        if session.generation != GENERATION.load(Ordering::Acquire) {
            break;
        }
        let key = (session.current.id, session.playing, session.stalled);
        let changed = last != Some(key);
        if changed || saved.elapsed() >= Duration::from_secs(10) || volume_changed {
            app.state::<Settings>()
                .set_root("nativePlayback", session.checkpoint());
            saved = Instant::now();
        }
        session.publish(&app, changed);
        last = Some(key);
        if session.sleep_fired && session.plan.sleep.action == "exit" {
            app.exit(0);
            break;
        }
        message = tauri::async_runtime::block_on(wait(&mut receiver, delay));
    }
}

pub(crate) async fn request(app: &AppHandle, request: Value) -> Result<Value, String> {
    let token = request["token"].as_str().ok_or("缺少会话标识")?.to_owned();
    match request["op"].as_str() {
        Some("recover") => {
            if OWNER
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .is_some_and(|owner| owner.token == token)
            {
                return Ok(json!({"active": true}));
            }
            let saved = app.state::<Settings>().get_root("nativePlayback");
            Ok(saved
                .filter(|value| value["token"] == token)
                .unwrap_or_default())
        }
        Some("takeover") => {
            let plan: Plan = serde_json::from_value(request).map_err(|e| e.to_string())?;
            let engine = ENGINE
                .get()
                .and_then(|value| value.as_ref().ok())
                .ok_or("原生设备未初始化")?;
            let mut owner = OWNER.lock().unwrap_or_else(|e| e.into_inner());
            if owner.is_some() {
                return Err("已有原生播放会话".into());
            }
            let session = Session::start(engine, plan)?;
            let (sender, receiver) = mpsc::unbounded_channel();
            let main = app.clone();
            std::thread::Builder::new()
                .name("local-playback".into())
                .spawn(move || run(main, session, receiver))
                .map_err(|e| e.to_string())?;
            *owner = Some(Owner {
                token,
                sender,
                ready: true,
            });
            drop(owner);
            // 第一次隐藏时可能还在等待音源，交接成功后重新检查这次挂起条件。
            crate::schedule_tray_suspend(app);
            Ok(Value::Bool(true))
        }
        Some("release") => {
            let (reply, result) = oneshot::channel();
            {
                let mut owner = OWNER.lock().unwrap_or_else(|e| e.into_inner());
                let active = owner
                    .as_mut()
                    .filter(|o| o.token == token)
                    .ok_or("播放会话已结束")?;
                active.ready = false;
                active
                    .sender
                    .send(Message::Release(reply))
                    .map_err(|_| "播放器已关闭")?;
            }
            result.await.map_err(|_| "播放器已关闭")?
        }
        _ => Err("未知播放命令".into()),
    }
}

#[cfg(test)]
pub(super) fn verify_playlist(engine: &Engine) {
    use super::tests::{render, write_wav};
    let mut list = Vec::new();
    let mut files = Vec::new();
    for index in 1..=21 {
        let id = format!("local:test{index}");
        let path = write_wav(index + 100, index as i16 * 512);
        crate::local_music::insert_test_track(LocalTrackEntry {
            id: id.clone(),
            path: path.clone(),
            title: format!("Track {index}"),
            artist: String::new(),
            album: String::new(),
            duration_ms: 100,
            bitrate: 1536,
            ext: "wav".into(),
            has_cover: false,
            size: 0,
            mtime_secs: 0,
            replay_gain_track_db: None,
            replay_gain_album_db: None,
        });
        files.push(path);
        list.push(id);
    }
    let opened = engine
        .open(&list[0], GENERATION.load(Ordering::Acquire))
        .unwrap();
    let first = opened["id"].as_u64().unwrap() as u32;
    engine
        .control(
            first,
            Action::Play {
                target: Target::default(),
            },
        )
        .unwrap();
    let plan: Plan = serde_json::from_value(json!({
        "token": "local-21", "id": first, "track": list[0], "duration": 0.1,
        "list": list, "index": 0, "playNext": [], "reversed": false,
        "repeat": "off", "volume": 1, "target": {}, "normalization": "off",
        "preload": true, "gapless": true, "crossfade": 0,
        "sleep": { "mode": "off", "endAt": 0, "action": "pause" },
    }))
    .unwrap();
    let mut session = Session::start(engine, plan).unwrap();
    let mut lead = 0;
    for index in 0..20 {
        session.tick().unwrap();
        assert_eq!(session.current.cursor.index, index);
        assert!(session.standby.as_ref().unwrap().queued);
        let boundary = 4800 - lead;
        let pcm = render(engine, boundary + 120);
        let level = (index + 1) as f32 / 64.;
        assert!(pcm[..boundary * 2].iter().all(|&s| s == level));
        assert!(pcm[boundary * 2..].iter().all(|&s| s == level + 1. / 64.));
        session.tick().unwrap();
        assert_eq!(session.current.cursor.index, index + 1);
        assert_eq!(engine.playback.lock().unwrap().streams.len(), 1);
        lead = 120;
    }
    session.command(Message::Previous).unwrap();
    assert_eq!(session.current.cursor.index, 19);
    session.command(Message::Volume(-0.1)).unwrap();
    assert_eq!(session.plan.volume, 0.9);
    session.command(Message::Volume(0.2)).unwrap();
    assert_eq!(session.plan.volume, 1.0);
    session.command(Message::Pause).unwrap();
    session.command(Message::Seek(0.05)).unwrap();
    assert!(session.tick().unwrap().is_none());
    session.command(Message::Play).unwrap();
    session.plan.sleep.mode = "countdown".into();
    assert!(session.tick().unwrap().is_none());
    assert!(session.sleep_fired && !session.playing);
    let snapshot = session.hand_back();
    assert_eq!(snapshot["currentTrack"]["id"], list[19]);
    assert_eq!(snapshot["progress"], 0.05);
    session.control(Action::Unload).unwrap();
    assert!(engine.playback.lock().unwrap().streams.is_empty());
    for path in files {
        std::fs::remove_file(path).unwrap();
    }
}
