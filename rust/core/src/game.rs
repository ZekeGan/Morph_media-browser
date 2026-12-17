// Which folders are games (or tools), from the names and kinds of the files inside: docs/specs/GAME_ENGINE_DETECTION.md.
// It only reads; nothing is run or unpacked.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::rc::Rc;

use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::folder::{self, ends, starts, Entry, Kind};
use crate::host::Failure;

// Exceeding them stops the search.
const MOST_FOLDERS: usize = 64;
const MOST_ENTRIES: usize = 12_000;
const DEEPEST: usize = 5;

/// Why a folder could not be judged.
pub enum Stop {
    /// Too many files: the user has to say what the folder is.
    Limit,
    Failed(Failure),
}

impl<T: Into<Failure>> From<T> for Stop {
    fn from(failure: T) -> Self {
        Stop::Failed(failure.into())
    }
}

type Found<T> = Result<T, Stop>;

#[derive(Default)]
pub struct Detection {
    engines: Vec<&'static str>,
    evidence: Vec<String>,
    // R-457: only program (tool) signs matched, no game rule; the user decides whether it is a game or a tool.
    tool: bool,
}

impl Detection {
    fn engine(&mut self, engine: &'static str, reason: &str) {
        if !self.engines.contains(&engine) {
            self.engines.push(engine);
        }
        self.candidate(reason);
    }

    // A reason to stop without an engine.
    fn candidate(&mut self, reason: &str) {
        self.evidence.push(reason.chars().take(500).collect());
    }

    pub fn json(&self) -> Value {
        let mut value = json!({ "engines": self.engines, "evidence": self.evidence });
        if self.tool {
            value["tool"] = json!(true);
        }
        value
    }
}

pub struct Listing {
    pub entries: Vec<Entry>,
    places: HashMap<String, usize>,
}

impl Listing {
    fn get(&self, name: &str) -> Option<&Entry> {
        self.places.get(&name.to_lowercase()).map(|&at| &self.entries[at])
    }

    fn is(&self, name: &str, kind: Kind) -> bool {
        self.get(name).is_some_and(|entry| entry.kind == kind)
    }

    fn files(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().filter(|entry| entry.kind == Kind::File).map(|entry| entry.name.as_str())
    }

    fn folders(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().filter(|entry| entry.kind == Kind::Folder).map(|entry| entry.name.as_str())
    }
}

/// One search below a folder. Each folder is listed once; a link met on the way stops it.
pub struct Probe<'a> {
    root: &'a Path,
    listed: HashMap<String, Rc<Listing>>,
    folders: usize,
    entries: usize,
}

impl<'a> Probe<'a> {
    pub fn new(root: &'a Path) -> Self {
        Probe { root, listed: HashMap::new(), folders: 0, entries: 0 }
    }

    /// What is in a folder, "" for the root; nothing when there is no such folder.
    pub fn list(&mut self, below: &str) -> Found<Rc<Listing>> {
        let key = below.to_lowercase();
        if let Some(known) = self.listed.get(&key) {
            return Ok(known.clone());
        }
        let depth = below.split('/').filter(|part| !part.is_empty()).count();
        if depth > DEEPEST {
            return Err(Stop::Limit);
        }
        self.folders += 1;
        if self.folders > MOST_FOLDERS {
            return Err(Stop::Limit);
        }
        folder::safe_path(self.root, Path::new(below))?;
        let mut listing = Listing { entries: Vec::new(), places: HashMap::new() };
        match folder::list(&self.root.join(below)) {
            Ok(found) => {
                for entry in found {
                    let entry = entry?;
                    self.entries += 1;
                    if self.entries > MOST_ENTRIES {
                        return Err(Stop::Limit);
                    }
                    listing.places.insert(entry.name.to_lowercase(), listing.entries.len());
                    listing.entries.push(entry);
                }
            }
            Err(error) if folder::gone(&error) => {}
            Err(error) => return Err(error.into()),
        }
        let listing = Rc::new(listing);
        self.listed.insert(key, listing.clone());
        Ok(listing)
    }

    fn has(&mut self, below: &str, kind: Kind) -> Found<bool> {
        let mut current = String::new();
        let parts: Vec<&str> = below.split('/').collect();
        for (at, part) in parts.iter().enumerate() {
            let wanted = if at + 1 == parts.len() { kind } else { Kind::Folder };
            let listing = self.list(&current)?;
            match listing.get(part) {
                Some(entry) if entry.kind == Kind::Link => {
                    return Err("遊戲特徵包含連結，停止此分支並請人工確認".into())
                }
                Some(entry) if entry.kind == wanted => {
                    if !current.is_empty() {
                        current.push('/');
                    }
                    current.push_str(&entry.name);
                }
                _ => return Ok(false),
            }
        }
        Ok(true)
    }

