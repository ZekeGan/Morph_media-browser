// Localized strings for native dialogs, notices and filters (src/shared/native-messages.ts), plus completionNotice
// (src/shared/notifications.ts).
use serde_json::{json, Value};

use crate::host::words;

pub fn text<'a>(source: &'a str, locale: &str) -> &'a str {
    if locale == "zh-TW" {
        return source;
    }
    match (source, locale) {
        ("選擇備份位置", "ja") => "バックアップの保存先を選択",
        ("選擇備份位置", "zh-CN") => "选择备份位置",
        ("選擇備份位置", "en") => "Choose where to save the backup",
        ("選擇備份位置", "es") => "Elige dónde guardar la copia",

        ("選擇備份資料夾", "ja") => "バックアップフォルダーを選択",
        ("選擇備份資料夾", "zh-CN") => "选择备份文件夹",
        ("選擇備份資料夾", "en") => "Choose a backup folder",
        ("選擇備份資料夾", "es") => "Elige una carpeta de copia",

        ("選擇要放入資料的根資料夾", "ja") => "データを入れるルートフォルダーを選択",
        ("選擇要放入資料的根資料夾", "zh-CN") => "选择要放入数据的根文件夹",
        ("選擇要放入資料的根資料夾", "en") => "Choose the root folder to import into",
        ("選擇要放入資料的根資料夾", "es") => "Elige la carpeta raíz donde importar",

        ("部分資料清理失敗：", "ja") => "一部のデータを消去できませんでした：",
        ("部分資料清理失敗：", "zh-CN") => "部分数据清理失败：",
        ("部分資料清理失敗：", "en") => "Some data could not be cleared:",
        ("部分資料清理失敗：", "es") => "No se pudieron borrar algunos datos:",

        ("操作仍在進行", "ja") => "処理が進行中です",
        ("操作仍在進行", "zh-CN") => "操作仍在进行",
        ("操作仍在進行", "en") => "Operation in progress",
        ("操作仍在進行", "es") => "Operación en curso",

        ("請等候目前的操作完成，再關閉程式。", "ja") => "現在の処理が終わってから閉じてください。",
        ("請等候目前的操作完成，再關閉程式。", "zh-CN") => "请等候当前操作完成，再关闭程序。",
        ("請等候目前的操作完成，再關閉程式。", "en") => {
            "Wait for the current operation to finish, then close the app."
        }
        ("請等候目前的操作完成，再關閉程式。", "es") => {
            "Espera a que termine la operación en curso y luego cierra la aplicación."
        }

        ("繼續等待", "ja") => "待機を続ける",
        ("繼續等待", "zh-CN") => "继续等待",
        ("繼續等待", "en") => "Keep waiting",
        ("繼續等待", "es") => "Seguir esperando",

        ("要放棄尚未保存的變更嗎？", "ja") => "未保存の変更を破棄しますか？",
        ("要放棄尚未保存的變更嗎？", "zh-CN") => "要放弃未保存的更改吗？",
        ("要放棄尚未保存的變更嗎？", "en") => "Discard unsaved changes?",
        ("要放棄尚未保存的變更嗎？", "es") => "¿Descartar los cambios sin guardar?",

        ("返回可繼續編輯；放棄後會關閉或重新載入畫面。", "ja") => {
            "戻ると編集を続けられます。破棄すると画面を閉じるか再読み込みします。"
        }
        ("返回可繼續編輯；放棄後會關閉或重新載入畫面。", "zh-CN") => {
            "返回可继续编辑；放弃后会关闭或重新加载界面。"
        }
        ("返回可繼續編輯；放棄後會關閉或重新載入畫面。", "en") => {
            "Go back to keep editing, or discard to close or reload the window."
        }
        ("返回可繼續編輯；放棄後會關閉或重新載入畫面。", "es") => {
            "Vuelve para seguir editando o descarta para cerrar o recargar la ventana."
        }

        ("返回編輯", "ja") => "編集に戻る",
        ("返回編輯", "zh-CN") => "返回编辑",
        ("返回編輯", "en") => "Keep editing",
        ("返回編輯", "es") => "Seguir editando",

        ("放棄變更", "ja") => "変更を破棄",
        ("放棄變更", "zh-CN") => "放弃更改",
        ("放棄變更", "en") => "Discard changes",
        ("放棄變更", "es") => "Descartar cambios",

        ("圖片", "ja") => "画像",
        ("圖片", "zh-CN") => "图片",
        ("圖片", "en") => "Images",
        ("圖片", "es") => "Imágenes",

        ("程式", "ja") => "実行ファイル",
        ("程式", "zh-CN") => "程序",
        ("程式", "en") => "Applications",
        ("程式", "es") => "Aplicaciones",

        ("字幕", "ja") => "字幕",
        ("字幕", "zh-CN") => "字幕",
        ("字幕", "en") => "Subtitles",
        ("字幕", "es") => "Subtítulos",

        _ => source,
    }
}

pub fn fmt(template: &str, values: &[&str]) -> String {
    words(template, values).message
}

pub fn completion_notice(completed: usize, issues: usize, message: String) -> Value {
    let level = if issues == 0 {
        "success"
    } else if completed > 0 {
        "warning"
    } else {
        "error"
    };
    json!({ "level": level, "message": message })
}
