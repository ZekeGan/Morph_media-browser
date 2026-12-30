// Every request the window can make, said once (R-686). Reading one into these types is its check: an unknown action, a
// missing field or a value of the wrong kind is refused before any work starts. What a value means is checked by whoever
// writes it. `pnpm types:rust` makes the window's types (src/shared/requests.ts) from this file.
//
// An optional field is left out when it is not set; null counts as wrong unless the field is `T | null`. serde alone
// also takes a list for a struct and { "name": null } for a choice, so objects and choices are read by hand below.
use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::host::Failure;
use crate::sources::values::length;
use crate::sources::SEARCH_SOURCES;
use crate::thumb_cache::decode_base64_jpeg;

type Object = Map<String, Value>;

/// A text of the window that must hold up as an identity, a token or a name of something known.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
pub struct Ref(String);

/// Any other text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
pub struct Text(String);

/// A whole number that JavaScript holds exactly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "f64")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "number"))]
pub struct Int(i64);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
pub struct Uuid(String);

/// A website that can be searched by name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "SearchSourceId"))]
pub struct SearchSource(String);

/// One line in Windows' media panel. A longer one is cut, as a file name or a tag can be of any length.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
pub struct PanelLine(String);

/// The small cover in Windows' media panel: a JPEG as base64.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
pub struct PanelCover(Vec<u8>);

impl TryFrom<String> for Ref {
    type Error = &'static str;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        let right = !text.is_empty() && length(&text) <= 1000 && !text.contains('\0');
        right.then_some(Self(text)).ok_or("not a reference")
    }
}

impl TryFrom<String> for Text {
    type Error = &'static str;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        (length(&text) <= 100_000 && !text.contains('\0')).then_some(Self(text)).ok_or("not a text")
    }
}

impl TryFrom<f64> for Int {
    type Error = &'static str;
    fn try_from(number: f64) -> Result<Self, Self::Error> {
        const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
        (number.fract() == 0.0 && number.abs() <= MAX_SAFE).then_some(Self(number as i64)).ok_or("not a whole number")
    }
}

impl TryFrom<String> for Uuid {
    type Error = &'static str;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        let dash = |at: usize| matches!(at, 8 | 13 | 18 | 23);
        let right = text.len() == 36
            && text.bytes().enumerate().all(|(at, c)| if dash(at) { c == b'-' } else { c.is_ascii_hexdigit() });
        right.then_some(Self(text)).ok_or("not a UUID")
    }
}

impl TryFrom<String> for SearchSource {
    type Error = &'static str;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        SEARCH_SOURCES.contains(&text.as_str()).then_some(Self(text)).ok_or("not a website that can be searched")
    }
}

impl From<String> for PanelLine {
    fn from(text: String) -> Self {
        Self(text.chars().filter(|c| !c.is_control()).take(300).collect())
    }
}

impl TryFrom<String> for PanelCover {
    type Error = &'static str;
    fn try_from(base64: String) -> Result<Self, Self::Error> {
        // The window makes it about 300 pixels wide, which is some 30 kB.
        const MOST: usize = 1024 * 1024;
        if base64.len() > MOST {
            return Err("too large a cover");
        }
        decode_base64_jpeg(&base64).map(Self).map_err(|_| "not a JPEG")
    }
}

impl PanelCover {
    pub fn jpeg(&self) -> &[u8] {
        &self.0
    }
}

macro_rules! as_text {
    ($($name:ident)*) => {$(
        impl std::ops::Deref for $name {
            type Target = str;
            fn deref(&self) -> &str {
                &self.0
            }
        }
    )*};
}
as_text!(Ref Text Uuid SearchSource PanelLine);

impl Int {
    pub fn get(self) -> i64 {
        self.0
    }
}

impl Ref {
    pub fn new(text: &str) -> Option<Self> {
        Self::try_from(text.to_owned()).ok()
    }
}

