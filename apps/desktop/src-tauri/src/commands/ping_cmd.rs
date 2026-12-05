//! Ping real para cuentas agy — arranca el cooldown sin interrumpir sesiones activas.
//!
//! # Por qué no se usa HTTP directo
//!
//! La API `cloudcode-pa.googleapis.com` devuelve HTTP 403 para cuentas personales
//! (solo funciona con cuentas Enterprise/Workspace). El único método que consume cuota
//! real en cuentas personales es `agy --print /chat "k"` via CLI.
//!
//! # Estrategia de seguridad ante sesiones activas
//!
//! 1. Verificar que NO haya procesos `agy`/`antigravity` corriendo → abortar si los hay.
//! 2. Leer la credencial actual del Credential Manager → guardar como backup en memoria.
//! 3. Escribir la credencial de la cuenta objetivo (desde la bóveda) en el Credential Manager.
//! 4. Ejecutar `agy --print /chat "k"` para consumir ~1 token y arrancar el reloj.
//! 5. Restaurar la credencial original INMEDIATAMENTE — incluso si el ping falla.
//! 6. Registrar el resultado en el VPS.

use crate::api_client::{http_client, PostPingPayload, SERVER_URL};
use crate::commands::switch_cmd::{detect_running_agent_processes, read_agy_credential, restore_agy_credential};
use crate::commands::vault::VaultState;
use serde::{Deserialize, Serialize};
use tauri::{command, State};
use tracing::{info, warn};

/// Resultado del ping real devuelto al frontend.
#[derive(Debug, Serialize, Deserialize)]
pub struct RealPingResult {
    /// Si el ping se ejecutó con éxito y consumió cuota.
    pub success: bool,
    /// Mensaje de error si `success = false`.
    pub error: Option<String>,
    /// Email / ID de la cuenta que recibió el ping.
    pub account_id: String,
    /// Duración total en ms (incluye swap + ping + restore).
    pub duration_ms: u64,
    /// Mensaje enviado a agy.
    pub message_sent: String,
    /// Si se abortó por procesos activos de agy.
    pub aborted_by_active_processes: bool,
    /// Procesos activos que bloquearon el ping.
    pub blocking_processes: Vec<String>,
}

/// Ejecuta un ping real para la cuenta indicada.
///
/// Solo funciona si no hay procesos activos de agy/Antigravity corriendo
/// (para no interrumpir sesiones en curso). Si `force = true` se salta esa guarda.
#[command]
pub async fn execute_real_ping(
    vault_state: State<'_, VaultState>,
    account_id: String,
    provider: String,
    // Pool al que corresponde el ping (ej: "gemini-weekly").
    // Se registra en ping_log para saber qué pool fue pingeado y no repetir innecesariamente.
    pool: String,
    device_id: String,
    force: bool,
) -> Result<RealPingResult, String> {
    let start = std::time::Instant::now();

    if provider != "agy" {
        return Err(format!(
            "execute_real_ping solo soporta proveedor 'agy', recibido: '{provider}'"
        ));
    }

    // ── Paso 1: Detectar procesos activos de agy ─────────────────────────────
    let running = detect_running_agent_processes();
    let agy_processes: Vec<String> = running
        .into_iter()
        .filter(|p| {
            let lower = p.to_lowercase();
            lower.contains("antigravity") || lower.contains("agy")
        })
        .collect();

    if !agy_processes.is_empty() && !force {
        return Ok(RealPingResult {
            success: false,
            error: Some(format!(
                "Ping abortado: hay procesos activos de agy que podrían interrumpirse: {}. \
                 Ciérralos primero o usa force=true bajo tu propio riesgo.",
                agy_processes.join(", ")
            )),
            account_id,
            duration_ms: start.elapsed().as_millis() as u64,
            message_sent: String::new(),
            aborted_by_active_processes: true,
            blocking_processes: agy_processes,
        });
    }

    // ── Paso 2: Obtener credencial de la bóveda ───────────────────────────────
    let (email, credential_json) = {
        let guard = vault_state.vault.lock().unwrap();
        match &*guard {
            Some(vault) if vault.is_unlocked() => {
                let accounts = &vault.state().accounts;
                let found = accounts
                    .iter()
                    .find(|a| a.id.to_string() == account_id || a.alias == account_id);

                match found {
                    Some(acc) => {
                        let uid = acc.id;
                        let email = vault
                            .decrypt_account_email(uid)
                            .map_err(|e| format!("Error descifrando email: {e}"))?;
                        let tokens = vault.decrypt_account_tokens(uid).unwrap_or(None);
                        (email, tokens)
                    }
                    None => {
                        return Err(format!(
                            "Cuenta '{}' no encontrada en la bóveda.",
                            account_id
                        ))
                    }
                }
            }
            Some(_) => return Err("La bóveda está bloqueada. Desbloquea primero.".into()),
            None => return Err("No hay bóveda cargada.".into()),
        }
    };

    let token_json = match credential_json {
        Some(j) => j,
        None => {
            return Err(format!(
                "La cuenta '{}' no tiene credenciales completas guardadas. \
                 Elimínala y vuelve a importarla desde Mis Cuentas.",
                account_id
            ))
        }
    };

    // Desde aquí en adelante todo es Windows-only: el `cfg(not)` retorna arriba.
    execute_real_ping_windows(
        account_id,
        provider,
        pool,
        device_id,
        email,
        token_json,
        start,
    )
    .await
}

