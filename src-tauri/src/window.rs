// The app's one window: how it is made, what its page may do, and how it closes.
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::native;
#[cfg(windows)]
use crate::sleep;

const ADAPTER: &str = include_str!("../adapter.js");

// A close the page has not answered within this time closes anyway (a page that hangs must not keep the window).
const CLOSE_ANSWER: Duration = Duration::from_secs(10);

#[derive(Default)]
pub(crate) struct Closing {
    pub(crate) allowed: bool,
    pub(crate) asked: Option<Instant>,
}

/// Where the page finds its files: the media server's token and ports.
pub(crate) struct MediaAddress {
    pub(crate) token: String,
    pub(crate) media_port: u16,
    pub(crate) decode_port: u16,
    pub(crate) view_port: u16,
}

pub(crate) fn open(
    app: &tauri::App,
    test_data: Option<&str>,
    dev: Option<tauri::Url>,
    media: MediaAddress,
) -> tauri::Result<()> {
    let MediaAddress { token: media_token, media_port, decode_port, view_port } = media;
    // WebView2 runs this in frames too; a frame must not see the media token.
    let script = format!(
        "if(window.top===window)window.__MORPH_HOST__={{mediaToken:'{media_token}',mediaPort:{media_port},decodePort:{decode_port},viewPort:{view_port},test:{test}}};\n{ADAPTER}",
        test = test_data.is_some()
    );
    let dev_for_drops = dev.clone();
    let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("M:orph")
        .inner_size(1280.0, 850.0)
        .min_inner_size(760.0, 580.0)
        .decorations(false)
        .background_color(tauri::window::Color(0x20, 0x21, 0x24, 0xff))
        // HTML drag and drop stays the page's (cards, subtitles); Tauri's own file drop would take it over.
        .disable_drag_drop_handler()
        // No reload, print or find keys, no form autofill, no permissions.
        .browser_accelerator_keys(false)
        .general_autofill_enabled(false)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .initialization_script(&script)
        .on_navigation(move |url| trusted_page(url, dev.as_ref()))
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(dir) = test_data {
        // UI tests: the WebView2 profile stays inside the test's folder, or where the test says.
        let profile = std::env::var_os("MEDIA_VIEWER_TEST_WEBVIEW").map(PathBuf::from);
        window = window.data_directory(profile.unwrap_or_else(|| PathBuf::from(dir).join("webview")));
    }
    let quiet = quiet_test();
    if quiet {
        window = window.visible(false).focused(false).focusable(false).skip_taskbar(true);
    }
    // wry's own defaults, which these arguments replace, and one more (R-707): WebView2 would take the media keys for
    // itself, and media_panel.rs answers them.
    let mut args = String::from(
        "--autoplay-policy=no-user-gesture-required \
         --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling",
    );
    if test_data.is_some() {
        if quiet {
            // No pausing of a window nobody can see.
            args += ",CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows \
                     --disable-renderer-backgrounding";
        }
        // For Playwright. WebView2's own environment variable does nothing on GitHub's runners.
        if let Some(port) = std::env::var("MEDIA_VIEWER_TEST_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
            args += &format!(" --remote-debugging-port={port}");
        }
    }
    let window = window.additional_browser_args(&args).build()?;
    #[cfg(windows)]
    if quiet {
        show_quietly(&window)?;
    }
    #[cfg(windows)]
    {
        listen_for_drops(&window, dev_for_drops);
        keep_frames_local(&window, media_port, media_token);
        reload_after_crash(&window);
    }
    Ok(())
}

pub(crate) fn on_event(window: &tauri::Window, event: &WindowEvent) {
    #[cfg(windows)]
    if let WindowEvent::Resized(_) = event {
        sleep::window_resized(window);
    }
    if let WindowEvent::Destroyed = event {
        native::clear_page_decode();
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        let closing = window.state::<Mutex<Closing>>();
        let mut closing = closing.lock().unwrap_or_else(|e| e.into_inner());
        if closing.allowed {
            closing.allowed = false;
            return;
        }
        if closing.asked.is_some_and(|asked| asked.elapsed() > CLOSE_ANSWER) {
            return;
        }
        api.prevent_close();
        closing.asked.get_or_insert_with(Instant::now);
        if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
            // A minimized window may be asleep, and its page has to answer.
            #[cfg(windows)]
            sleep::wake(&webview);
            let _ = webview.eval("window.__MORPH_CLOSE_REQUESTED__?.()");
        }
    }
}

pub(crate) fn verify_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("forbidden".into());
    }
    let dev = window.app_handle().config().build.dev_url.clone().filter(|_| cfg!(debug_assertions));
    let url = window.url().map_err(|_| "forbidden".to_string())?;
    if !trusted_page(&url, dev.as_ref()) {
        return Err("forbidden".into());
    }
    Ok(())
}

