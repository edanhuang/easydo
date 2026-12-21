use std::collections::HashSet;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, Position, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
#[cfg(not(target_os = "macos"))]
use tauri::{LogicalSize, Size};

use crate::core::db::now_iso;
use crate::core::models::{ReminderHudSettings, TodoWithRelations};
use crate::core::todo_service;
use crate::AppState;

pub const REMINDER_PET_LABEL: &str = "reminder-pet";
pub const REMINDER_HUD_LABEL: &str = "reminder-hud";
pub const REMINDERS_CHANGED_EVENT: &str = "reminders-changed";
pub const PANEL_MODE_EVENT: &str = "reminder-panel-mode";
pub const TODOS_CHANGED_EVENT: &str = "todos-changed";
pub const REMINDER_HUD_SETTINGS_KEY: &str = "reminder_hud.v1";

const PET_WIDTH: f64 = 52.0;
const PET_HEIGHT: f64 = 44.0;
const PANEL_GAP: f64 = 4.0;
const HUD_WIDTH: f64 = 336.0;
const HUD_MARGIN: f64 = 14.0;
const HUD_MIN_HEIGHT: f64 = 84.0;
const HUD_MAX_HEIGHT: f64 = 480.0;

#[derive(Clone, Copy, PartialEq, Eq)]
enum PanelMode {
    Expanded,
    Collapsed,
    Menu,
}

impl PanelMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Expanded => "expanded",
            Self::Collapsed => "collapsed",
            Self::Menu => "menu",
        }
    }

    fn parse(value: &str) -> Self {
        match value {
            "collapsed" => Self::Collapsed,
            "menu" => Self::Menu,
            _ => Self::Expanded,
        }
    }
}

struct HudCache {
    pet_visible: bool,
    hud_visible: bool,
    panel_mode: PanelMode,
    hud_height: f64,
    anchor_right: Option<f64>,
    anchor_top: Option<f64>,
    last_payload: Option<String>,
    last_ids: Option<HashSet<String>>,
    snoozed_signatures: Option<HashSet<String>>,
}

static HUD_CACHE: Mutex<HudCache> = Mutex::new(HudCache {
    pet_visible: false,
    hud_visible: false,
    panel_mode: PanelMode::Expanded,
    hud_height: 120.0,
    anchor_right: None,
    anchor_top: None,
    last_payload: None,
    last_ids: None,
    snoozed_signatures: None,
});

pub fn default_settings() -> ReminderHudSettings {
    ReminderHudSettings {
        version: 1,
        enabled: true,
    }
}

pub fn get_settings_from_conn(conn: &Connection) -> Result<ReminderHudSettings, String> {
    let value = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![REMINDER_HUD_SETTINGS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|err| err.to_string())?;
    let Some(value) = value else {
        return Ok(default_settings());
    };
    Ok(serde_json::from_str::<ReminderHudSettings>(&value).unwrap_or_else(|_| default_settings()))
}

pub fn save_settings_to_conn(
    conn: &Connection,
    settings: ReminderHudSettings,
) -> Result<ReminderHudSettings, String> {
    let normalized = ReminderHudSettings {
        version: 1,
        enabled: settings.enabled,
    };
    let value = serde_json::to_string(&normalized).map_err(|err| err.to_string())?;
    conn.execute(
        r#"
        INSERT INTO app_settings (key, value, updated_at)
        VALUES (?1, ?2, ?3)
        ON CONFLICT(key) DO UPDATE
        SET value = excluded.value, updated_at = excluded.updated_at
        "#,
        params![REMINDER_HUD_SETTINGS_KEY, value, now_iso()],
    )
    .map_err(|err| err.to_string())?;
    Ok(normalized)
}

pub fn start(app: AppHandle) {
    sync_now(&app);
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(5));
        sync_now(&app);
    });
}

pub fn notify_todos_changed(app: &AppHandle) {
    let _ = app.emit_to("main", TODOS_CHANGED_EVENT, ());
}

pub fn clear_temporary_hide() {
    let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.snoozed_signatures = None;
}

/// 右键「取消悬浮」：临时隐藏小石头和面板，直到出现新提醒、进入到期阶段或修改提醒时间
pub fn hide_temporarily(app: &AppHandle) {
    let reminders = load_active_reminders(app).unwrap_or_default();
    let signatures = compute_signatures(&reminders);
    {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache.snoozed_signatures = Some(signatures);
        cache.pet_visible = false;
        cache.hud_visible = false;
        cache.last_payload = None;
    }
    hide_both(app);
}