/// Implementación Windows del ping real.
/// Se separa en función propia para mantener el código limpio sin bloques cfg anidados.
async fn execute_real_ping_windows(
    account_id: String,
    provider: String,
    pool: String,
    device_id: String,
    email: String,
    token_json: String,
    start: std::time::Instant,
) -> Result<RealPingResult, String> {
    // ── Paso 3: Backup de la credencial actual en Credential Manager ──────────
    let backup_json: Option<String> = read_agy_credential();

    // ── Paso 4: Escribir credencial de la cuenta objetivo ────────────────────
    write_cred_to_credman(&email, &token_json)?;
    info!("🏓 Ping: credencial de '{}' cargada en Credential Manager.", email);

    // ── Paso 5: Seleccionar modelo según pool ────────────────────────────────
    // agy -p "k" usa el modelo que esté configurado. Para que el ping consuma
    // del pool correcto se pasa --model <id> directamente al comando de ping.
    // Usamos `agy models` para obtener los IDs disponibles en esta cuenta.
    let model_id = select_model_id_for_pool(&pool);

    // ── Paso 5b: Ejecutar agy -p "k" [--model <id>] ──────────────────────────
    let message = "k";
    let ping_result = run_agy_chat(message, model_id.as_deref());

    // ── Paso 5b: Leer cuota real mientras la cuenta objetivo está activa ──────
    // La credencial todavía apunta a la cuenta que acabamos de pinguear.
    // Lanzamos `agy --print /usage` para obtener todos los pools actualizados
    // y los subimos al VPS — así la lista de ping se actualiza sin esperar al poller.
    let quota_readings = read_quota_post_ping(&account_id, &provider, &device_id);

    // ── Paso 6: Restaurar credencial original INMEDIATAMENTE ─────────────────
    // Esto ocurre SIEMPRE, independientemente del resultado del ping.
    match backup_json {
        Some(ref json) => {
            restore_agy_credential(json.as_bytes());
            info!("✅ Ping: credencial original restaurada en Credential Manager.");
        }
        None => {
            delete_cred_from_credman();
            warn!("⚠️ Ping: no había credencial previa — se eliminó la temporal.");
        }
    }

    let duration_ms = start.elapsed().as_millis() as u64;

    // ── Paso 7: Evaluar resultado ─────────────────────────────────────────────
    let (success, error_msg) = match ping_result {
        Ok(output) if output.status.success() => {
            info!("✅ Ping exitoso para '{}' ({} ms)", email, duration_ms);
            (true, None)
        }
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            let err = if !stderr.is_empty() { stderr } else { stdout };
            warn!("❌ Ping fallido para '{}': {}", email, err);
            (false, Some(err))
        }
        Err(e) => {
            warn!("❌ No se pudo ejecutar agy: {}", e);
            (false, Some(format!("No se pudo ejecutar agy: {e}")))
        }
    };

    // ── Paso 8: Registrar en VPS (best-effort) ────────────────────────────────
    let _ = http_client()
        .post(&format!("{SERVER_URL}/api/pings"))
        .json(&PostPingPayload {
            account_id: account_id.clone(),
            provider: provider.clone(),
            pool: pool.clone(),
            device_id: device_id.clone(),
            success,
            error: error_msg.clone(),
            duration_ms: Some(duration_ms as i64),
            is_manual: true,
        })
        .send()
        .await;

    // ── Paso 9: Subir lecturas de cuota post-ping al VPS (best-effort) ────────
    // Si se pudieron leer, las subimos ahora — así la lista de ping se actualiza
    // con datos reales sin esperar al próximo ciclo del poller regular.
    for payload in quota_readings {
        let _ = http_client()
            .post(&format!("{SERVER_URL}/api/quota/readings"))
            .json(&payload)
            .send()
            .await;
    }
    info!("📊 Lecturas de cuota post-ping subidas al VPS.");

    Ok(RealPingResult {
        success,
        error: error_msg,
        account_id,
        duration_ms,
        message_sent: message.to_string(),
        aborted_by_active_processes: false,
        blocking_processes: Vec::new(),
    })
}

