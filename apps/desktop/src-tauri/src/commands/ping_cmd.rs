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

    // ── Paso 5: Ejecutar agy -p "k"  (modo print, sin ventana visible) ──────
    // NOTA: `agy -p "prompt"` es el modo no-interactivo correcto.
    // `/chat` es un slash-command solo para modo interactivo, no para -p.
    let message = "k";
    let ping_result = run_agy_chat(message);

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
            provider,
            device_id,
            success,
            error: error_msg.clone(),
            duration_ms: Some(duration_ms as i64),
            is_manual: true,
        })
        .send()
        .await;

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

/// Ejecuta `agy -p <message>` sin ventana visible (modo print no-interactivo).
fn run_agy_chat(message: &str) -> std::io::Result<std::process::Output> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("agy")
            .args(["-p", message])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("agy")
            .args(["-p", message])
            .output()
    }
}