// An optional field that is there has a value; null is not one.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Option<T>, D::Error> {
    T::deserialize(from).map(Some)
}

// Must be there, and may be null.
fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(from)
}

fn at_most<'de, const MOST: usize, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Vec<T>, D::Error> {
    let list = Vec::deserialize(from)?;
    if list.len() > MOST {
        return Err(D::Error::custom("too many"));
    }
    Ok(list)
}

fn few<'de, const MOST: usize, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Option<Vec<T>>, D::Error> {
    at_most::<MOST, D, T>(from).map(Some)
}

// serde also reads a struct from a list of its fields; the window never sends one.
fn object<'de, D: Deserializer<'de>, T: DeserializeOwned>(from: D) -> Result<T, D::Error> {
    T::deserialize(Value::Object(Object::deserialize(from)?)).map_err(D::Error::custom)
}

fn present_object<'de, D: Deserializer<'de>, T: DeserializeOwned>(from: D) -> Result<Option<T>, D::Error> {
    object(from).map(Some)
}

fn revision_rows<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<RevisionRow>, D::Error> {
    let rows: Vec<Object> = at_most::<1000, _, _>(from)?;
    rows.into_iter().map(|row| RevisionRow::deserialize(Value::Object(row)).map_err(D::Error::custom)).collect()
}

fn texts<'de, D: Deserializer<'de>>(from: D) -> Result<Object, D::Error> {
    let all = Object::deserialize(from)?;
    let right = |value: &Value| Text::deserialize(value).is_ok();
    if all.len() > 10_000 || !all.values().all(right) {
        return Err(D::Error::custom("not texts"));
    }
    Ok(all)
}

fn track_count<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Int>, D::Error> {
    let count = Int::deserialize(from)?;
    (0..=100_000).contains(&count.0).then_some(Some(count)).ok_or_else(|| D::Error::custom("not a count"))
}

/// A folder and the revision of its record that the window has seen.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RevisionRow {
    pub row_id: Ref,
    pub revision: Int,
}

macro_rules! choices {
    ($($name:ident { $($choice:ident = $text:literal),+ $(,)? })*) => {$(
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        #[cfg_attr(test, derive(ts_rs::TS))]
        pub enum $name { $(#[cfg_attr(test, ts(rename = $text))] $choice),+ }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
                to.serialize_str(match self { $(Self::$choice => $text),+ })
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
                match String::deserialize(from)?.as_str() {
                    $($text => Ok(Self::$choice),)+
                    _ => Err(D::Error::custom("not one of the choices")),
                }
            }
        }
    )*};
}

