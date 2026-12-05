//! Parser de la salida de `agy --print /usage` para leer cuota del pool Gemini.
//!
//! Formatos soportados:
//!
//! 1. Formato nuevo multi-línea (`/usage` 2026-12):
//! ```text
//! GEMINI MODELS
//!   Models within this group: Gemini 4 Hydrogen
//!
//!   Weekly Limit Remaining
//!     [██████████████████████████████████████████████████] 99.30%
//!     Refreshes in 5d 15h 14m
//! ```
//! (O `Quota available` cuando está al 100.00%).
//!
//! 2. Formato anterior de una línea por pool:
//! ```text
//! Quota:
//! Gemini Models          Weekly Limit Remaining     100%  2026-12-01 19:19 CST
//! ```

use crate::{AgyError, Result};
use chrono::{Duration, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::process::Command;

/// Identificador de pool de agy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AgyPool {
    /// Pool de modelos Gemini (ventana semanal).
    Gemini,
}

impl AgyPool {
    pub fn as_str(&self) -> &'static str {
        match self {
            AgyPool::Gemini => "gemini-weekly",
        }
    }
}

/// Lectura de cuota de un pool de agy.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyQuotaReading {
    pub pool: AgyPool,
    /// Ventana de tiempo: `"weekly"` o `"5h"`.
    pub window: String,
    /// Porcentaje RESTANTE (0.0 – 100.0). `100.0` = cuota disponible completa.
    pub percent_remaining: f64,
    /// Porcentaje CONSUMIDO (0.0 – 100.0). Derivado de `percent_remaining`.
    pub percent_used: f64,
    /// Timestamp del próximo reinicio (ISO 8601 o string local). `None` si no se pudo parsear.
    pub reset_at: Option<String>,
    /// Timestamp en que se tomó esta lectura.
    pub read_at: String,
    /// Correo de la cuenta activa al momento de la lectura.
    pub account_email: Option<String>,
}

/// Ejecuta `agy /usage` y devuelve la lectura del pool Gemini.
///
/// # Errores
/// - Si `agy` no está instalado o falla.
/// - Si la salida no tiene el formato esperado.
pub fn read_quota() -> Result<Vec<AgyQuotaReading>> {
    let output = Command::new("agy")
        .args(["--print", "/usage"])
        .output()
        .map_err(|e| AgyError::CommandError(format!("No se pudo ejecutar 'agy': {}", e)))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AgyError::CommandError(format!(
            "agy /usage salió con error: {stderr}"
        )));
    }

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let mut readings = parse_usage_output(&stdout)?;

    // Enriquecer con email de la cuenta activa
    let email = read_account_email();
    for r in &mut readings {
        r.account_email = email.clone();
    }

    Ok(readings)
}

/// Intenta obtener el email de la cuenta agy activa.
///
/// Estrategia (en orden):
/// 1. Windows Credential Manager (`gemini:antigravity` → `id_token_email`)
/// 2. `agy --print /account` como fallback subprocess
///
/// Devuelve `None` si ninguna estrategia funciona.
pub fn read_account_email() -> Option<String> {
    // 1. Credential Manager — más confiable, no lanza subprocess
    {
        use crate::credential::AgyCredentialManager;
        if let Ok(cred) = AgyCredentialManager::read() {
            if let Some(email) = cred.email {
                return Some(email);
            }
        }
    }

    // 2. Fallback: `agy --print /account`
    if let Ok(output) = Command::new("agy").args(["--print", "/account"]).output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            let email_re = Regex::new(r"[\w.+%-]+@[\w-]+\.[\w.]+").unwrap();
            if let Some(m) = email_re.find(&text) {
                return Some(m.as_str().to_string());
            }
        }
    }

    None
}

