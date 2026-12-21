use super::*;
use std::fs;

const FRAMES: usize = 4800;

// Stereo 16-bit PCM with a constant level, so even a single silent frame at
// the join, an unwanted fade, or simultaneous playback is observable.
pub(super) fn write_wav(id: u32, level: i16) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("ypm-{}-{id}.wav", std::process::id()));
    let size = (FRAMES * 4) as u32;
    let mut wav = b"RIFF".to_vec();
    wav.extend((size + 36).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 4).to_le_bytes());
    wav.extend(b"\x04\0\x10\0data");
    wav.extend(size.to_le_bytes());
    wav.extend(level.to_le_bytes().repeat(FRAMES * 2));
    fs::write(&path, wav).unwrap();
    path
}

fn open_wav(engine: &Engine, id: u32, level: i16) {
    let path = write_wav(id, level);
    let handle = engine.file(&path);
    assert_ne!(handle, 0, "{}", engine.api.failure("open WAV"));
    engine.playback.lock().unwrap().streams.insert(id, handle);
    fs::remove_file(path).unwrap();
}

pub(super) fn render(engine: &Engine, frames: usize) -> Vec<f32> {
    type Read = unsafe extern "system" fn(u32, *mut c_void, u32) -> u32;
    let mut pcm = vec![0_f32; frames * 2];
    let bytes = std::mem::size_of_val(pcm.as_slice()) as u32;
    unsafe {
        let read = engine
            .api
            ._bass
            .get::<Read>(b"BASS_ChannelGetData")
            .unwrap();
        let got = read(engine.mixer, pcm.as_mut_ptr().cast(), bytes);
        assert_eq!(got, bytes, "{}", engine.api.failure("read mixer"));
    }
    pcm
}

#[test]
fn native_mixer_transport_and_gapless_handoff() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("native/x64");
    let engine = Engine::new(&dir, true).unwrap();
    let send = |id, action| engine.control(id, action).unwrap();
    open_wav(&engine, 1, 4096);
    open_wav(&engine, 2, 8192);
    let play = || Action::Play {
        target: Target::default(),
    };
    send(1, play());
    send(2, Action::Queue { previous: 1 });
    assert!(render(&engine, 120).iter().all(|&s| s == 0.125));
    send(2, Action::CancelQueue);
    send(1, Action::Seek { position: 0.05 });
    send(1, Action::Pause);
    let paused = send(1, Action::Status);
    assert_eq!(paused["position"], 0.05);
    assert_eq!(paused["ended"], false);
    assert!(!engine.playback.lock().unwrap().has_audio(&engine.api));
    send(2, play());
    assert!(render(&engine, 120).iter().all(|&s| s == 0.25));
    assert_eq!(send(1, Action::Status), paused);
    send(1, play());
    assert!(render(&engine, 120).iter().all(|&s| s == 0.375));

    send(2, Action::CancelQueue);
    send(1, Action::Seek { position: 0.0 });
    send(2, Action::Queue { previous: 1 });
    let pcm = render(&engine, FRAMES + 120);
    assert!(pcm[..FRAMES * 2].iter().all(|&s| s == 0.125));
    assert!(pcm[FRAMES * 2..].iter().all(|&s| s == 0.25));
    assert_eq!(send(1, Action::Status)["ended"], true);
    assert_eq!(send(2, Action::Status)["ended"], false);
    send(1, Action::Unload);
    send(2, Action::Unload);

    // 上一首在最后一帧交付后释放。下一首要等设备再次拉取才开始解码。
    open_wav(&engine, 3, 4096);
    open_wav(&engine, 4, 8192);
    send(3, play());
    send(4, Action::Queue { previous: 3 });
    assert!(render(&engine, FRAMES).iter().all(|&s| s == 0.125));
    send(3, Action::Unload);
    {
        let playback = engine.playback.lock().unwrap();
        assert_eq!(unsafe { (engine.api.active)(playback.streams[&4]) }, QUEUED);
        assert!(playback.has_audio(&engine.api));
    }
    assert!(render(&engine, 120).iter().all(|&s| s == 0.25));
    send(4, Action::Unload);
    // BASS 的解码设备是进程全局的。复用这个设备，避免并发初始化。
    background::verify_playlist(&engine);
    unsafe { (engine.api.free)() };
}