choices! {
    OverviewScope { Current = "current", Descendants = "descendants" }
    MediaSortField { Name = "name", Kind = "kind", Size = "size", Modified = "modified" }
    BatchMode { Replace = "replace", Add = "add", Remove = "remove" }
    BoundaryState { Root = "root", NotGame = "not-game", Candidate = "candidate" }
    GameExtraKind { Steam = "steam", Store = "store", Save = "save" }
    ImportMode { Fill = "fill", Replace = "replace" }
    CleanupScope { Folder = "folder", Private = "private", Tree = "tree" }
    DepthMode { Through = "through", Exact = "exact" }
    PackageMode { Merge = "merge", Replace = "replace" }
    PlayOrderChoice { Stop = "stop", Next = "next", All = "all", One = "one" }
    PlayerSizeChoice { Full = "full", Mini = "mini", Bar = "bar" }
    SidebarSection { Favorites = "favorites", Unclassified = "unclassified" }
    PanelKind { Audio = "audio", Video = "video" }
    SearchFolderKind { Game = "game", Book = "book", Music = "music", Video = "video", General = "general" }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct MediaOrder {
    pub field: MediaSortField,
    pub asc: bool,
}

/// Locale Emulator: off, on, or on with one of its profiles.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LocaleChoice {
    On(bool),
    Profile(Uuid),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectDepth {
    pub mode: DepthMode,
    pub level: Int,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
pub struct ProjectInput {
    pub name: Text,
    #[serde(deserialize_with = "object")]
    pub depth: ProjectDepth,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub scan_all: Option<bool>,
}

/// R-707: what Windows' media panel says about the item that plays. For a video, `album` is its folder.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
pub struct PanelTrack {
    pub kind: PanelKind,
    pub title: PanelLine,
    pub artist: PanelLine,
    pub album: PanelLine,
    #[serde(default, deserialize_with = "present")]
    pub cover: Option<PanelCover>,
}

/// R-707: the state of the playback queue for Windows' media panel. Without `track` the panel keeps the one it shows.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
pub struct NowPlaying {
    pub paused: bool,
    pub previous: bool,
    pub next: bool,
    #[serde(default, deserialize_with = "present_object")]
    pub track: Option<PanelTrack>,
}

/// `library:request`
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LibraryRequest {
    Snapshot,
    Scan {
        /// Only when the disk shows a change since the last scan (R-700).
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        only_changed: Option<bool>,
    },
    CancelScan,
    ChooseRoot,
    Link {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        root_token: Option<Ref>,
    },
    Create {
        #[serde(deserialize_with = "object")]
        input: ProjectInput,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        root_token: Option<Ref>,
    },
    SaveProject {
        #[cfg_attr(test, ts(type = "Project"))]
        project: Object,
    },
    Unlink {
        project_id: Ref,
    },
    RemoveProjectPreview {
        project_id: Ref,
    },
    RemoveProject {
        token: Ref,
    },
    FullRemovalPreview {
        project_id: Ref,
    },
    FullRemoval {
        token: Ref,
    },
    DeleteFieldPreview {
        project_id: Ref,
        attribute_id: Ref,
    },
    DeleteField {
        token: Ref,
    },
    UnifyFieldPreview {
        project_id: Ref,
        attribute_id: Ref,
    },
    UnifyField {
        token: Ref,
    },
    CopyFieldValue {
        row_id: Ref,
        attribute_id: Ref,
    },
    CopyPath {
        row_id: Ref,
    },
    RestoreProject {
        project_id: Ref,
    },
    SaveFolder {
        row_id: Ref,
        revision: Int,
        #[serde(deserialize_with = "texts")]
        #[cfg_attr(test, ts(type = "Record<string, string>"))]
        values: Object,
    },
    Image {
        row_id: Ref,
        revision: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        cell_id: Option<Ref>,
    },
    Open {
        row_id: Ref,
    },
    Restore {
        row_id: Ref,
    },
    CopyIdentity {
        row_id: Ref,
    },
    Resume {
        row_id: Ref,
    },
    CleanupPreview {
        row_id: Ref,
        scope: CleanupScope,
    },
    Cleanup {
        token: Ref,
        restart: bool,
    },
    CreateBackup,
    ListBackups,
    DeleteBackup {
        id: Ref,
    },
    ExportBackup {
        id: Ref,
    },
    PreviewBackup {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        id: Option<Ref>,
    },
    LocateBackup {
        token: Ref,
        project_id: Ref,
    },
    RestoreBackup {
        token: Ref,
        settings: bool,
        #[serde(deserialize_with = "at_most::<10_000, _, _>")]
        projects: Vec<Ref>,
    },
}

/// `explorer:request`; without Debug, so that a website key can never end up in a log.
#[derive(Clone, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum ExplorerRequest {
    Archive {
        row_id: Ref,
        file_id: Ref,
    },
    Overview {
        row_id: Ref,
        scope: OverviewScope,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        limit: Option<Int>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        cursor: Option<Ref>,
        /// R-492: each folder's files come in this order (folders still follow one another by path).
        #[serde(default, deserialize_with = "present_object")]
        #[cfg_attr(test, ts(optional))]
        sort: Option<MediaOrder>,
    },
    OpenExternal {
        url: Text,
    },
    /// Playback failure help: what a file is by its first bytes.
    FileProbe {
        row_id: Ref,
        file_id: Ref,
    },
    /// With the system's default program.
    OpenFile {
        row_id: Ref,
        file_id: Ref,
    },
    /// Shown in File Explorer.
    RevealFile {
        row_id: Ref,
        file_id: Ref,
    },
    Search {
        query: Text,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional, type = "StableQuery"))]
        query_ast: Option<Object>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        project_id: Option<Text>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        offset: Option<Int>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        limit: Option<Int>,
    },
    Content {
        row_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        limit: Option<Int>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        cursor: Option<Ref>,
        /// R-492: the order the list shows; the batches come in that order.
        #[serde(default, deserialize_with = "present_object")]
        #[cfg_attr(test, ts(optional))]
        sort: Option<MediaOrder>,
    },
    Visit {
        row_id: Ref,
    },
    /// R-505: make thumbnails for these folders' first pictures while the window is idle; an empty list stops it.
    WarmThumbnails {
        #[serde(deserialize_with = "at_most::<100, _, _>")]
        row_ids: Vec<Ref>,
    },
    Attributes {
        row_id: Ref,
        revision: Int,
        #[serde(deserialize_with = "at_most::<10_000, _, _>")]
        #[cfg_attr(test, ts(type = "Attribute[]"))]
        values: Vec<Object>,
        private: bool,
    },
    RestoreAttribute {
        row_id: Ref,
        revision: Int,
        attribute_id: Ref,
    },
    RemoveSource {
        row_id: Ref,
        revision: Int,
        provider: Ref,
    },
    Batch {
        #[serde(deserialize_with = "revision_rows")]
        rows: Vec<RevisionRow>,
        attribute_id: Ref,
        /// Checked against the field's type when it is written.
        #[serde(default)]
        #[cfg_attr(test, ts(type = "unknown"))]
        value: Value,
        mode: BatchMode,
    },
    Reading {
        row_id: Ref,
        #[cfg_attr(test, ts(type = "ReadingPrefs"))]
        prefs: Object,
    },
    FolderKind {
        row_id: Ref,
        revision: Int,
        #[serde(deserialize_with = "nullable")]
        #[cfg_attr(test, ts(type = "FolderKind | null"))]
        kind: Option<Ref>,
    },
    FolderKinds {
        #[serde(deserialize_with = "revision_rows")]
        rows: Vec<RevisionRow>,
        #[serde(deserialize_with = "nullable")]
        #[cfg_attr(test, ts(type = "FolderKind | null"))]
        kind: Option<Ref>,
    },
    Playback {
        row_id: Ref,
        revision: Int,
        file_id: Ref,
        time: f64,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        subtitle: Option<Text>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional, type = "SubtitlePrefs"))]
        settings: Option<Object>,
    },
    Boundary {
        row_id: Ref,
        revision: Int,
        state: BoundaryState,
        /// R-457: with state root, true makes it a tool; any other change leaves the folder a game or not-game.
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        tool: Option<bool>,
    },
    Banner {
        row_id: Ref,
        revision: Int,
        asset_id: Ref,
    },
    CellImage {
        row_id: Ref,
        revision: Int,
        cell_id: Ref,
        #[serde(deserialize_with = "nullable")]
        asset_id: Option<Ref>,
    },
    DeleteImage {
        row_id: Ref,
        revision: Int,
        asset_id: Ref,
    },
    BindTarget {
        row_id: Ref,
        revision: Int,
        template_id: Ref,
        #[serde(deserialize_with = "at_most::<100, _, _>")]
        args: Vec<Text>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        url: Option<Text>,
        /// File name (not a path) of a shortcut inside the game folder, for 'shortcut' actions.
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        shortcut: Option<Ref>,
        /// EXE actions: start through Locale Emulator (R-309).
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        locale_emulator: Option<bool>,
    },
    ActionVisible {
        row_id: Ref,
        revision: Int,
        template_id: Ref,
        visible: bool,
    },
    ListShortcuts {
        row_id: Ref,
    },
    RunTarget {
        row_id: Ref,
        template_id: Ref,
    },
    /// R-305–R-310: what the game folder offers beyond its bound actions, worked out by the backend.
    GameExtras {
        row_id: Ref,
    },
    GameAvailability {
        #[serde(deserialize_with = "at_most::<60, _, _>")]
        row_ids: Vec<Ref>,
    },
    RunExtra {
        row_id: Ref,
        extra: GameExtraKind,
    },
    ChooseSaveFolder {
        row_id: Ref,
        revision: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        clear: Option<bool>,
    },
    /// R-306: bind a suggested file (by its name in the game folder) as an action.
    AddSuggestion {
        row_id: Ref,
        revision: Int,
        name: Text,
    },
    ChooseLocaleEmulator {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        clear: Option<bool>,
    },
    ChooseFlashPlayer {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        clear: Option<bool>,
    },
    /// R-431: the external video player (app settings).
    ChooseVideoPlayer {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        clear: Option<bool>,
    },
    /// Opens a video in it; time is where to start, in seconds.
    OpenExternalPlayer {
        row_id: Ref,
        file_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        time: Option<f64>,
    },
    /// R-432: remember the embedded subtitle track picked in this folder (no fields = forget it).
    SubtitleTrack {
        row_id: Ref,
        revision: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        name: Option<Text>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        language: Option<Text>,
    },
    TargetLocale {
        row_id: Ref,
        revision: Int,
        template_id: Ref,
        value: LocaleChoice,
    },
    TargetArgs {
        row_id: Ref,
        revision: Int,
        template_id: Ref,
        #[serde(deserialize_with = "at_most::<100, _, _>")]
        args: Vec<Text>,
    },
    UnbindTarget {
        row_id: Ref,
        revision: Int,
        template_id: Ref,
    },
    /// R-285: website keys. Values only ever travel from the window to the backend, never back.
    KeyStatus,
    SetKey {
        site: Ref,
        #[serde(deserialize_with = "texts")]
        #[cfg_attr(test, ts(type = "Record<string, string>"))]
        values: Object,
    },
    ClearKey {
        site: Ref,
    },
    TestKey {
        site: Ref,
    },
    /// R-282: open a text book.
    Novel {
        row_id: Ref,
        file_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        summary: Option<bool>,
    },
    /// R-390: the tags and length of some audio files of one folder, read without their covers.
    AudioTags {
        row_id: Ref,
        #[serde(deserialize_with = "at_most::<24, _, _>")]
        file_ids: Vec<Ref>,
    },
    /// R-438: what cards say about album and video folders (file counts, the album's name, artist, year and length), for
    /// the folders on screen, from a local index. Folders that cannot be read are left out.
    FolderFacts {
        #[serde(deserialize_with = "at_most::<60, _, _>")]
        row_ids: Vec<Ref>,
    },
    /// Only this book's place changes, so it is written against the record's current revision.
    NovelProgress {
        row_id: Ref,
        file_id: Ref,
        #[cfg_attr(test, ts(type = "NovelProgress"))]
        progress: Object,
    },
    /// R-407: the place in a comic archive, and (when the reader changed them) the folder's shared reading settings.
    VolumeProgress {
        row_id: Ref,
        file_id: Ref,
        page: Int,
        total: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional, type = "ReadingPrefs"))]
        prefs: Option<Object>,
    },
    Subtitle {
        row_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        file_id: Option<Ref>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        external_token: Option<Ref>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        import: Option<bool>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        encoding: Option<Text>,
    },
    ChooseSubtitle {
        row_id: Ref,
    },
    /// R-412: the subtitle tracks inside an MKV/WebM video. R-417: early answers as soon as the track list is known
    /// (reading goes on in the background).
    EmbeddedSubtitles {
        row_id: Ref,
        file_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        early: Option<bool>,
    },
    /// One of them as subtitle text; early gives the cues read so far, time is the playback position to read first.
    EmbeddedSubtitle {
        row_id: Ref,
        file_id: Ref,
        track: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        early: Option<bool>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        time: Option<f64>,
    },
    /// R-421: the picture cues of a VobSub track around a playback time.
    EmbeddedPictures {
        row_id: Ref,
        file_id: Ref,
        track: Int,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        early: Option<bool>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        time: Option<f64>,
    },
    ImageUrlPreview {
        url: Text,
    },
    ImageUrlApply {
        row_id: Ref,
        revision: Int,
        token: Ref,
        cover: bool,
    },
    MetadataPreview {
        source: Text,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional, type = "MetadataSourceId"))]
        provider: Option<Ref>,
        /// R-449 (MusicBrainz albums): the version to merge in (a release ID), null for album data only, absent to pick
        /// one; trackCount is the folder's music file count the pick compares with.
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional, type = "string | null"))]
        release: Option<Option<Uuid>>,
        #[serde(default, deserialize_with = "track_count")]
        #[cfg_attr(test, ts(optional))]
        track_count: Option<Int>,
    },
    MetadataSearch {
        query: Text,
        #[serde(default, deserialize_with = "few::<SITES, _, _>")]
        #[cfg_attr(test, ts(optional))]
        sources: Option<Vec<SearchSource>>,
    },
    MetadataApply {
        row_id: Ref,
        revision: Int,
        token: Ref,
        #[serde(deserialize_with = "at_most::<10_000, _, _>")]
        keys: Vec<Ref>,
        image: bool,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        mode: Option<ImportMode>,
        /// R-422: positions in the preview's images to keep.
        #[serde(default, deserialize_with = "few::<15, _, _>")]
        #[cfg_attr(test, ts(optional))]
        images: Option<Vec<Int>>,
        /// R-449: the album's own cover (MusicBrainz) becomes the folder's, instead of the version's (`image`).
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        album_image: Option<bool>,
    },
    RebuildIndex,
}