/// Parsea la salida de texto de `agy --print /usage` en lecturas estructuradas.
///
/// Soporta tanto el formato multi-línea (`GEMINI MODELS` / `Weekly Limit Remaining` / `99.30%` /
/// `Refreshes in 5d 15h 14m` o `Quota available`) como el formato de una línea por pool y el
/// formato ISO 8601 anterior.
///
/// Esta función es pública para permitir tests unitarios con salida fake.
pub fn parse_usage_output(text: &str) -> Result<Vec<AgyQuotaReading>> {
    let now = Utc::now();
    let read_at = now.to_rfc3339();

    // Porcentaje: "100%", "62%", "99.30%"
    let pct_re = Regex::new(r"(\d{1,3}(?:\.\d+)?)%").unwrap();
    // Timestamp: ISO 8601 "2026-12-02T00:32:25Z" O local "2026-12-01 19:19 CST"
    let ts_re = Regex::new(
        r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z|\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+[A-Z]{2,4})",
    )
    .unwrap();
    // Relativo: "Refreshes in 5d 15h 14m" (cualquier combinación de d, h, m)
    let rel_re =
        Regex::new(r"(?i)refreshes\s+in\s+(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?").unwrap();

    let mut readings = Vec::new();
    let mut in_gemini_block = false;
    let mut block_window = "weekly".to_string();
    let mut block_pct: Option<f64> = None;
    let mut block_reset: Option<String> = None;

    let flush_block = |readings: &mut Vec<AgyQuotaReading>,
                       in_block: &mut bool,
                       pct: &mut Option<f64>,
                       reset: &mut Option<String>,
                       window: &str| {
        if *in_block {
            if let Some(percent_remaining) = pct.take() {
                readings.push(AgyQuotaReading {
                    pool: AgyPool::Gemini,
                    window: window.to_string(),
                    percent_remaining,
                    percent_used: 100.0 - percent_remaining,
                    reset_at: reset.take(),
                    read_at: read_at.clone(),
                    account_email: None,
                });
            }
            *in_block = false;
        }
    };

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let lower = trimmed.to_lowercase();

        // Inicio de bloque o línea de Gemini
        if lower.starts_with("gemini") {
            flush_block(
                &mut readings,
                &mut in_gemini_block,
                &mut block_pct,
                &mut block_reset,
                &block_window,
            );

            let window = if lower.contains("five hour") {
                "5h".to_string()
            } else {
                "weekly".to_string()
            };

            if let Some(cap) = pct_re.captures(trimmed) {
                // Formato de una sola línea: porcentaje en la misma línea
                let percent_remaining = cap
                    .get(1)
                    .and_then(|m| m.as_str().parse::<f64>().ok())
                    .unwrap_or(100.0);
                let reset_at = ts_re
                    .captures(trimmed)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().to_string());

                readings.push(AgyQuotaReading {
                    pool: AgyPool::Gemini,
                    window,
                    percent_remaining,
                    percent_used: 100.0 - percent_remaining,
                    reset_at,
                    read_at: read_at.clone(),
                    account_email: None,
                });
            } else {
                // Formato multi-línea ("GEMINI MODELS")
                in_gemini_block = true;
                block_window = window;
                block_pct = None;
                block_reset = None;
            }
            continue;
        }

        if in_gemini_block {
            // Fin del bloque si comienza otro grupo o la nota al pie
            if trimmed.starts_with('│') || trimmed.starts_with('─') || trimmed.starts_with('└')
            {
                flush_block(
                    &mut readings,
                    &mut in_gemini_block,
                    &mut block_pct,
                    &mut block_reset,
                    &block_window,
                );
                continue;
            }

            if lower.contains("five hour") {
                block_window = "5h".to_string();
            } else if lower.contains("weekly") {
                block_window = "weekly".to_string();
            }

            if let Some(cap) = pct_re.captures(trimmed) {
                if let Some(pct) = cap.get(1).and_then(|m| m.as_str().parse::<f64>().ok()) {
                    block_pct = Some(pct);
                }
            }

            if let Some(cap) = ts_re.captures(trimmed) {
                block_reset = cap.get(1).map(|m| m.as_str().to_string());
            } else if let Some(cap) = rel_re.captures(trimmed) {
                let days = cap
                    .get(1)
                    .and_then(|m| m.as_str().parse::<i64>().ok())
                    .unwrap_or(0);
                let hours = cap
                    .get(2)
                    .and_then(|m| m.as_str().parse::<i64>().ok())
                    .unwrap_or(0);
                let mins = cap
                    .get(3)
                    .and_then(|m| m.as_str().parse::<i64>().ok())
                    .unwrap_or(0);
                if days > 0 || hours > 0 || mins > 0 {
                    let target = now
                        + Duration::days(days)
                        + Duration::hours(hours)
                        + Duration::minutes(mins);
                    block_reset = Some(target.to_rfc3339());
                }
            } else if lower.contains("quota available") {
                block_reset = None;
            }
        }
    }

    flush_block(
        &mut readings,
        &mut in_gemini_block,
        &mut block_pct,
        &mut block_reset,
        &block_window,
    );

    if readings.is_empty() {
        return Err(AgyError::CommandError(
            "No se pudieron parsear lecturas de cuota de la salida de 'agy /usage'".to_string(),
        ));
    }

    Ok(readings)
}

/// Verifica que el token de agy es válido ejecutando `agy models`.
/// No consume cuota de mensajes.
pub fn verify_token() -> Result<Vec<String>> {
    let output = Command::new("agy")
        .arg("models")
        .output()
        .map_err(|e| AgyError::CommandError(format!("No se pudo ejecutar 'agy models': {}", e)))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(AgyError::VerificationFailed(err));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let models: Vec<String> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.split_whitespace().next().unwrap_or(l).to_string())
        .collect();

    Ok(models)
}