pub fn set_panel_mode(app: &AppHandle, mode_str: &str) {
    let next_mode = PanelMode::parse(mode_str);
    let (hud_height, pet_visible) = {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache.panel_mode = next_mode;
        (cache.hud_height, cache.pet_visible)
    };

    if let Some(pet) = app.get_webview_window(REMINDER_PET_LABEL) {
        let _ = pet.emit(PANEL_MODE_EVENT, next_mode.as_str());
    }

    if !pet_visible {
        return;
    }

    match next_mode {
        PanelMode::Expanded | PanelMode::Menu => {
            if let Some((hud, newly_created)) = ensure_hud_window(app, hud_height) {
                if newly_created {
                    #[cfg(target_os = "macos")]
                    configure_nonactivating_panel(&hud);
                } else {
                    position_hud_window(&hud, app, hud_height);
                    show_without_activating(&hud);
                }
                let _ = hud.emit(PANEL_MODE_EVENT, next_mode.as_str());
                let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
                cache.hud_visible = true;
            }
        }
        PanelMode::Collapsed => {
            // 先通知面板播 170ms 收起动画，动画完成后前端调 hide_panel_window 隐藏窗口
            if let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) {
                let _ = hud.emit(PANEL_MODE_EVENT, "collapsed");
            }
        }
    }
}

pub fn hide_panel_window(app: &AppHandle) {
    let should_hide = {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if cache.panel_mode != PanelMode::Collapsed {
            return;
        }
        cache.hud_visible = false;
        true
    };
    if should_hide {
        if let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) {
            let _ = hud.hide();
        }
    }
}

pub fn sync_now(app: &AppHandle) {
    let (enabled, reminders) = match load_enabled_and_reminders(app) {
        Ok(data) => data,
        Err(_) => return,
    };

    if !enabled || reminders.is_empty() {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if reminders.is_empty() {
            cache.snoozed_signatures = None;
            cache.last_ids = None;
        }
        if cache.pet_visible || cache.hud_visible {
            cache.pet_visible = false;
            cache.hud_visible = false;
            cache.last_payload = None;
            drop(cache);
            if let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) {
                let _ = hud.emit(REMINDERS_CHANGED_EVENT, &reminders);
            }
            if let Some(pet) = app.get_webview_window(REMINDER_PET_LABEL) {
                let _ = pet.emit(REMINDERS_CHANGED_EVENT, &reminders);
            }
            hide_both(app);
        }
        return;
    }

    let current_signatures = compute_signatures(&reminders);
    let current_ids: HashSet<String> = reminders.iter().map(|t| t.id.clone()).collect();
    let payload = serde_json::to_string(&reminders).ok();

    let (was_pet_visible, was_hud_visible, payload_changed, panel_mode, hud_height) = {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(snoozed) = &cache.snoozed_signatures {
            let has_new = current_signatures.iter().any(|sig| !snoozed.contains(sig));
            if !has_new {
                return;
            }
            cache.snoozed_signatures = None;
            cache.panel_mode = PanelMode::Expanded;
        }
        // 有新 Todo 进入提醒窗口时自动展开
        let has_new_todo = cache
            .last_ids
            .as_ref()
            .is_some_and(|prev| current_ids.iter().any(|id| !prev.contains(id)));
        if has_new_todo {
            cache.panel_mode = PanelMode::Expanded;
        }
        cache.last_ids = Some(current_ids);

        let was_pet_visible = cache.pet_visible;
        let was_hud_visible = cache.hud_visible;
        let payload_changed = cache.last_payload != payload;
        cache.last_payload = payload;
        (
            was_pet_visible,
            was_hud_visible,
            payload_changed,
            cache.panel_mode,
            cache.hud_height,
        )
    };

    // 1. 小石头窗口：固定 52×44，永远不改尺寸，绝对零闪烁
    if let Some((pet, pet_new)) = ensure_pet_window(app) {
        if payload_changed || pet_new {
            let _ = pet.emit(REMINDERS_CHANGED_EVENT, &reminders);
            let _ = pet.emit(PANEL_MODE_EVENT, panel_mode.as_str());
        }
        if pet_new {
            #[cfg(target_os = "macos")]
            configure_nonactivating_panel(&pet);
            let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            cache.pet_visible = true;
        } else if !was_pet_visible {
            position_pet_window(&pet, app);
            show_without_activating(&pet);
            let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            cache.pet_visible = true;
        }
    }

    // 2. 提醒列表/菜单面板窗口：在小石头正下方，折叠时直接 hide，不影响小石头
    if panel_mode != PanelMode::Collapsed {
        if let Some((hud, hud_new)) = ensure_hud_window(app, hud_height) {
            if payload_changed || hud_new {
                let _ = hud.emit(REMINDERS_CHANGED_EVENT, &reminders);
                let _ = hud.emit(PANEL_MODE_EVENT, panel_mode.as_str());
            }
            if hud_new {
                #[cfg(target_os = "macos")]
                configure_nonactivating_panel(&hud);
                let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
                cache.hud_visible = true;
            } else if !was_hud_visible {
                position_hud_window(&hud, app, hud_height);
                show_without_activating(&hud);
                let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
                cache.hud_visible = true;
            }
        }
    }
}