const SITES: usize = SEARCH_SOURCES.len();

/// `workspace:update`
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum WorkspaceCommand {
    ExportPackage,
    PreviewPackage {
        #[serde(default)]
        #[cfg_attr(test, ts(type = "unknown"))]
        value: Value,
    },
    ApplyPackage {
        token: Ref,
        mode: PackageMode,
    },
    RestorePackage {
        backup_id: Ref,
    },
    ListBackups,
    VideoAudio {
        #[cfg_attr(test, ts(type = "{ volume: number; muted: boolean }"))]
        value: Object,
    },
    PlayOrder {
        value: PlayOrderChoice,
    },
    PlayerSize {
        player: PanelKind,
        value: PlayerSizeChoice,
    },
    Appearance {
        #[cfg_attr(test, ts(type = "ThemeId"))]
        theme: Ref,
        #[cfg_attr(test, ts(type = "LocaleId"))]
        locale: Ref,
    },
    SourceLanguages {
        #[serde(deserialize_with = "at_most::<10, _, _>")]
        #[cfg_attr(test, ts(type = "LocaleId[]"))]
        value: Vec<Ref>,
    },
    SearchSources {
        kind: SearchFolderKind,
        #[serde(deserialize_with = "at_most::<SITES, _, _>")]
        value: Vec<SearchSource>,
    },
    CreateGroup {
        name: Text,
    },
    RenameGroup {
        id: Ref,
        name: Text,
    },
    RemoveGroup {
        id: Ref,
    },
    CollapseGroup {
        id: Ref,
        value: bool,
    },
    MoveProject {
        project_id: Ref,
        #[serde(deserialize_with = "nullable")]
        group_id: Option<Ref>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        before_id: Option<Ref>,
    },
    ReorderSections {
        #[serde(deserialize_with = "at_most::<10_000, _, _>")]
        ids: Vec<Ref>,
    },
    ReorderProject {
        project_id: Ref,
        section_id: Ref,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        before_id: Option<Ref>,
    },
    Favorite {
        project_id: Ref,
        value: bool,
    },
    CollapseSection {
        section: SidebarSection,
        value: bool,
    },
    Layout {
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        sidebar_width: Option<f64>,
        #[serde(default, deserialize_with = "present")]
        #[cfg_attr(test, ts(optional))]
        sidebar_hidden: Option<bool>,
    },
    Browse {
        project_id: Ref,
        #[cfg_attr(test, ts(type = "BrowseState"))]
        value: Object,
    },
}