// ── Helpers Windows ───────────────────────────────────────────────────────────

/// Lee la cuota actual de agy (`agy --print /usage`) mientras la cuenta objetivo
/// está activa en el Credential Manager, y devuelve los payloads listos para
/// subir a `/api/quota/readings`. Operación best-effort: si falla, devuelve Vec vacío.
///
/// Se llama ANTES de restaurar la credencial original para que `agy /usage`
/// lea los datos de la cuenta que acabamos de pinguear.
fn read_quota_post_ping(
    account_id: &str,
    provider: &str,
    device_id: &str,
) -> Vec<serde_json::Value> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let output = match std::process::Command::new("agy")
            .args(["--print", "/usage"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(o) if o.status.success() => o,
            Ok(o) => {
                warn!(
                    "⚠️ agy /usage falló ({}): {}",
                    o.status,
                    String::from_utf8_lossy(&o.stderr).trim()
                );
                return vec![];
            }
            Err(e) => {
                warn!("⚠️ No se pudo ejecutar agy /usage: {e}");
                return vec![];
            }
        };

        let text = String::from_utf8_lossy(&output.stdout);
        parse_quota_to_payloads(&text, account_id, provider, device_id)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (account_id, provider, device_id);
        vec![]
    }
}

/// Parsea la salida de `agy --print /usage` y devuelve payloads JSON para el VPS.
/// Soporta tanto el formato multi-línea (`GEMINI MODELS` / `Weekly Limit Remaining` / `99.30%` /
/// `Refreshes in 5d 15h 14m` o `Quota available`) como el formato de una línea:
/// ```text
/// Gemini Models          Weekly Limit Remaining     100%  2026-12-01 19:19 CST
/// ```
fn parse_quota_to_payloads(
    text: &str,
    account_id: &str,
    provider: &str,
    device_id: &str,
) -> Vec<serde_json::Value> {
    let mut payloads = Vec::new();
    let now = chrono::Utc::now();

    let push_payload = |payloads: &mut Vec<serde_json::Value>,
                        window: &str,
                        percent_remaining: f64,
                        reset_time: Option<String>| {
        let pool = format!("gemini-{window}");
        let percent_used = 100.0 - percent_remaining;
        const ESTIMATED_LIMIT: i64 = 1_000_000;
        let tokens_used = ((percent_used / 100.0) * ESTIMATED_LIMIT as f64) as i64;
        payloads.push(serde_json::json!({
            "account_id":    account_id,
            "provider":      provider,
            "pool":          pool,
            "tokens_used":   tokens_used,
            "tokens_limit":  ESTIMATED_LIMIT,
            "percent_used":  percent_used,
            "reset_time":    reset_time,
            "source":        device_id,
        }));
        info!(
            "📊 Cuota post-ping leída: {} {} → {:.1}% usado",
            account_id, pool, percent_used
        );
    };

    let mut in_gemini_block = false;
    let mut block_window = "weekly";
    let mut block_pct: Option<f64> = None;
    let mut block_reset: Option<String> = None;

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();

        if lower.starts_with("gemini") {
            if in_gemini_block {
                if let Some(pct) = block_pct.take() {
                    push_payload(&mut payloads, block_window, pct, block_reset.take());
                }
                in_gemini_block = false;
            }

            let window = if lower.contains("five hour") { "5h" } else { "weekly" };
            let pct_same_line: Option<f64> = trimmed
                .split_whitespace()
                .find(|t| t.ends_with('%'))
                .and_then(|t| t.trim_end_matches('%').parse().ok());

            if let Some(percent_remaining) = pct_same_line {
                let tokens: Vec<&str> = trimmed.split_whitespace().collect();
                let reset_time: Option<String> = tokens
                    .iter()
                    .enumerate()
                    .find(|(_, t)| {
                        t.len() >= 10
                            && t.starts_with("20")
                            && t.chars().nth(4) == Some('-')
                            && t.chars().nth(7) == Some('-')
                    })
                    .map(|(i, t)| {
                        if t.contains('T') {
                            t.to_string()
                        } else if i + 2 < tokens.len() {
                            format!("{} {} {}", t, tokens[i + 1], tokens[i + 2])
                        } else {
                            t.to_string()
                        }
                    })
                    .and_then(|ts| if ts.starts_with("1970") { None } else { Some(ts) });

                push_payload(&mut payloads, window, percent_remaining, reset_time);
            } else {
                in_gemini_block = true;
                block_window = window;
                block_pct = None;
                block_reset = None;
            }
            continue;
        }

        if in_gemini_block {
            if trimmed.starts_with('│') || trimmed.starts_with('─') || trimmed.starts_with('└') {
                if let Some(pct) = block_pct.take() {
                    push_payload(&mut payloads, block_window, pct, block_reset.take());
                }
                in_gemini_block = false;
                continue;
            }

            if lower.contains("five hour") {
                block_window = "5h";
            } else if lower.contains("weekly") {
                block_window = "weekly";
            }

            if let Some(pct) = trimmed
                .split_whitespace()
                .find(|t| t.ends_with('%'))
                .and_then(|t| t.trim_end_matches('%').parse::<f64>().ok())
            {
                block_pct = Some(pct);
            }

            if lower.starts_with("refreshes in ") {
                let mut days: i64 = 0;
                let mut hours: i64 = 0;
                let mut mins: i64 = 0;
                for tok in lower.split_whitespace().skip(2) {
                    if let Some(v) = tok.strip_suffix('d').and_then(|s| s.parse::<i64>().ok()) {
                        days = v;
                    } else if let Some(v) = tok.strip_suffix('h').and_then(|s| s.parse::<i64>().ok()) {
                        hours = v;
                    } else if let Some(v) = tok.strip_suffix('m').and_then(|s| s.parse::<i64>().ok()) {
                        mins = v;
                    }
                }
                if days > 0 || hours > 0 || mins > 0 {
                    let target = now
                        + chrono::Duration::days(days)
                        + chrono::Duration::hours(hours)
                        + chrono::Duration::minutes(mins);
                    block_reset = Some(target.to_rfc3339());
                }
            } else if lower.contains("quota available") {
                block_reset = None;
            }
        }
    }

    if in_gemini_block {
        if let Some(pct) = block_pct.take() {
            push_payload(&mut payloads, block_window, pct, block_reset.take());
        }
    }

    payloads
}