    fn file(&mut self, below: &str) -> Found<bool> {
        self.has(below, Kind::File)
    }

    fn folder(&mut self, below: &str) -> Found<bool> {
        self.has(below, Kind::Folder)
    }

    fn any_file(&mut self, names: &[&str]) -> Found<bool> {
        for name in names {
            if self.file(name)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    // All are looked at, so a link among them always stops the search.
    fn each(&mut self, names: impl Iterator<Item = String>, kind: Kind) -> Found<bool> {
        let mut any = false;
        for name in names {
            any |= self.has(&name, kind)?;
        }
        Ok(any)
    }

    /// How many files directly in a folder match.
    fn count(&mut self, below: &str, matches: impl Fn(&str) -> bool) -> Found<usize> {
        Ok(self.list(below)?.files().filter(|name| matches(name)).count())
    }

    fn ending(&mut self, below: &str, endings: &[&str]) -> Found<bool> {
        Ok(self.count(below, |name| ends(name, endings))? > 0)
    }

    // R-299: where an extension is shared with other software, the first bytes of at most three such files are compared
    // with the archive's published signature (GARbro's table); nothing else of the file is read.
    fn signed(&mut self, ending: &str, magic: &[u8]) -> Found<bool> {
        let root = self.list("")?;
        for name in root.files().filter(|name| ends(name, &[ending])).take(3) {
            folder::safe_path(self.root, Path::new(name))?;
            // A locked or unreadable file is simply not evidence.
            if head(&self.root.join(name), magic.len()).is_some_and(|head| head == magic) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn unreal(&mut self, base: &str) -> Found<bool> {
        let (programs, packs) = (format!("{base}Binaries/Win64"), format!("{base}Content/Paks"));
        Ok(self.folder(&programs)?
            && self.folder(&packs)?
            && self.ending(&programs, &[".exe"])?
            && self.ending(&packs, &[".pak", ".utoc", ".ucas"])?)
    }
}

fn head(file: &Path, length: usize) -> Option<Vec<u8>> {
    let mut bytes = vec![0; length];
    File::open(folder::exact(file)).ok()?.read_exact(&mut bytes).ok()?;
    Some(bytes)
}

#[derive(Deserialize)]
struct AsarTree {
    files: HashMap<String, IgnoredAny>,
}

// An Electron app.asar starts with a 16-byte header followed by the JSON file tree. Only that tree's top-level names are
// read (never file contents), and only up to a fixed size; anything unexpected gives None.
fn asar_top_level(file: &Path) -> Option<HashSet<String>> {
    const LIMIT: u32 = 4 * 1024 * 1024;
    let mut file = File::open(folder::exact(file)).ok()?;
    let size = file.metadata().ok().filter(|meta| meta.is_file())?.len();
    let mut head = [0; 16];
    file.read_exact(&mut head).ok()?;
    let number = |at: usize| u32::from_le_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    let length = number(12);
    if number(0) != 4 || !(2..=LIMIT).contains(&length) || length > number(8) || 16 + u64::from(length) > size {
        return None;
    }
    let mut text = vec![0; length as usize];
    file.seek(SeekFrom::Start(16)).ok()?;
    file.read_exact(&mut text).ok()?;
    let tree: AsarTree = serde_json::from_str(&String::from_utf8_lossy(&text)).ok()?;
    Some(tree.files.into_keys().map(|name| name.to_lowercase()).collect())
}

fn stem(program: &str) -> &str {
    &program[..program.len() - 4]
}

fn is(name: &str, names: &[&str]) -> bool {
    names.iter().any(|one| name.eq_ignore_ascii_case(one))
}

fn godot_editor(program: &str) -> bool {
    let lower = program.to_lowercase();
    lower.find("godot").is_some_and(|at| ["editor", "tools"].iter().any(|word| lower[at + 5..].contains(word)))
}

// .pfs, or a numbered part of one (.pfs.000).
fn artemis_pack(name: &str) -> bool {
    let whole = match name.rsplit_once('.') {
        Some((before, part)) if !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()) => before,
        _ => name,
    };
    ends(whole, &[".pfs"])
}

// The product's name in Product-Win64-Shipping.exe.
fn unreal_product(program: &str) -> String {
    let lower = program.to_lowercase();
    let mut rest = lower.as_str();
    let mut product = String::new();
    while let Some(at) = rest.find('-') {
        let after = &rest[at + 1..];
        let mut left = after;
        while let Some(shorter) = ["win64", "win32", "shipping", "development", "debug"]
            .iter()
            .find_map(|word| left.strip_prefix(word))
        {
            left = shorter;
        }
        // A dash with none of the words after it is part of the name.
        product.push_str(&rest[..if left.len() == after.len() { at + 1 } else { at }]);
        rest = left;
    }
    product.push_str(rest);
    product.strip_suffix(".exe").map(str::to_string).unwrap_or(product)
}

// python3.dll, python311.dll
fn python_runtime(name: &str) -> bool {
    starts(name, &["python3"])
        && ends(name, &[".dll"])
        && name.len() >= 11
        && name.as_bytes()[7..name.len() - 4].iter().all(u8::is_ascii_digit)
}

fn app_bundle(root: &Path) -> bool {
    root.file_name().is_some_and(|name| ends(&name.to_string_lossy(), &[".app"]))
}

/// `sources` (R-463) adds the source-code signs (.git, project files). Only the scan of a project's own folders asks for
/// them: checking every parent folder would protect everything below any git repository on the drive, and a project's
/// root folder is never a tool of its own.
pub fn detect(probe: &mut Probe, sources: bool) -> Found<Option<Detection>> {
    let mut found = Detection::default();
    let root = probe.list("")?;
    if app_bundle(probe.root) {
        // Unknown/binary/malformed plists never allow writes into an application bundle.
        let program = probe.folder("Contents/MacOS")? && probe.count("Contents/MacOS", |_| true)? > 0;
        if program
            && probe.file("Contents/Frameworks/UnityPlayer.dylib")?
            && probe.folder("Contents/Resources/Data")?
        {
            found.engine("Unity", "Mac App：主執行檔 + UnityPlayer.dylib + Resources/Data");
        } else {
            found.candidate("受保護的 Mac App bundle；引擎未確認，記錄須放外層資料夾");
        }
        return Ok(Some(found));
    }
    let programs: Vec<&str> = root.files().filter(|name| ends(name, &[".exe"])).collect();
    if !programs.is_empty() {
        engines(probe, &root, &programs, &mut found)?;
    }
    // A Java game is a .jar with a launcher: an EXE wrapper, a .bat/.cmd script or a bundled JRE.
    if found.evidence.is_empty()
        && root.files().any(|name| ends(name, &[".jar"]))
        && (!programs.is_empty()
            || root.files().any(|name| ends(name, &[".bat", ".cmd"]))
            || probe.folder("jre")?)
    {
        found.engine("Java", ".jar + EXE／.bat／jre 啟動方式（尚未確認）");
    }
    unreal(probe, &root, &programs, &mut found)?;
    if found.evidence.is_empty() {
        tool(probe, &root, programs.is_empty(), sources, &mut found);
    }
    Ok((!found.evidence.is_empty()).then_some(found))
}

// The rules that need an EXE at the top of the folder.
fn engines(probe: &mut Probe, root: &Listing, programs: &[&str], found: &mut Detection) -> Found<()> {
    let with = |ending: &'static str| programs.iter().map(move |name| format!("{}{ending}", stem(name)));
    let has_file = |matches: &dyn Fn(&str) -> bool| root.files().any(matches);
    let program = |beginnings: &[&str]| programs.iter().any(|name| starts(name, beginnings));
    let count = |ending: &str| root.files().filter(|name| ends(name, &[ending])).count();

    // NW.js can append the app to a renamed EXE. Runtime structure is only a stopping candidate, never evidence of a
    // particular game engine or game.
    if probe.any_file(&["nw.pak", "nw_100_percent.pak", "nw_200_percent.pak"])?
        && (probe.any_file(&["nw.dll", "nw_elf.dll", "chrome_elf.dll", "icudt.dll"])?
            || (probe.file("libEGL.dll")? && probe.file("libGLESv2.dll")?))
    {
        found.candidate("EXE + NW.js 資源：可能是包裝過的程式，認不出引擎；請確認是不是遊戲");
    }
    let unity_runtime = probe.file("UnityPlayer.dll")?;
    let unity_data = probe.each(with("_Data"), Kind::Folder)?;
    if unity_runtime && unity_data {
        found.engine("Unity", "同名 EXE／*_Data + UnityPlayer.dll");
    } else if unity_runtime || unity_data {
        found.candidate("Unity 的檔案不完整或名稱對不上；先停下，請確認是不是遊戲");
    }
    let only_editors = programs.iter().all(|name| godot_editor(name));
    if probe.each(with(".pck"), Kind::File)? && !only_editors {
        found.engine("Godot", "同名 EXE／PCK（內嵌版本需人工確認）");
    }
    // A single-file export (PCK embedded) still ships Godot's console wrapper: Game.exe beside Game.console.exe.
    let console = |name: &&str| {
        ends(name, &[".console.exe"]) && {
            let game = name[..name.len() - 12].to_lowercase();
            programs.iter().any(|other| stem(other).to_lowercase() == game)
        }
    };
    if !found.engines.contains(&"Godot") && programs.iter().any(console) && !only_editors {
        found.engine("Godot", "同名 EXE + .console.exe（Godot 的主控台版本；PCK 內嵌，需人工確認）");
    }
    for (base, www) in [("", false), ("www/", true)] {
        if !probe.folder(&format!("{base}data"))? || !probe.folder(&format!("{base}js"))? {
            continue;
        }
        // Whole sentences (not built from parts), so the window can show them in its language.
        if probe.file(&format!("{base}js/rmmz_core.js"))? {
            found.engine(
                "RPG Maker MZ",
                if www { "www/js/rmmz_core.js + data + EXE" } else { "js/rmmz_core.js + data + EXE" },
            );
        } else if probe.file(&format!("{base}js/rpg_core.js"))? {
            found.engine(
                "RPG Maker MV",
                if www { "www/js/rpg_core.js + data + EXE" } else { "js/rpg_core.js + data + EXE" },
            );
        }
    }
    let rgss = ["Game.rgssad", "Game.rgss2a", "Game.rgss3a"];
    if probe.each(rgss.iter().map(|name| name.to_string()), Kind::File)? {
        found.engine("RPG Maker XP/VX/Ace", "RGSS 封包 + EXE；版本需確認");
    }
    if probe.file("RPG_RT.ldb")? && probe.file("RPG_RT.lmt")? {
        found.engine("RPG Maker 2000/2003", "LDB + LMT + EXE");
    }
    if probe.folder("tyrano")?
        && probe.folder("data")?
        && (probe.file("index.html")? || probe.file("tyrano/tyrano.js")?)
    {
        found.engine("TyranoScript", "Tyrano 入口／核心 + tyrano + data + EXE");
    }
    let packed_app = probe.file("resources/app.asar")?;
    // An Electron-packed TyranoScript game keeps tyrano/ and data/ at the top of its app.asar tree.
    let packed_tree = if packed_app { asar_top_level(&probe.root.join("resources/app.asar")) } else { None };
    let tyrano_packed = packed_tree.is_some_and(|tree| tree.contains("tyrano") && tree.contains("data"));
    if tyrano_packed {
        found.engine("TyranoScript", "resources/app.asar 的檔案目錄含 tyrano + data + EXE（不解包）");
    }
    // Do not infer the contents of a real archive from a neighboring app folder.
    if !packed_app {
        unpacked_app(probe, found)?;
    }
    if probe.folder("renpy")? && probe.folder("game")? {
        let scripts = [".rpy", ".rpyc", ".rpa"];
        let mut any = probe.ending("game", &scripts)?;
        let game = probe.list("game")?;
        for child in game.folders() {
            any = any || probe.ending(&format!("game/{child}"), &scripts)?;
        }
        if any {
            found.engine("Ren’Py", "renpy + game 腳本／封包 + EXE");
        }
    }
    if probe.file("Data.wolf")? {
        found.engine("WOLF RPG", "Data.wolf + EXE（尚未確認）");
    } else if probe.file("Data/BasicData/Game.dat")? && probe.file("Data/BasicData/DataBase.dat")? {
        found.engine("WOLF RPG", "EXE + 同一 Data/BasicData 的 Game.dat／DataBase.dat（未封包或混合封包，尚未確認）");
    }
    if probe.file("data.win")? {
        found.engine("GameMaker", "data.win + EXE（尚未確認；YYC 版要自己確認）");
    }
    if probe.file("game.arcd")? && probe.file("game.arci")? {
        found.engine("Defold", "成對 game.arcd／game.arci + EXE");
    }
    let love = probe.file("love.dll")?;
    if love && probe.ending("", &[".love"])? {
        found.engine("LÖVE", "love.dll + .love + EXE");
    } else if love && probe.file("lua51.dll")? {
        // A fused LÖVE game has no .love file; its runtime pair (love.dll with the Lua runtime) is the evidence.
        found.engine("LÖVE", "love.dll + lua51.dll + EXE（合併成單一 EXE 的發行版）");
    }
    if probe.file("cocos2d.dll")? && probe.folder("resources")? {
        found.engine("Cocos", "cocos2d.dll + resources + EXE");
    }
    // Engines recognised from the files their runtime ships next to the EXE (public deployment layouts).
    if probe.any_file(&["CrySystem.dll", "Bin64/CrySystem.dll", "Bin32/CrySystem.dll"])? {
        found.engine("CRYENGINE", "CrySystem.dll + EXE");
    }
    if probe.file("acsetup.cfg")? {
        found.engine("Adventure Game Studio", "acsetup.cfg + EXE");
    }
    if probe.any_file(&["MonoGame.Framework.dll", "FNA.dll", "Microsoft.Xna.Framework.dll"])? {
        found.engine("MonoGame／FNA／XNA", "MonoGame／FNA／XNA 框架 DLL + EXE");
    }
    if probe.file("hl2.exe")? || (probe.file("bin/engine.dll")? && probe.file("bin/tier0.dll")?) {
        found.engine("Source", "hl2.exe 或 bin/engine.dll + tier0.dll");
    }
    if probe.any_file(&["bin/win64/engine2.dll", "game/bin/win64/engine2.dll"])? {
        found.engine("Source 2", "engine2.dll + EXE");
    }
    if probe.file("META-INF/AIR/application.xml")? {
        found.engine("Adobe AIR", "META-INF/AIR/application.xml + EXE");
    }
    if probe.file("dosbox.exe")? || has_file(&|name| starts(name, &["dosbox"]) && ends(name, &[".conf"])) {
        found.engine("DOSBox 套件", "dosbox.exe 或 dosbox*.conf（DOS 遊戲包裝，內容需人工確認）");
    }
    if program(&["np2", "xnp2", "t98-next"])
        && has_file(&|name| ends(name, &[".hdi", ".fdi", ".d88", ".nhd", ".hdm", ".nfd"]))
    {
        found.engine("PC-98 模擬器", "Neko Project II 類執行檔 + 磁碟映像（PC-98 遊戲收藏）");
    }
    if probe.file("www/c2runtime.js")? {
        found.engine("Construct", "c2runtime.js + EXE（尚未確認）");
    }
    if count(".xp3") > 0 {
        found.engine("KiriKiri", "XP3 + EXE（可能為補丁／工具，需確認）");
    }
    // Japanese visual-novel engines: each needs its own runtime/launcher name or archive set next to an EXE.
    if has_file(&artemis_pack) {
        found.engine("Artemis", "EXE + .pfs 封包（Artemis；補丁／工具需確認）");
    }
    // Patched releases move or rename the archives, so the runtime name alone is the evidence.
    if program(&["ai6win"]) {
        found.engine("AI6WIN", "AI6WIN*.EXE（Silky’s／Elf 引擎；封包可能被移到子資料夾）");
    }
    if program(&["bgi"]) && count(".arc") > 0 {
        found.engine("BGI／Ethornell", "BGI*.EXE + .arc 封包");
    }
    if program(&["onscripter"])
        || (has_file(&|name| is(name, &["nscript.dat", "nscr_sec.dat", "0.txt", "00.txt", "ons.cfg"]))
            && has_file(&|name| ends(name, &[".nsa", ".sar"])))
    {
        found.engine("ONScripter／NScripter", "ONScripter 執行檔，或 nscript／ons.cfg + nsa／sar 封包");
    }
    if probe.file("GAMEEXE.INI")?
        && (probe.file("SEEN.TXT")? || probe.folder("PDT")? || program(&["avg32", "reallive"]))
    {
        found.engine("RealLive／AVG32", "GAMEEXE.INI + SEEN.TXT／PDT／AVG32 執行檔");
    }
    if probe.file("Scene.pck")? && probe.file("Gameexe.dat")? {
        found.engine("SiglusEngine", "Scene.pck + Gameexe.dat + EXE");
    }
    if count(".ypf") > 0 {
        found.engine("YU-RIS", "YPF 封包 + EXE（可能為補丁／工具，需確認）");
    }
    if count(".npa") >= 2 {
        found.engine("Nitroplus NPA", "多個 .npa 封包 + EXE");
    }
    // .int and .pac are common extensions; each needs the engine's own config tool or runtime DLL beside it.
    if count(".int") >= 2 && probe.any_file(&["cs2conf.dll", "config/startup.xml"])? {
        found.engine("CatSystem2", "多個 .int 封包 + cs2conf.dll／config/startup.xml + EXE");
    }
    if count(".pac") >= 2 && probe.any_file(&["dll/Pal.dll", "Pal.dll"])? {
        found.engine("SoftPal", "多個 .pac 封包 + Pal.dll + EXE");
    }
    // Circus keeps its data unpacked under AdvData: CRX images in GRP or MES scripts.
    if probe.folder("AdvData")?
        && (probe.ending("AdvData/GRP", &[".crx"])? || probe.ending("AdvData/MES", &[".mes"])?)
    {
        found.engine("Circus", "AdvData 內的 CRX 圖片或 MES 腳本 + EXE");
    }
    // LiveMaker packs the game into the EXE; its runtime library sits next to it.
    if probe.file("live.dll")? {
        found.engine("LiveMaker", "live.dll + EXE（遊戲資料包在 EXE 內）");
    }
    if probe.any_file(&["data/bakinplayer.exe", "data/data.rbpack"])? {
        found.engine("RPG Developer Bakin", "data/bakinplayer.exe 或 data/data.rbpack + EXE");
    }
    if probe.file("data.sgbpack")? || program(&["sgb_rpgplayer"]) {
        found.engine("SMILE GAME BUILDER", "data.sgbpack 或 sgb_rpgplayer.exe");
    }
    // Liar-soft keeps its data in many .xfl archives; a stray .xfl is not enough, so several plus the script or graphics
    // pack.
    if count(".xfl") >= 3 && has_file(&|name| is(name, &["scr.xfl", "grps.xfl", "grpe.xfl"])) {
        found.engine("Liar-soft", "EXE + 多個 .xfl 封包（含 scr／grps／grpe.xfl）");
    }
    if count(".npk") >= 3 {
        found.engine("Nitroplus NPK", "EXE + 多個 .npk 封包（Nitroplus／Nitro Origin 的封包格式）");
    }
    // LucaSystem (Prototype; the Steam releases of Key titles) keeps SCRIPT.PAK and other .PAK packs in files/.
    if probe.file("files/SCRIPT.PAK")? && probe.count("files", |name| ends(name, &[".pak"]))? >= 2 {
        found.engine("LucaSystem", "files/SCRIPT.PAK 與其他 .PAK 封包 + EXE（Prototype 引擎，Key 作品 Steam 版）");
    }
    if probe.file("data.dts")? {
        found.engine("SRPG Studio", "data.dts + EXE");
    }
    const HSP: [&str; 9] = [
        "hspext.dll", "hspda.dll", "hspogg.dll", "hspinet.dll", "hspsock.dll", "hspdx.dll", "hgimg3.dll", "hgimg4.dll",
        "hspcmp.dll",
    ];
    if probe.signed(".dpm", b"DPMX")? || has_file(&|name| is(name, &HSP)) {
        found.engine("HSP", "DPMX 封包或 HSP 外掛 DLL + EXE（Hot Soup Processor）");
    }
    if count(".swf") > 0 {
        found.engine("Flash", ".swf + EXE（可能是 Flash Projector，尚未確認）");
    }
    if probe.ending("GameData", &[".pack"])? {
        found.engine("QLIE", "GameData 內的 .pack 封包 + EXE");
    }
    if program(&["malie"]) || probe.signed(".lib", b"LIB")? {
        found.engine("Malie", "malie*.exe 或 LIB 封包 + EXE");
    }
    if probe.signed(".noa", b"Entis\x1a")? {
        found.engine("Entis GLS／Cotopha", "Entis NOA 封包 + EXE");
    }
    if probe.signed(".bin", b"ESC-ARC")? || probe.signed(".bin", b"ACPXPK01")? {
        found.engine("Escu:de", "ESC-ARC／ACPXPK01 封包 + EXE");
    }
    if probe.file("resident.dll")? {
        found.engine("ExHIBIT", "resident.dll + EXE（尚未確認）");
    }
    if count(".vndat") > 0 {
        found.engine("Light.vn", ".vndat 封包 + EXE");
    }
    if probe.signed(".arc", b"MajiroArcV")? {
        found.engine("Majiro", "MajiroArc 封包 + EXE");
    }
    if count(".hcb") > 0 {
        found.engine("FVP", ".hcb 腳本 + EXE（Favorite View Point）");
    }
    if programs.iter().any(|name| is(name, &["player.exe"])) && probe.folder("Resources")? {
        found.candidate("Player.exe + Resources：可能是 Pixel Game Maker MV，資料不足無法確定；請確認是不是遊戲");
    }
    if packed_app && !tyrano_packed {
        found.candidate("EXE + resources/app.asar：像是包裝過的程式，不拆開判斷；請確認是不是遊戲");
    }
    // Last resort for store releases of unknown engines: never overrides a specific engine rule.
    if found.evidence.is_empty() && probe.any_file(&["steam_api.dll", "steam_api64.dll"])? {
        found.candidate("EXE + steam_api*.dll：可能是 Steam 上的遊戲，認不出引擎；請確認是不是遊戲");
    }
    Ok(())
}

// An Electron app whose files lie open, in a folder named app or app.asar.
fn unpacked_app(probe: &mut Probe, found: &mut Detection) -> Found<()> {
    for (base, asar) in [("resources/app", false), ("resources/app.asar", true)] {
        if !probe.folder(base)? {
            continue;
        }
        let entry = probe.file(&format!("{base}/package.json"))? && probe.file(&format!("{base}/index.html"))?;
        let tyrano = entry
            && probe.file(&format!("{base}/tyrano/tyrano.js"))?
            && probe.file(&format!("{base}/tyrano/plugins/kag/kag.js"))?
            && probe.file(&format!("{base}/data/system/Config.tjs"))?
            && probe.folder(&format!("{base}/data/scenario"))?
            && probe.ending(&format!("{base}/data/scenario"), &[".ks"])?;
        if tyrano {
            found.engine(
                "TyranoScript",
                if asar {
                    "外層 EXE + resources/app.asar：package.json／index.html + Tyrano／KAG 核心 + Config.tjs + 劇本；主資料夾是外層"
                } else {
                    "外層 EXE + resources/app：package.json／index.html + Tyrano／KAG 核心 + Config.tjs + 劇本；主資料夾是外層"
                },
            );
        } else if entry || asar {
            found.candidate(if asar {
                "外層 EXE + resources/app.asar：像是拆開的包裝程式，結構還不確定，先停下"
            } else {
                "外層 EXE + resources/app：像是拆開的包裝程式，結構還不確定，先停下"
            });
        }
    }
    Ok(())
}

fn unreal(probe: &mut Probe, root: &Listing, programs: &[&str], found: &mut Detection) -> Found<()> {
    if probe.unreal("")? {
        found.engine("Unreal", "Binaries/Win64 執行檔 + Content/Paks（PAK／IoStore）；不依賴版本資訊");
    }
    // Match a launcher to its own product directory, never join unrelated sibling games.
    let mut products = Vec::new();
    for program in programs {
        let Some(child) = root.get(stem(program)).filter(|child| child.kind == Kind::Folder) else { continue };
        if !probe.unreal(&format!("{}/", child.name))? {
            continue;
        }
        let product = stem(program).to_lowercase();
        let own = |name: &str| ends(name, &[".exe"]) && unreal_product(name) == product;
        if probe.count(&format!("{}/Binaries/Win64", child.name), own)? > 0 {
            products.push(child.name.as_str());
        }
    }
    let ours = |name: &str| is(name, &["engine", ".morph", ".media-viewer"]);
    if let [product] = products[..] {
        let mut collection = false;
        for child in root.folders() {
            if child == product || ours(child) || is(child, &["__macosx"]) {
                continue;
            }
            let inside = probe.list(child)?;
            collection |= inside.files().any(|name| ends(name, &[".exe"]))
                || inside.folders().any(|name| ends(name, &[".app"]));
        }
        // The folder's name is its own line: the sentence stays whole for translation.
        if !collection {
            found.engine("Unreal", "同名外層啟動器／產品資料夾 + 產品資料夾內的 Binaries/Win64 + Content/Paks");
            found.candidate(&format!("{product}/"));
        }
    }
    if products.is_empty() && !programs.is_empty() && probe.folder("Engine")? {
        let mut deployments = Vec::new();
        for child in root.folders() {
            if !ours(child) && probe.unreal(&format!("{child}/"))? {
                deployments.push(child);
            }
        }
        if !deployments.is_empty() {
            found.candidate("Unreal 的檔案和啟動程式名稱對不上，可能是改過名的遊戲或合集；請確認主資料夾");
            for name in deployments {
                found.candidate(&format!("{name}/"));
            }
        }
    }
    Ok(())
}

// R-457: tools (programs) kept among the games. Only when no game rule matched: each sign is a runtime's own file set next
// to an EXE, never one file alone. An outer folder whose program sits in bin/ is the tool's folder.
fn tool(probe: &mut Probe, root: &Listing, no_program: bool, sources: bool, found: &mut Detection) {
    let mut look = || -> Found<Vec<&'static str>> {
        let mut signs = tool_signs(probe, "")?;
        if signs.is_empty() && no_program && probe.folder("bin")? {
            signs = tool_signs(probe, "bin")?;
            if !signs.is_empty() {
                signs.insert(0, "程式在 bin/ 內；主資料夾是外層");
            }
        }
        Ok(signs)
    };
    // Tool signs are extra: a link (junction) or the limit met while looking for them leaves the folder not detected,
    // instead of failing the whole branch.
    let mut signs = look().unwrap_or_default();
    // R-463: a program's source code (no EXE needed): a git repository, or a project file of a common build tool.
    if signs.is_empty() && sources {
        if root.is(".git", Kind::Folder) || root.is(".git", Kind::File) {
            signs.push(".git（程式原始碼的版本庫）");
        } else if ["pyproject.toml", "Cargo.toml", "settings.gradle", "settings.gradle.kts"]
            .iter()
            .any(|name| root.is(name, Kind::File))
            || root.files().any(|name| ends(name, &[".sln"]))
            || (root.is("package.json", Kind::File) && root.is("node_modules", Kind::Folder))
        {
            signs.push("專案設定檔（pyproject.toml、Cargo.toml、settings.gradle、.sln 或 package.json＋node_modules）");
        }
    }
    if !signs.is_empty() {
        signs.iter().for_each(|sign| found.candidate(sign));
        found.candidate("只有程式（工具）線索、沒有遊戲引擎線索：請確認是工具、遊戲，或都不是");
        found.tool = true;
    }
}

fn tool_signs(probe: &mut Probe, folder: &str) -> Found<Vec<&'static str>> {
    let base = if folder.is_empty() { String::new() } else { format!("{folder}/") };
    let listing = probe.list(folder)?;
    let has = |matches: &dyn Fn(&str) -> bool| listing.files().any(matches);
    let programs: HashSet<String> =
        listing.files().filter(|name| ends(name, &[".exe"])).map(|name| stem(name).to_lowercase()).collect();
    let mut signs = Vec::new();
    if programs.is_empty() {
        return Ok(signs);
    }
    let uninstaller = |name: &str| {
        name.len() == 8 && name.starts_with("unins") && name.as_bytes()[5..].iter().all(u8::is_ascii_digit)
    };
    if programs.iter().any(|name| uninstaller(name) && listing.is(&format!("{name}.dat"), Kind::File)) {
        signs.push("unins000.exe + unins000.dat（安裝程式的解除安裝檔）");
    }
    if has(&|name| is(name, &["qt5core.dll", "qt6core.dll"]))
        && probe.file(&format!("{base}platforms/qwindows.dll"))?
    {
        signs.push("Qt5Core／Qt6Core.dll + platforms/qwindows.dll（Qt 程式）");
    }
    if has(&|name| is(name, &["libcef.dll"])) && probe.ending(&format!("{base}locales"), &[".pak"])? {
        signs.push("libcef.dll + locales/*.pak（CEF 程式）");
    }
    let dotnet = |name: &str| {
        let lower = name.to_lowercase();
        [".runtimeconfig.json", ".deps.json"]
            .iter()
            .any(|ending| lower.strip_suffix(ending).is_some_and(|program| programs.contains(program)))
    };
    if has(&dotnet) {
        signs.push("同名 EXE + .runtimeconfig.json／.deps.json（.NET 程式）");
    }
    let internal = format!("{base}_internal");
    if probe.folder(&internal)? && (has(&python_runtime) || probe.count(&internal, python_runtime)? > 0) {
        signs.push("_internal + python3*.dll（PyInstaller 打包的程式）");
    }
    Ok(signs)
}

/// Whether a folder is a game: the detection or null, or {"limit": true} when there is too much to look through.
pub fn detect_game(path: &Path, sources: bool) -> Result<Value, Failure> {
    match detect(&mut Probe::new(path), sources) {
        Ok(found) => Ok(json!({ "found": found.map(|found| found.json()) })),
        Err(Stop::Limit) => Ok(json!({ "limit": true })),
        Err(Stop::Failed(failure)) => Err(failure),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_read_as_the_rules_say() {
        assert_eq!(unreal_product("My-Game-Win64-Shipping.exe"), "my-game");
        assert_eq!(unreal_product("Game-Win64Debug.exe"), "game");
        assert!(artemis_pack("root.pfs.000") && artemis_pack("ROOT.PFS") && !artemis_pack("root.pfs.bak"));
        assert!(python_runtime("python311.dll") && python_runtime("PYTHON3.DLL") && !python_runtime("python3x.dll"));
        assert!(godot_editor("Godot_v4_editor.exe") && !godot_editor("Game.exe"));
    }
}