/// Reads one request; the window only learns that it was not one.
pub fn read<T: DeserializeOwned>(request: &Value) -> Result<T, Failure> {
    let object = request.as_object().cloned().map(Value::Object);
    object.and_then(|request| T::deserialize(request).ok()).ok_or_else(|| "無效的操作".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use ts_rs::TS;

    // One request a line, each with its notes.
    fn tidy(declaration: &str) -> String {
        let lines = declaration.replace("\n * ", " ").replace("\n */\n", " */ ").replace(", \n/**", ", /**");
        lines.replace(" | { \"action\"", "\n  | { \"action\"").replace("= { \"action\"", "=\n  | { \"action\"")
    }

    // The window's side of this file.
    fn typescript() -> String {
        let config = ts_rs::Config::default();
        let mut out = String::from(
            "// Made by `pnpm types:rust` from src-tauri/core/src/requests.rs; change it there, not here.\n\
             import type { BrowseState, NovelProgress, ReadingPrefs, SubtitlePrefs } from './explorer'\n\
             import type { FolderKind } from './kind'\n\
             import type { LocaleId } from './locales'\n\
             import type { Attribute, Project } from './modelTypes'\n\
             import type { StableQuery } from './query'\n\
             import type { MetadataSourceId, SearchSourceId } from './sources'\n\
             import type { ThemeId } from './themes'\n",
        );
        // What the shorthand names stand for on the window's side; only this file uses them.
        macro_rules! add {
            ($start:literal $($name:ident)*) => {$(
                out.push_str($start);
                out.push_str(&tidy(&$name::decl(&config)));
                out.push('\n');
            )*};
        }
        out.push('\n');
        add!("" Ref Text Int Uuid SearchSource PanelLine PanelCover);
        add!("\nexport " OverviewScope MediaSortField BatchMode BoundaryState GameExtraKind ImportMode CleanupScope);
        add!("\nexport " DepthMode PackageMode PlayOrderChoice PlayerSizeChoice SidebarSection PanelKind SearchFolderKind);
        add!("\nexport " MediaOrder LocaleChoice RevisionRow ProjectDepth ProjectInput PanelTrack NowPlaying);
        add!("\nexport " LibraryRequest ExplorerRequest WorkspaceCommand);
        out
    }

    #[test]
    fn the_windows_types_are_made_from_this_file() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/shared/requests.ts");
        let made = typescript();
        if std::env::var_os("MORPH_WRITE_TYPES").is_some() {
            std::fs::write(file, &made).unwrap();
        }
        let kept = std::fs::read_to_string(file).unwrap_or_default().replace("\r\n", "\n");
        assert!(kept == made, "src/shared/requests.ts is not up to date: run pnpm types:rust");
    }

    #[test]
    fn requests_of_the_right_shape_are_read() {
        for ok in [
            json!({ "action": "snapshot" }),
            json!({ "action": "snapshot", "unknown": 1 }),
            json!({ "action": "link" }),
            json!({ "action": "link", "rootToken": "abc" }),
            json!({ "action": "create", "input": { "name": "A", "depth": { "mode": "exact", "level": 1 } } }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 3, "values": { "a": "x" } }),
            json!({ "action": "restoreBackup", "token": "t", "settings": true, "projects": ["p"] }),
        ] {
            assert!(read::<LibraryRequest>(&ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn anything_else_is_refused() {
        for bad in [
            json!(null),
            json!("snapshot"),
            json!([]),
            json!({}),
            json!({ "action": "toString" }),
            json!({ "action": "__proto__" }),
            json!({ "action": "unlink" }),
            json!({ "action": "unlink", "projectId": "" }),
            json!({ "action": "unlink", "projectId": 5 }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": "3", "values": {} }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 1.5, "values": {} }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 1, "values": { "a": 1 } }),
            json!({ "action": "cleanupPreview", "rowId": "r", "scope": "everything" }),
            json!({ "action": "cleanup", "token": "t", "restart": "yes" }),
            json!({ "action": "create", "input": { "name": "A", "depth": 1 } }),
            json!({ "action": "restoreBackup", "token": "t", "settings": true, "projects": [1] }),
            json!({ "action": "open", "rowId": "a\0b" }),
            json!({ "action": "link", "rootToken": null }),
            // What serde would take on its own: a list for an object, an object for a choice.
            json!(["snapshot"]),
            json!(["unlink", "p"]),
            json!({ "action": { "snapshot": null } }),
            json!({ "action": "create", "input": ["A", { "mode": "exact", "level": 1 }] }),
            json!({ "action": "create", "input": { "name": "A", "depth": ["exact", 1] } }),
            json!({ "action": "cleanupPreview", "rowId": "r", "scope": { "tree": null } }),
        ] {
            assert!(read::<LibraryRequest>(&bad).is_err(), "{bad}");
        }
        for bad in [
            json!({ "action": "batch", "rows": [["r", 1]], "attributeId": "a", "mode": "add" }),
            json!({ "action": "content", "rowId": "r", "sort": ["name", true] }),
        ] {
            assert!(read::<ExplorerRequest>(&bad).is_err(), "{bad}");
        }
    }

    // R-707: what the window tells Windows' media panel.
    #[test]
    fn the_media_panel_takes_a_small_jpeg_and_short_lines() {
        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine;

        let playing = |title: &str, cover: Value| {
            read::<NowPlaying>(&json!({
                "paused": false, "previous": true, "next": false,
                "track": { "kind": "audio", "title": title, "artist": "", "album": "", "cover": cover }
            }))
        };
        let jpeg = |size: usize| {
            let mut bytes = vec![0; size];
            bytes[..2].copy_from_slice(&[255, 216]);
            bytes[size - 2..].copy_from_slice(&[255, 217]);
            bytes
        };

        let track = playing("one\0\ntwo", json!(B64.encode(jpeg(9)))).unwrap().track.unwrap();
        assert_eq!(&*track.title, "onetwo");
        assert_eq!(track.cover.unwrap().jpeg(), jpeg(9));
        let long = playing(&"é".repeat(5000), json!(B64.encode(jpeg(9)))).unwrap().track.unwrap();
        assert_eq!(long.title.chars().count(), 300);
        assert!(read::<NowPlaying>(&json!({ "paused": true, "previous": false, "next": false }))
            .unwrap()
            .track
            .is_none());

        for bad in [
            json!(B64.encode(b"\x89PNG\r\n\x1a\n not a JPEG")),
            json!(B64.encode(jpeg(1024 * 1024))),
            json!("C:\\pictures\\cover.jpg"),
            json!("http://127.0.0.1/cover.jpg"),
            json!(null),
        ] {
            assert!(playing("a", bad.clone()).is_err(), "{}", bad.to_string().chars().take(60).collect::<String>());
        }
        assert!(read::<NowPlaying>(&json!({ "paused": true })).is_err());
    }
}