/// 仅调整下方提醒列表窗口的高度，绝不触碰小石头窗口
pub fn resize_hud_height(app: &AppHandle, height: f64) {
    let clamped_h = height.round().clamp(HUD_MIN_HEIGHT, HUD_MAX_HEIGHT);
    {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if (cache.hud_height - clamped_h).abs() < 1.0 {
            return;
        }
        cache.hud_height = clamped_h;
    }

    let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) else {
        return;
    };
    position_hud_window(&hud, app, clamped_h);
}

/// 拖拽小石头：同步平移小石头和下方提醒面板
pub fn move_by(app: &AppHandle, dx: f64, dy: f64) {
    let (next_right, next_top) = {
        let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let (default_right, default_top) = default_anchor(app).unwrap_or((1200.0, 40.0));
        let cur_right = cache.anchor_right.unwrap_or(default_right);
        let cur_top = cache.anchor_top.unwrap_or(default_top);
        let next_right = (cur_right + dx).round();
        let next_top = (cur_top + dy).round();
        cache.anchor_right = Some(next_right);
        cache.anchor_top = Some(next_top);
        (next_right, next_top)
    };

    if let Some(pet) = app.get_webview_window(REMINDER_PET_LABEL) {
        let _ = pet.set_position(Position::Logical(LogicalPosition::new(
            next_right - PET_WIDTH,
            next_top,
        )));
    }
    if let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) {
        let _ = hud.set_position(Position::Logical(LogicalPosition::new(
            next_right - HUD_WIDTH,
            next_top + PET_HEIGHT + PANEL_GAP,
        )));
    }
}

fn hide_both(app: &AppHandle) {
    if let Some(hud) = app.get_webview_window(REMINDER_HUD_LABEL) {
        let _ = hud.hide();
    }
    if let Some(pet) = app.get_webview_window(REMINDER_PET_LABEL) {
        let _ = pet.hide();
    }
}

fn load_enabled_and_reminders(app: &AppHandle) -> Result<(bool, Vec<TodoWithRelations>), String> {
    let state = app.state::<AppState>();
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database connection lock is poisoned".to_string())?;
    let settings = get_settings_from_conn(&conn)?;
    if !settings.enabled {
        return Ok((false, Vec::new()));
    }
    let reminders = todo_service::list_active_reminders_now(&conn).map_err(|err| err.to_string())?;
    Ok((true, reminders))
}

fn load_active_reminders(app: &AppHandle) -> Result<Vec<TodoWithRelations>, String> {
    let state = app.state::<AppState>();
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database connection lock is poisoned".to_string())?;
    todo_service::list_active_reminders_now(&conn).map_err(|err| err.to_string())
}

fn compute_signatures(reminders: &[TodoWithRelations]) -> HashSet<String> {
    let now = Utc::now().fixed_offset();
    reminders
        .iter()
        .map(|todo| {
            let remind_raw = todo.remind_at.as_deref().unwrap_or("");
            let stage = DateTime::parse_from_rfc3339(remind_raw)
                .map(|dt| {
                    if dt.signed_duration_since(now).num_seconds() <= 0 {
                        "due"
                    } else {
                        "upcoming"
                    }
                })
                .unwrap_or("upcoming");
            format!("{}|{}|{}", todo.id, remind_raw, stage)
        })
        .collect()
}

fn default_anchor(app: &AppHandle) -> Option<(f64, f64)> {
    let monitor = app.primary_monitor().ok()??;
    let scale = monitor.scale_factor().max(1.0);
    let work = monitor.work_area();
    let work_x = work.position.x as f64 / scale;
    let work_y = work.position.y as f64 / scale;
    let work_w = work.size.width as f64 / scale;
    let right = (work_x + work_w - HUD_MARGIN).round();
    let top = (work_y + HUD_MARGIN).round();
    Some((right, top))
}

fn resolve_anchor(app: &AppHandle) -> Option<(f64, f64)> {
    let mut cache = HUD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if cache.anchor_right.is_none() || cache.anchor_top.is_none() {
        if let Some((right, top)) = default_anchor(app) {
            cache.anchor_right.get_or_insert(right);
            cache.anchor_top.get_or_insert(top);
        }
    }
    Some((cache.anchor_right?, cache.anchor_top?))
}

