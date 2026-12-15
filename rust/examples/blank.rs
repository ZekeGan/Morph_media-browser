// R-631: an empty WebView2 window, to tell what the browser itself costs from what M:orph uses. Transparent and
// click-through like a UI test's window. Started by tests/support/measure.ts.
#[cfg(windows)]
fn main() {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{SetLayeredWindowAttributes, LWA_ALPHA};

    tauri::Builder::default()
        .setup(|app| {
            let page = WebviewUrl::External("about:blank".parse()?);
            let window = WebviewWindowBuilder::new(app, "blank", page)
                .inner_size(1280.0, 850.0)
                .decorations(false)
                .visible(false)
                .focused(false)
                .focusable(false)
                .skip_taskbar(true)
                .data_directory(std::env::var("MEDIA_VIEWER_TEST_DATA")?.into())
                .build()?;
            window.set_ignore_cursor_events(true)?;
            unsafe { SetLayeredWindowAttributes(window.hwnd()?, COLORREF(0), 0, LWA_ALPHA)? };
            window.show()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the blank window");
}

#[cfg(not(windows))]
fn main() {}
