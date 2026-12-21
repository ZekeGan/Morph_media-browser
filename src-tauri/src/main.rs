// The program itself; the app is in lib.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    morph_app_lib::run()
}