fn ensure_pet_window(app: &AppHandle) -> Option<(WebviewWindow, bool)> {
    if let Some(window) = app.get_webview_window(REMINDER_PET_LABEL) {
        return Some((window, false));
    }
    let mut builder = WebviewWindowBuilder::new(
        app,
        REMINDER_PET_LABEL,
        WebviewUrl::App("index.html?window=reminder-pet".into()),
    )
    .title("")
    .inner_size(PET_WIDTH, PET_HEIGHT)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .focused(false)
    .focusable(false)
    .accept_first_mouse(true)
    .visible(true);

    if let Some((right, top)) = resolve_anchor(app) {
        builder = builder.position((right - PET_WIDTH).round(), top.round());
    }

    builder.build().ok().map(|window| (window, true))
}

fn ensure_hud_window(app: &AppHandle, initial_height: f64) -> Option<(WebviewWindow, bool)> {
    if let Some(window) = app.get_webview_window(REMINDER_HUD_LABEL) {
        return Some((window, false));
    }
    let mut builder = WebviewWindowBuilder::new(
        app,
        REMINDER_HUD_LABEL,
        WebviewUrl::App("index.html?window=reminder-hud".into()),
    )
    .title("")
    .inner_size(HUD_WIDTH, initial_height)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .focused(false)
    .focusable(false)
    .accept_first_mouse(true)
    .visible(true);

    if let Some((right, top)) = resolve_anchor(app) {
        builder = builder.position(
            (right - HUD_WIDTH).round(),
            (top + PET_HEIGHT + PANEL_GAP).round(),
        );
    }

    builder.build().ok().map(|window| (window, true))
}

fn position_pet_window(pet: &WebviewWindow, app: &AppHandle) {
    if let Some((right, top)) = resolve_anchor(app) {
        let _ = pet.set_position(Position::Logical(LogicalPosition::new(
            (right - PET_WIDTH).round(),
            top.round(),
        )));
    }
}

fn position_hud_window(hud: &WebviewWindow, app: &AppHandle, height: f64) {
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        use objc2_foundation::{NSPoint, NSRect, NSSize};

        let hud_clone = hud.clone();
        let _ = hud.run_on_main_thread(move || {
            let Ok(raw_ptr) = hud_clone.ns_window() else {
                return;
            };
            unsafe {
                let ns_win = raw_ptr as *mut AnyObject;
                let cur: NSRect = msg_send![ns_win, frame];
                let top = cur.origin.y + cur.size.height;
                let next = NSRect::new(
                    NSPoint::new(cur.origin.x, (top - height).round()),
                    NSSize::new(HUD_WIDTH, height.round()),
                );
                let _: () = msg_send![ns_win, setFrame: next, display: true, animate: false];
            }
        });
        let _ = app;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = hud.set_size(Size::Logical(LogicalSize::new(HUD_WIDTH, height)));
        if let Some((right, top)) = resolve_anchor(app) {
            let _ = hud.set_position(Position::Logical(LogicalPosition::new(
                (right - HUD_WIDTH).round(),
                (top + PET_HEIGHT + PANEL_GAP).round(),
            )));
        }
    }
}

#[cfg(target_os = "macos")]
fn configure_nonactivating_panel(window: &WebviewWindow) {
    use objc2::ffi::object_setClass;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_app_kit::{NSFloatingWindowLevel, NSWindowCollectionBehavior, NSWindowStyleMask};

    let window_clone = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(raw_ptr) = window_clone.ns_window() else {
            return;
        };
        unsafe {
            let ns_win = raw_ptr as *mut AnyObject;
            if let Some(panel_cls) = AnyClass::get(c"NSPanel") {
                object_setClass(ns_win, panel_cls);
            }
            let current_mask: usize = msg_send![ns_win, styleMask];
            let next_mask = current_mask | NSWindowStyleMask::NonactivatingPanel.0;
            let _: () = msg_send![ns_win, setStyleMask: next_mask];
            let _: () = msg_send![ns_win, setHidesOnDeactivate: false];
            let _: () = msg_send![ns_win, setFloatingPanel: true];
            let _: () = msg_send![ns_win, setWorksWhenModal: true];
            let _: () = msg_send![ns_win, setAcceptsMouseMovedEvents: true];
            let _: () = msg_send![ns_win, setLevel: NSFloatingWindowLevel];
            let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary;
            let _: () = msg_send![ns_win, setCollectionBehavior: behavior];
            let _: () = msg_send![ns_win, orderFrontRegardless];
        }
    });
}

fn show_without_activating(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;

        let window_clone = window.clone();
        let _ = window.run_on_main_thread(move || {
            let Ok(raw_ptr) = window_clone.ns_window() else {
                return;
            };
            unsafe {
                let ns_win = raw_ptr as *mut AnyObject;
                let _: () = msg_send![ns_win, orderFrontRegardless];
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.show();
    }
}
