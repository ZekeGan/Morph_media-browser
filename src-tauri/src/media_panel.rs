// R-707: what the playback queue plays, in Windows' own media panel (System Media Transport Controls), and the media
// keys of headphones and keyboards on their way back to the page. WebView2 gives Windows neither a title nor a cover,
// so its own handling of the keys is turned off (window.rs) and the app has the one session.
use std::error::Error;
use std::sync::Mutex;

use morph_core::error_log;
use morph_core::requests::{NowPlaying, PanelKind, PanelTrack};
use tauri::{Emitter, WebviewWindow};
use windows::core::{factory, Ref, HSTRING};
use windows::Foundation::TypedEventHandler;
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs,
};
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

use crate::sleep;
use crate::window::quiet_test;

// Opened when something plays for the first time; Windows has one for each window.
static PANEL: Mutex<Option<SystemMediaTransportControls>> = Mutex::new(None);

/// Shows what plays, or takes the app out of the panel when nothing does. Waits for Windows, so not on the main thread.
pub fn show(window: &WebviewWindow, playing: Option<NowPlaying>) -> Result<(), String> {
    // UI tests run beside whatever the person is listening to and must not take their media keys.
    if quiet_test() {
        return Ok(());
    }
    update(window, playing).map_err(|error| error.to_string())
}

fn update(window: &WebviewWindow, playing: Option<NowPlaying>) -> Result<(), Box<dyn Error>> {
    let mut panel = PANEL.lock().unwrap_or_else(|e| e.into_inner());
    let Some(playing) = playing else {
        if let Some(controls) = &*panel {
            let display = controls.DisplayUpdater()?;
            display.ClearAll()?;
            display.Update()?;
            controls.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
            controls.SetIsEnabled(false)?;
        }
        return Ok(());
    };
    let controls = match &*panel {
        Some(controls) => controls.clone(),
        None => panel.insert(open(window)?).clone(),
    };
    controls.SetIsPreviousEnabled(playing.previous)?;
    controls.SetIsNextEnabled(playing.next)?;
    controls.SetPlaybackStatus(if playing.paused {
        MediaPlaybackStatus::Paused
    } else {
        MediaPlaybackStatus::Playing
    })?;
    if let Some(track) = &playing.track {
        show_track(&controls, track)?;
    }
    controls.SetIsEnabled(true)?;
    Ok(())
}

fn open(window: &WebviewWindow) -> Result<SystemMediaTransportControls, Box<dyn Error>> {
    let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
    let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(window.hwnd()?)? };
    controls.SetIsPlayEnabled(true)?;
    controls.SetIsPauseEnabled(true)?;
    let window = window.clone();
    controls.ButtonPressed(&TypedEventHandler::new(
        move |_, pressed: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
            if let Some(key) = key_name(pressed.ok()?.Button()?) {
                sleep::wake_for_key(&window);
                let _ = window.emit_to("main", "media:key", key);
            }
            Ok(())
        },
    ))?;
    Ok(controls)
}

// The names the page knows them by (MediaKey in src/shared/workspace.ts).
fn key_name(button: SystemMediaTransportControlsButton) -> Option<&'static str> {
    match button {
        SystemMediaTransportControlsButton::Play => Some("play"),
        SystemMediaTransportControlsButton::Pause => Some("pause"),
        SystemMediaTransportControlsButton::Previous => Some("previous"),
        SystemMediaTransportControlsButton::Next => Some("next"),
        _ => None,
    }
}

fn show_track(controls: &SystemMediaTransportControls, track: &PanelTrack) -> windows::core::Result<()> {
    let display = controls.DisplayUpdater()?;
    display.ClearAll()?;
    let title = HSTRING::from(&*track.title);
    let artist = HSTRING::from(&*track.artist);
    let album = HSTRING::from(&*track.album);
    match track.kind {
        PanelKind::Audio => {
            display.SetType(MediaPlaybackType::Music)?;
            let music = display.MusicProperties()?;
            music.SetTitle(&title)?;
            music.SetArtist(&artist)?;
            music.SetAlbumTitle(&album)?;
        }
        PanelKind::Video => {
            display.SetType(MediaPlaybackType::Video)?;
            let video = display.VideoProperties()?;
            video.SetTitle(&title)?;
            video.SetSubtitle(&album)?;
        }
    }
    if let Some(cover) = &track.cover {
        // The title is worth showing without its picture.
        if let Err(error) = picture(cover.jpeg()).and_then(|picture| display.SetThumbnail(&picture)) {
            error_log::note("media panel cover", &error.to_string());
        }
    }
    display.Update()
}

fn picture(jpeg: &[u8]) -> windows::core::Result<RandomAccessStreamReference> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(jpeg)?;
    writer.StoreAsync()?.join()?;
    // Without this the stream would be closed together with the writer.
    writer.DetachStream()?;
    stream.Seek(0)?;
    RandomAccessStreamReference::CreateFromStream(&stream)
}
