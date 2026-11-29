/**
 * PingPage — Ping mínimo para cuentas con cuota alta.
 * Solo muestra cuentas que están en la bóveda.
 *
 * Flujo post-ping:
 * 1. Se muestra un modal bloqueante de pantalla completa con spinner.
 *    El modal impide cambiar de pestaña (evitando que el proceso se interrumpa).
 * 2. Al terminar el invoke(), se oculta el modal y el item de la lista.
 * 3. Se muestra una "card de espera" con spinner para esa cuenta.
 * 4. Se hace polling automático al servidor cada POLL_INTERVAL_MS
 *    hasta POLL_MAX_ATTEMPTS veces.
 * 5. Si en algún intento la cuenta ya no aparece en needs → la card desaparece.
 *    Si se agota el tiempo → la card también desaparece (el poller tardó más).
 */
import { invoke } from "@tauri-apps/api/core";
import { useState, useMemo, useEffect, useRef } from "react";
import { useCommand } from "../hooks/useCommand";
import type { PingNeedItem, AccountInfo } from "../types/api";
import es from "../i18n/es.json";

const POLL_INTERVAL_MS = 15_000;  // cada 15 s
const POLL_MAX_ATTEMPTS = 6;      // máximo 90 s de espera

/** Metadatos de una cuenta que espera confirmación post-ping. */
interface PendingRefresh {
  key: string;
  account_id: string;
  alias: string;
  pool: string;
  pingDurationMs: number;
  startedAt: number;    // Date.now() al iniciar el polling
  attempt: number;      // intento actual (0-based)
}