fn trusted_page(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    match dev {
        Some(dev) => url.origin() == dev.origin(),
        None => url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none(),
    }
}

/// Dropped files: the page posts `morph-drop:<id>` with the File; WebView2 hands its path directly to Rust.
/// The page never sees or names a path.
#[cfg(windows)]
fn listen_for_drops(window: &tauri::WebviewWindow, dev: Option<tauri::Url>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut source = PWSTR::null();
            if args.Source(&mut source).is_err() {
                return Ok(());
            }
            let source = take_pwstr(source);
            let Ok(source_url) = tauri::Url::parse(&source) else { return Ok(()) };
            if !trusted_page(&source_url, dev.as_ref()) {
                return Ok(());
            }
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_err() {
                return Ok(());
            }
            let message = take_pwstr(message);
            let Some(id) = message.strip_prefix("morph-drop:") else { return Ok(()) };
            if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Ok(());
            }
            let mut path = String::new();
            if let Ok(args) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                if let Ok(objects) = args.AdditionalObjects() {
                    let mut count = 0u32;
                    let _ = objects.Count(&mut count);
                    if count > 0 {
                        if let Ok(file) = objects.GetValueAtIndex(0).and_then(|o| o.cast::<ICoreWebView2File>()) {
                            let mut value = PWSTR::null();
                            if file.Path(&mut value).is_ok() {
                                path = take_pwstr(value);
                            }
                        }
                    }
                }
            }
            native::remember_drop(id.to_string(), path);
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

/// A frame (the PDF viewer) may show the app's own media and nothing else from the web, this computer or a file.
#[cfg(windows)]
fn keep_frames_local(window: &tauri::WebviewWindow, media_port: u16, media_token: String) {
    use webview2_com::{take_pwstr, NavigationStartingEventHandler};
    use windows::core::PWSTR;

    let media = format!("http://127.0.0.1:{media_port}/m/{media_token}/");
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            let scheme = uri.split(':').next().unwrap_or("").to_ascii_lowercase();
            let own = uri.starts_with(&media);
            if ["http", "https", "file", "ftp"].contains(&scheme.as_str()) && !own {
                args.SetCancel(true)?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_FrameNavigationStarting(&handler, &mut token);
    });
}

/// Where a UI test keeps the data of the window it opened.
pub fn test_data() -> Option<String> {
    std::env::var("MEDIA_VIEWER_TEST_DATA").ok().filter(|dir| !dir.is_empty())
}

/// UI tests run the real app next to whatever the person is doing : the window is
/// fully transparent, click-through, never activated, silent and not in the taskbar, and native.rs opens no dialog
/// or program. It is still a visible window to WebView2, so the page renders at its normal speed.
/// MEDIA_VIEWER_TEST_VISIBLE=1 or MEDIA_VIEWER_TEST_INTERACTIVE=1 shows a normal window.
pub fn quiet_test() -> bool {
    let set = |name: &str| std::env::var(name).is_ok_and(|value| value == "1");
    test_data().is_some() && !set("MEDIA_VIEWER_TEST_VISIBLE") && !set("MEDIA_VIEWER_TEST_INTERACTIVE")
}

#[cfg(windows)]
fn show_quietly(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{SetLayeredWindowAttributes, LWA_ALPHA};

    window.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_8>()) {
            let _ = core.SetIsMuted(true);
        }
    })?;
    // Through tao, so the window keeps these when it is maximized; this also makes it a layered window.
    window.set_ignore_cursor_events(true)?;
    unsafe {
        // Only a window that is certainly transparent is shown.
        SetLayeredWindowAttributes(window.hwnd()?, COLORREF(0), 0, LWA_ALPHA)
            .map_err(|e| tauri::Error::Anyhow(e.into()))?;
    }
    window.show()
}

/// A crashed page process would leave a blank window; reload it (the data on disk is untouched).
#[cfg(windows)]
fn reload_after_crash(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;

    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                sender.Reload()?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

/// WebView2 comes with Windows 11 and, through updates, with nearly every Windows 10; the installer fetches it when it
/// is missing, the portable version cannot.
#[cfg(windows)]
pub(crate) fn require_webview2() {
    use windows::core::{w, HSTRING};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};

    if tauri::webview_version().is_ok() {
        return;
    }
    if !quiet_test() {
        let text = HSTRING::from(
            "M:orph 需要 Microsoft Edge WebView2，這台電腦沒有安裝。\n\
             M:orph needs Microsoft Edge WebView2, which is not installed.\n\n\
             https://developer.microsoft.com/microsoft-edge/webview2/",
        );
        unsafe { MessageBoxW(None, &text, w!("M:orph"), MB_ICONERROR) };
    }
    std::process::exit(1);
}