/// Escribe el token JSON en `gemini:antigravity` del Credential Manager.
fn write_cred_to_credman(email: &str, token_json: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::TRUE;
        use windows_sys::Win32::Security::Credentials::{
            CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        };

        fn to_wide(s: &str) -> Vec<u16> {
            OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        }

        let target_w = to_wide("gemini:antigravity");
        let username_w = to_wide(email);
        let blob = token_json.as_bytes();

        let cred = CREDENTIALW {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: target_w.as_ptr() as *mut _,
            Comment: std::ptr::null_mut(),
            LastWritten: unsafe { std::mem::zeroed() },
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_ptr() as *mut _,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: std::ptr::null_mut(),
            UserName: username_w.as_ptr() as *mut _,
        };

        let ok = unsafe { CredWriteW(&cred, 0) };
        if ok != TRUE {
            return Err(format!(
                "No se pudo escribir credencial de '{}' en Credential Manager.",
                email
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (email, token_json);
        Err("Credential Manager solo disponible en Windows.".into())
    }
}

/// Elimina `gemini:antigravity` del Credential Manager.
fn delete_cred_from_credman() {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
        let target_w: Vec<u16> = OsStr::new("gemini:antigravity")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
    }
}

/// Consulta `agy models` y devuelve el ID del modelo Gemini adecuado para el pool.
///
/// La salida de `agy models` tiene el formato "id\tNombre legible" por línea:
///   gemini-4-hydrogen-medium   Gemini 4 Hydrogen (Medium)
///
/// El ID se pasa luego con `agy --model <id> -p "k"` para que el ping use
/// el modelo correcto sin modificar la configuración persistente de agy.
///
/// Devuelve None para pools de codex o si no aplica cambio de modelo.
fn select_model_id_for_pool(pool: &str) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        if !pool.starts_with("gemini") {
            return None; // codex u otro proveedor: no aplica
        }

        // ID de fallback conocido si `agy models` falla
        let fallback_id = "gemini-4-hydrogen-medium";

        // Ejecutar `agy models` — la salida contiene "id\tNombre" por línea
        let model_id = match std::process::Command::new("agy")
            .args(["models"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(out) => {
                // Combinar stdout + stderr (agy imprime a stderr el "Fetching...")
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                // Las líneas de modelo van a stdout en formato "id\tNombre"
                let text = if stdout.contains('\t') { stdout } else { stderr };

                text.lines()
                    .filter_map(|l| {
                        // Extraer sólo el ID (antes del tab)
                        let id = l.splitn(2, '\t').next()?.trim();
                        if id.is_empty() { None } else { Some(id.to_string()) }
                    })
                    .find(|id| id.starts_with("gemini"))
                    .unwrap_or_else(|| {
                        warn!(
                            "⚠️ No se encontró modelo Gemini para pool '{}' en 'agy models'. \
                             Usando fallback '{}'",
                            pool, fallback_id
                        );
                        fallback_id.to_string()
                    })
            }
            Err(e) => {
                warn!(
                    "⚠️ Error ejecutando 'agy models' para pool '{}': {}. \
                     Usando fallback '{}'",
                    pool, e, fallback_id
                );
                fallback_id.to_string()
            }
        };

        info!("🔄 Modelo seleccionado para pool '{}': '{}'", pool, model_id);
        Some(model_id)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pool;
        None
    }
}