export default function PingPage() {
  const [pinging, setPinging] = useState<string | null>(null);
  const [pingingItem, setPingingItem] = useState<PingNeedItem | null>(null); // para el modal
  const [cancelled, setCancelled] = useState(false);
  const cancelRef = useRef(false); // ref para leer en el async handler
  const [results, setResults] = useState<Record<string, string>>({});
  // Items ya pingeados — ocultos de la lista principal
  const [pingedKeys, setPingedKeys] = useState<Set<string>>(new Set());
  // Items esperando confirmación de cuota actualizada
  const [pendingRefresh, setPendingRefresh] = useState<PendingRefresh[]>([]);

  // Cuentas de la bóveda (fuente de verdad)
  const vaultAccounts = useCommand<AccountInfo[]>("list_vault_accounts", {});
  const needs = useCommand<PingNeedItem[]>("get_pings_needs", { maxPct: 80 });

  // D-02: filtrar por UUID de bóveda y mostrar alias
  const accountById = useMemo(
    () => new Map((vaultAccounts.data ?? []).map(a => [a.id, a])),
    [vaultAccounts.data]
  );

  const filteredNeeds = useMemo(
    () =>
      (needs.data ?? [])
        .filter(item => accountById.has(item.account_id))
        .filter(item => !pingedKeys.has(`${item.provider}:${item.account_id}:${item.pool}`)),
    [needs.data, accountById, pingedKeys]
  );

  // ── Polling post-ping ───────────────────────────────────────────────────────
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (pendingRefresh.length === 0) {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    if (pollTimerRef.current) return; // ya hay un timer activo

    pollTimerRef.current = setInterval(() => {
      needs.refetch();

      setPendingRefresh(prev => {
        const stillPending = prev
          .map(p => ({ ...p, attempt: p.attempt + 1 }))
          .filter(p => {
            // Quitar si el servidor ya no la lista entre las que necesitan ping
            const stillInNeeds = (needs.data ?? []).some(
              n => `${n.provider}:${n.account_id}:${n.pool}` === p.key
            );
            // O si agotó los intentos
            return stillInNeeds && p.attempt < POLL_MAX_ATTEMPTS;
          });
        return stillPending;
      });
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [pendingRefresh.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Acción ping ─────────────────────────────────────────────────────────────
  async function doPing(item: PingNeedItem) {
    const key = `${item.provider}:${item.account_id}:${item.pool}`;
    // Mostrar modal bloqueante — impide cambiar de pestaña durante el proceso
    setPinging(key);
    setPingingItem(item);
    cancelRef.current = false;
    setCancelled(false);
    try {
      type RealPingResult = {
        success: boolean;
        error: string | null;
        account_id: string;
        duration_ms: number;
        message_sent: string;
        aborted_by_active_processes: boolean;
        blocking_processes: string[];
      };
      const result = await invoke<RealPingResult>("execute_real_ping", {
        accountId: item.account_id,
        provider: item.provider,
        pool: item.pool,
        deviceId: "desktop-dev",
        force: false,
      });

      // Si el usuario canceló (aunque el ping ya terminó), solo mostrar aviso
      if (cancelRef.current) {
        setResults(r => ({ ...r, [key]: "⚠️ Proceso completado (cancelación solicitada tardíamente — resultado ignorado)." }));
        return;
      }

      if (result.aborted_by_active_processes) {
        setResults(r => ({
          ...r,
          [key]: `⚠️ Sesión activa detectada (${result.blocking_processes.join(", ")}). Cierra agy primero.`,
        }));
      } else if (result.success) {
        // 1. Ocultar de la lista principal
        setPingedKeys(prev => new Set([...prev, key]));
        // 2. Encolar en espera de confirmación (spinner)
        const alias = accountById.get(item.account_id)?.alias ?? item.account_id;
        setPendingRefresh(prev => [
          ...prev,
          {
            key,
            account_id: item.account_id,
            alias,
            pool: item.pool,
            pingDurationMs: result.duration_ms,
            startedAt: Date.now(),
            attempt: 0,
          },
        ]);
        // 3. Refrescar inmediatamente — el ping_cmd ya subió las lecturas de cuota al VPS
        needs.refetch();
      } else {
        setResults(r => ({
          ...r,
          [key]: `❌ ${result.error ?? "Error desconocido"}`,
        }));
      }
    } catch (e) {
      if (!cancelRef.current) {
        setResults(r => ({ ...r, [key]: `❌ ${String(e)}` }));
      }
    } finally {
      // Ocultar modal bloqueante siempre
      setPinging(null);
      setPingingItem(null);
      cancelRef.current = false;
    }
  }

  function handleCancelPing() {
    // No podemos cancelar el proceso Rust ya iniciado, pero podemos marcar
    // que ignoraremos el resultado y ocultar el modal cuando termine.
    cancelRef.current = true;
    setCancelled(true);
  }

  const isLoading = needs.loading || vaultAccounts.loading;

  // Tiempo transcurrido como texto legible
  function elapsed(startedAt: number) {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  }

  return (
    <div style={styles.page}>
      <h2 style={styles.title}>{es.ping.titulo}</h2>
      <p style={styles.subtitle}>{es.ping.subtitulo}</p>
      <div style={styles.warningBox}>⚠️ {es.ping.advertencia}</div>

      {/* ── Modal bloqueante durante ping ── */}
      {pinging !== null && (
        <div style={styles.pingOverlay}>
          <div style={styles.pingModal}>
            <div style={{
              width: 40, height: 40, flexShrink: 0,
              border: "3px solid var(--color-border)",
              borderTopColor: "var(--color-primary)",
              borderRadius: "50%",
              animation: "spin 0.8s linear infinite",
            }} />
            <p style={styles.pingModalTitle}>
              {cancelled ? "Cancelando… espera que termine el proceso" : "Ejecutando ping…"}
            </p>
            <p style={styles.pingModalSub}>
              {accountById.get(pingingItem?.account_id ?? "")?.alias ?? pingingItem?.account_id ?? ""}
              {pingingItem ? ` · ${pingingItem.pool}` : ""}
            </p>
            <p style={styles.pingModalNote}>
              {cancelled
                ? "El ping continúa en segundo plano. No se guardará el resultado."
                : "No cambies de pestaña mientras se ejecuta el ping.\nEsto puede tardar 10–30 s."}
            </p>
            {!cancelled && (
              <button style={styles.cancelPingBtn} onClick={handleCancelPing}>
                Cancelar (emergencia)
              </button>
            )}
          </div>
        </div>
      )}

      {isLoading && <div style={styles.hint}>Verificando cuentas…</div>}
      {needs.error && <div style={styles.error}>{needs.error}</div>}

      {/* ── Cards de espera post-ping (spinner) ── */}
      {pendingRefresh.length > 0 && (
        <div style={styles.list}>
          {pendingRefresh.map(p => (
            <div key={p.key} style={styles.pendingRow}>
              <div style={styles.info}>
                <span style={styles.accountId}>{p.alias}</span>
                <span style={styles.meta}>{p.pool} · ping en {p.pingDurationMs} ms</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={styles.spinnerWrap}>
                  <span style={styles.spinnerSmall} />
                </span>
                <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
                  Esperando actualización de cuota… ({elapsed(p.startedAt)})
                </span>
                <button
                  style={styles.refreshBtn}
                  onClick={() => needs.refetch()}
                  title="Verificar ahora"
                >
                  🔄
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && (vaultAccounts.data ?? []).length === 0 && (
        <div style={styles.empty}>
          <span style={{ fontSize: 36 }}>🗝️</span>
          <p>No hay cuentas en la bóveda. Agrega una cuenta primero.</p>
        </div>
      )}

      {!isLoading && (vaultAccounts.data ?? []).length > 0 && filteredNeeds.length === 0 && pendingRefresh.length === 0 && (
        <div style={styles.empty}>
          <span style={{ fontSize: 36 }}>✅</span>
          <p>{es.ping.sin_cuentas}</p>
        </div>
      )}

      {filteredNeeds.length > 0 && (
        <div style={styles.list}>
          {filteredNeeds.map(item => {
            const key = `${item.provider}:${item.account_id}:${item.pool}`;
            return (
              <div key={key} style={styles.row}>
                <div style={styles.info}>
                  <span style={styles.accountId}>{accountById.get(item.account_id)?.alias ?? item.account_id}</span>
                  <span style={styles.meta}>
                    {item.provider} · {item.pool} · {item.percent_used.toFixed(1)}% usado
                  </span>
                  {item.reset_time && (() => {
                    const d = new Date(item.reset_time);
                    if (Number.isNaN(d.getTime()) || d.getFullYear() <= 1970) return null;
                    return (
                      <span style={styles.meta}>
                        Reinicia: {d.toLocaleString("es-MX")}
                      </span>
                    );
                  })()}
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  {results[key] && (
                    <span style={{ fontSize: 12, color: results[key].startsWith("✅") ? "var(--color-success)" : "var(--color-danger)" }}>
                      {results[key]}
                    </span>
                  )}
                  <button
                    style={styles.pingBtn}
                    onClick={() => doPing(item)}
                    disabled={pinging === key}
                  >
                    {pinging === key ? "Enviando…" : es.ping.boton_ping}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 24, display: "flex", flexDirection: "column", gap: 16 },
  title: { fontSize: 20, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  subtitle: { fontSize: 13, color: "var(--color-text-secondary)", margin: 0 },
  warningBox: { padding: "10px 14px", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: "var(--radius-md)", fontSize: 12, color: "#92400E" },
  hint: { color: "var(--color-text-secondary)", fontSize: 13 },
  error: { padding: "10px 14px", background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: "var(--radius-md)", fontSize: 12, color: "#991B1B" },
  empty: { display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: 48, color: "var(--color-text-secondary)", textAlign: "center" },
  list: { display: "flex", flexDirection: "column", gap: 8 },
  row: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", gap: 12, flexWrap: "wrap" as const },
  // Card de espera post-ping: fondo ligeramente azulado para distinguirla
  pendingRow: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", background: "color-mix(in srgb, var(--color-primary) 6%, var(--color-bg))", border: "1px solid color-mix(in srgb, var(--color-primary) 30%, transparent)", borderRadius: "var(--radius-md)", gap: 12, flexWrap: "wrap" as const },
  info: { display: "flex", flexDirection: "column" as const, gap: 3 },
  accountId: { fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--color-text)", fontWeight: 600 },
  meta: { fontSize: 11, color: "var(--color-text-disabled)" },
  pingBtn: { padding: "7px 14px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 13, cursor: "pointer", fontWeight: 600 },
  refreshBtn: { padding: "4px 8px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", background: "transparent", cursor: "pointer", fontSize: 14 },
  spinnerWrap: { display: "inline-flex", alignItems: "center", justifyContent: "center" },
  // spinner grande — usado en el modal bloqueante
  spinner: {
    display: "inline-block",
    width: 40,
    height: 40,
    flexShrink: 0,
    border: "3px solid var(--color-border)",
    borderTopColor: "var(--color-primary)",
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  // spinner pequeño inline — usado en las cards de espera post-ping
  spinnerSmall: {
    display: "inline-block",
    width: 16,
    height: 16,
    border: "2px solid color-mix(in srgb, var(--color-primary) 25%, transparent)",
    borderTopColor: "var(--color-primary)",
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  // ── Modal bloqueante durante el ping ──────────────────────────────────────
  // Cubre toda la ventana (encima del sidebar y el contenido) para impedir
  // que el usuario cambie de pestaña mientras el proceso Rust está en curso.
  pingOverlay: {
    position: "fixed" as const,
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 9000,
    backdropFilter: "blur(4px)",
  },
  pingModal: {
    background: "var(--color-bg)",
    border: "1px solid var(--color-border)",
    borderRadius: "var(--radius-lg)",
    padding: "36px 32px",
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: 14,
    maxWidth: 380,
    width: "90vw",
    textAlign: "center" as const,
    boxShadow: "0 8px 40px rgba(0,0,0,0.25)",
  },
  pingModalTitle: {
    fontSize: 16,
    fontWeight: 700,
    color: "var(--color-text)",
    margin: 0,
  },
  pingModalSub: {
    fontSize: 13,
    color: "var(--color-text-secondary)",
    fontFamily: "var(--font-mono)",
    margin: 0,
  },
  pingModalNote: {
    fontSize: 12,
    color: "var(--color-text-disabled)",
    margin: 0,
    lineHeight: 1.6,
    whiteSpace: "pre-line" as const,
  },
  cancelPingBtn: {
    marginTop: 6,
    padding: "5px 14px",
    border: "1px solid var(--color-border)",
    borderRadius: "var(--radius-md)",
    background: "transparent",
    color: "var(--color-text-disabled)",
    fontSize: 11,
    cursor: "pointer",
    letterSpacing: "0.01em",
  },
};
