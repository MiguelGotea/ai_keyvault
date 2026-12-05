//! Tests de provider agy — usan salida fake de los formatos reales verificados.

use ai_keyvault_provider_agy::quota::{parse_usage_output, AgyPool};

// ─────────────────────────────────────────────────────────────────────────────
// Test 1: Parsear salida legacy con cuota parcial — solo pool Gemini
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_con_cuota_parcial() {
    let fake_output = "\
Quota:
Gemini Models          Weekly Limit Remaining     98%   2026-12-01 19:19 CST
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear correctamente");
    assert_eq!(readings.len(), 1, "Debe existir 1 pool (gemini-weekly)");

    let gemini = readings.iter().find(|r| r.pool == AgyPool::Gemini).unwrap();
    assert!(
        (gemini.percent_remaining - 98.0).abs() < 0.01,
        "% Gemini incorrecto: {}",
        gemini.percent_remaining
    );
    assert_eq!(gemini.window, "weekly", "Gemini debe ser ventana weekly");
    assert!(
        gemini.reset_at.is_some(),
        "Gemini debe tener reset_at cuando hay consumo"
    );
    assert!(gemini.account_email.is_none());
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 2: Parsear salida con cuota al 100%
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_cuota_completa() {
    let fake_output = "\
Gemini Models          Weekly Limit Remaining     100%  2026-12-01 19:19 CST
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear cuota al 100%");
    assert_eq!(readings.len(), 1);

    let r = &readings[0];
    assert!(
        (r.percent_remaining - 100.0).abs() < 0.01,
        "% debe ser 100.0, got {}",
        r.percent_remaining
    );
    assert!(
        (r.percent_used - 0.0).abs() < 0.01,
        "% usado debe ser 0.0, got {}",
        r.percent_used
    );
    assert!(r.reset_at.is_some(), "reset_at debe estar presente");
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 3: Timestamp ISO 8601 se guarda como string válido
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_reset_at_es_iso8601_valido() {
    let fake_output = "Gemini Models\tWeekly Limit Remaining\t50%\t2026-12-02T00:32:25Z\n";

    let readings = parse_usage_output(fake_output).expect("Debe parsear");
    assert_eq!(readings.len(), 1);
    let gemini = &readings[0];

    if let Some(ref reset) = gemini.reset_at {
        let parsed: chrono::DateTime<chrono::Utc> =
            chrono::DateTime::parse_from_rfc3339(reset).unwrap().into();
        assert!(
            parsed > chrono::Utc::now() - chrono::Duration::days(3650),
            "reset_at debe ser fecha RFC3339 válida"
        );
        assert_eq!(reset, "2026-12-02T00:32:25Z");
    } else {
        panic!("Gemini debe tener reset_at");
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 4: Timestamp local ("2026-12-01 19:19 CST") se guarda como string
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_reset_at_formato_local() {
    let fake_output = "\
Gemini Models          Weekly Limit Remaining     50%  2026-12-01 19:19 CST
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear");
    assert_eq!(readings.len(), 1);
    assert_eq!(
        readings[0].reset_at.as_deref(),
        Some("2026-12-01 19:19 CST"),
        "Debe guardar el timestamp local tal como viene"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 5: Parsing de blob de Credential Manager (fake_agy)
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_credential_blob() {
    use ai_keyvault_provider_agy::credential::AgyCredentialManager;

    let fake_blob = serde_json::json!({
        "token": {
            "access_token": "ya29.fake_token_for_test",
            "token_type": "Bearer",
            "refresh_token": "1//fake_refresh",
            "expiry": "2099-12-31T23:59:59+00:00",
            "expires_in": 3599
        },
        "auth_method": "oauth2",
        "id_token_email": "test@gmail.com",
        "writer_id": "test-writer"
    });

    let blob_bytes = serde_json::to_vec(&fake_blob).unwrap();
    let cred = AgyCredentialManager::parse_blob_for_test(&blob_bytes)
        .expect("Debe parsear el blob correctamente");

    assert_eq!(cred.access_token, "ya29.fake_token_for_test");
    assert_eq!(cred.email.as_deref(), Some("test@gmail.com"));
    assert!(cred.is_valid(), "Token con expiry 2099 debe ser válido");
    assert!(
        cred.minutes_remaining().unwrap_or(0) > 100_000,
        "Debe tener muchos minutos restantes"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 6: Salida vacía devuelve error
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_salida_vacia_devuelve_error() {
    let result = parse_usage_output("   \n\n  ");
    assert!(result.is_err(), "Salida vacía debe devolver error");
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 7: Líneas irrelevantes se ignoran y solo se extrae Gemini
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_ignora_lineas_irrelevantes() {
    let fake_output = "\
Quota:
Some random header
Gemini Models          Weekly Limit Remaining  75%  2026-12-01 19:19 CST
Otro texto ignorado
Final line
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear 1 pool");
    assert_eq!(readings.len(), 1);
    assert_eq!(readings[0].pool, AgyPool::Gemini);
    assert_eq!(readings[0].window, "weekly");
    assert!((readings[0].percent_remaining - 75.0).abs() < 0.01);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 8: Nuevo formato multi-línea (/usage 2026-12) con Quota available
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_nuevo_formato_disponible() {
    let fake_output = "\
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
└ Models & Quota

  Account: test@gmail.com

GEMINI MODELS
  Models within this group: Gemini 4 Hydrogen

  Weekly Limit Remaining
    [██████████████████████████████████████████████████] 100.00%
    Quota available


  │Within each group, models share a weekly limit.
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear nuevo formato");
    assert_eq!(readings.len(), 1);
    assert_eq!(readings[0].pool, AgyPool::Gemini);
    assert_eq!(readings[0].window, "weekly");
    assert!((readings[0].percent_remaining - 100.0).abs() < 0.01);
    assert!((readings[0].percent_used - 0.0).abs() < 0.01);
    assert!(readings[0].reset_at.is_none());
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 9: Nuevo formato multi-línea (/usage 2026-12) con Refreshes in 5d 15h 14m
// ─────────────────────────────────────────────────────────────────────────────
#[test]
fn test_parse_usage_nuevo_formato_refreshes_in() {
    let fake_output = "\
└ Models & Quota

  Account: test2@gmail.com

GEMINI MODELS
  Models within this group: Gemini 4 Hydrogen

  Weekly Limit Remaining
    [██████████████████████████████████████████████████] 99.30%
    Refreshes in 5d 15h 14m
";

    let readings = parse_usage_output(fake_output).expect("Debe parsear nuevo formato");
    assert_eq!(readings.len(), 1);
    assert_eq!(readings[0].pool, AgyPool::Gemini);
    assert_eq!(readings[0].window, "weekly");
    assert!((readings[0].percent_remaining - 99.30).abs() < 0.01);
    assert!((readings[0].percent_used - 0.70).abs() < 0.01);
    let reset = readings[0].reset_at.as_ref().expect("Debe tener reset_at");
    let parsed = chrono::DateTime::parse_from_rfc3339(reset).expect("Debe ser RFC3339 válido");
    assert!(parsed > chrono::Utc::now() + chrono::Duration::days(5));
}