/// Ejecuta `agy -p <message> [--model <model_id>]` sin ventana visible.
///
/// Si `model_id` es Some, se pasa `--model <id>` para que el ping use
/// el modelo correcto para el pool, sin modificar la configuración de agy.
fn run_agy_chat(message: &str, model_id: Option<&str>) -> std::io::Result<std::process::Output> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = std::process::Command::new("agy");
        // Pasar --model ANTES de -p (el orden importa en algunos CLIs)
        if let Some(mid) = model_id {
            cmd.args(["--model", mid]);
        }
        cmd.args(["-p", message])
           .creation_flags(CREATE_NO_WINDOW)
           .output()
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = std::process::Command::new("agy");
        if let Some(mid) = model_id {
            cmd.args(["--model", mid]);
        }
        cmd.args(["-p", message]).output()
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Comando: leer cuota de la cuenta actualmente activa en el Credential Manager
// ─────────────────────────────────────────────────────────────────────────────

/// Lee la cuota de la cuenta ACTUALMENTE activa en el Credential Manager
/// (la que agy usa ahora mismo) y la sube al VPS.
///
/// Se invoca desde el frontend después de hacer un switch de cuenta, para que
/// la pantalla de inicio refleje de inmediato la cuota real de la nueva cuenta
/// sin esperar el siguiente ciclo del poller (10 minutos).
///
/// # Parámetros
/// - `account_id`: UUID de la cuenta en la bóveda (para etiquetar la lectura en el VPS)
/// - `provider`: "agy" u otro
/// - `device_id`: identificador de esta instalación
#[command]
pub async fn read_quota_current_account(
    account_id: String,
    provider: String,
    device_id: String,
) -> Result<usize, String> {
    if provider != "agy" {
        // Codex/otros: el poller ya los maneja
        return Ok(0);
    }

    let readings = read_quota_post_ping(&account_id, &provider, &device_id);
    let count = readings.len();

    for payload in readings {
        let _ = http_client()
            .post(&format!("{SERVER_URL}/api/quota/readings"))
            .json(&payload)
            .send()
            .await;
    }

    info!("📊 read_quota_current_account: {} lecturas subidas para {}", count, account_id);
    Ok(count)
}
