/**
 * DashboardPage — Dashboard principal de AI KeyVault.
 *
 * Separado por pestañas de proveedor (Antigravity / Codex) en formato tabla ordenable.
 * FUENTE DE VERDAD: Las cuentas vienen de la BÓVEDA (list_vault_accounts).
 * Los datos de cuota del VPS (get_stats_compare) se cruzan por UUID opaco.
 */
import { useEffect, useCallback, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useCommand } from "../hooks/useCommand";
import { useTheme } from "../hooks/useTheme";
import AccountDetailModal from "../components/AccountDetailModal";
import { isNoAgentOnPc } from "../utils/settings";
import agyLight from "../assets/agy-light.png";
import agyDark from "../assets/agy-dark.png";
import codexLight from "../assets/codex-light.png";
import codexDark from "../assets/codex-dark.png";
import type { PoolSummary, AccountInfo, PollerStatus, SwitchResult } from "../types/api";

type ProviderTab = "agy" | "codex";
type ProviderType = "agy" | "codex";
type SortField = "name" | "email" | "gemini" | "claude" | "quota";
type SortDir = "asc" | "desc";

function formatRelativeAge(isoDate: string | null | undefined): string {
  if (!isoDate) return "sin lecturas";
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return "fecha inválida";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `hace ${diffSec} s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `hace ${diffHr} h`;
  return `hace ${Math.floor(diffHr / 24)} d`;
}

function formatDateOnly(isoDate: string | null | undefined): string {
  if (!isoDate) return "—";
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "—";
  // Epoch (1970-01-01): agy lo emite para pools sin historial de uso → mostrar "Sin fecha"
  if (d.getFullYear() <= 1970) return "Sin fecha";
  return d.toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function getPctColor(pct: number | null): string {
  if (pct === null) return "var(--color-text-disabled)";
  if (pct >= 95) return "var(--color-danger)";
  if (pct >= 80) return "var(--color-warning)";
  return "var(--color-success)";
}

function QuotaCell({ pool }: { pool: PoolSummary | undefined }) {
  if (!pool) {
    return <span style={styles.noDataText}>Sin datos</span>;
  }
  const pct = Math.round(pool.current_percent_used);
  const color = getPctColor(pct);
  // Si no se ha consumido nada (0%), la fecha de reinicio no es significativa todavía.
  // Gemini devuelve una fecha real 7 días a futuro incluso sin uso → tratar igual que epoch.
  const dateStr = pct === 0 ? "Sin fecha" : formatDateOnly(pool.reset_time);

  return (
    <div style={styles.quotaCell}>
      <span style={{ ...styles.pctPill, color, borderColor: color }}>
        {pct}% usado
      </span>
      <span style={styles.resetDate} title="Fecha de renovación">
        ↻ {dateStr}
      </span>
    </div>
  );
}

export default function DashboardPage() {
  const theme = useTheme();
  const [activeTab, setActiveTab] = useState<ProviderTab>("agy");
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [pollerStarted, setPollerStarted] = useState(false);
  const [pollerError, setPollerError] = useState<string | null>(null);
  const [autolockError, setAutolockError] = useState<string | null>(null);
  const [switchingAccount, setSwitchingAccount] = useState<string | null>(null);
  const [switchMsg, setSwitchMsg] = useState<string | null>(null);
  const [canUndoSwitch, setCanUndoSwitch] = useState(false);
  const [undoingSwitch, setUndoingSwitch] = useState(false);
  const [detailAccount, setDetailAccount] = useState<AccountInfo | null>(null);
  const noAgentOnPc = isNoAgentOnPc();

  // ── Estado del modal Agregar cuenta ──────────────────────────────────────────
  const [showAddModal, setShowAddModal] = useState(false);
  const [addProvider, setAddProvider] = useState<ProviderType>("agy");
  const [addAlias, setAddAlias] = useState("");
  const [addImporting, setAddImporting] = useState(false);
  const [addLoadingQuota, setAddLoadingQuota] = useState(false); // spinner post-OAuth hasta que cuota cargue
  const [addError, setAddError] = useState<string | null>(null);
  const [addMsg, setAddMsg] = useState<string | null>(null);

  // 1. Cuentas de la bóveda (fuente de verdad)
  const vaultAccounts = useCommand<AccountInfo[]>("list_vault_accounts", {});

  // 2. Datos de cuota del VPS (todos los pools)
  const quota = useCommand<PoolSummary[]>("get_stats_compare", { days: 7 });

  // 3. Estado del poller (IPC)
  const pollerStatus = useCommand<PollerStatus>("get_poller_status", {});

  // Lanzar poller al abrir salvo que esté activo "Sin agente en esta PC" (Fase 26)
  useEffect(() => {
    if (noAgentOnPc) return;
    if (!pollerStarted) {
      invoke("start_poller")
        .then(() => {
          setPollerStarted(true);
          setPollerError(null);
          pollerStatus.refetch();
        })
        .catch((e: unknown) => {
          setPollerError(`No se pudo iniciar el poller: ${String(e)}`);
          pollerStatus.refetch();
        });
    }
  }, [noAgentOnPc, pollerStarted, pollerStatus.refetch]);

  useEffect(() => {
    const timer = setInterval(() => pollerStatus.refetch(), 15_000);
    return () => clearInterval(timer);
  }, [pollerStatus.refetch]);

  // Autobloqueo: reset en cada interacción
  const throttleRef = useRef(0);
  const handleActivity = useCallback(() => {
    const now = Date.now();
    if (now - throttleRef.current < 30_000) return;
    throttleRef.current = now;
    const minutes = parseInt(localStorage.getItem("autolock_minutes") ?? "0");
    if (minutes > 0) {
      invoke("reset_autolock_timer", { minutes }).catch((e: unknown) => {
        setAutolockError(`Error al reiniciar autobloqueo: ${String(e)}`);
      });
    }
  }, []);

  useEffect(() => {
    window.addEventListener("mousemove", handleActivity, { passive: true });
    window.addEventListener("keydown", handleActivity, { passive: true });
    return () => {
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("keydown", handleActivity);
    };
  }, [handleActivity]);

  const vaultList = vaultAccounts.data ?? [];
  const quotaPools = quota.data ?? [];

  // ── Handlers del modal Agregar cuenta ────────────────────────────────────────
  const openAddModal = useCallback(() => {
    setShowAddModal(true);
    setAddAlias("");
    setAddError(null);
  }, []);

  const handleAddImport = useCallback(async () => {
    if (!addAlias.trim()) {
      setAddError("Escribe un alias para identificar esta cuenta (ej: trabajo, personal).");
      return;
    }
    setAddImporting(true);
    setAddError(null);
    const aliasSnap = addAlias.trim();
    const providerSnap = addProvider;
    try {
      let result: { success: boolean; id: string | null; error: string | null };
      if (providerSnap === "agy") {
        result = await invoke("add_agy_account_oauth", { alias: aliasSnap });
      } else {
        result = await invoke("import_current_codex_credential", { alias: aliasSnap });
      }
      if (result.success) {
        // OAuth completado → mostrar spinner de carga de cuota sin cerrar el modal
        setAddImporting(false);
        setAddLoadingQuota(true);
        setAddAlias("");
        await Promise.all([vaultAccounts.refetch(), quota.refetch()]);
        const pName = providerSnap === "agy" ? "Antigravity" : "Codex";
        setAddMsg(`✅ Cuenta ${pName} '${aliasSnap}' guardada. Saldo cargado.`);
        setShowAddModal(false);
      } else {
        setAddError(result.error ?? "Error desconocido al importar.");
      }
    } catch (e) {
      setAddError(String(e));
    } finally {
      setAddImporting(false);
      setAddLoadingQuota(false);
    }
  }, [addAlias, addProvider, vaultAccounts, quota]);

  const handleCancelAddModal = useCallback(async () => {
    if (addImporting && addProvider === "agy") {
      try { await invoke("cancel_agy_oauth"); } catch (_) { /* best-effort */ }
    }
    setShowAddModal(false);
    setAddImporting(false);
    setAddLoadingQuota(false);
    setAddError(null);
  }, [addImporting, addProvider]);

  const agyAccounts = vaultList.filter(a => a.provider === "agy");
  const codexAccounts = vaultList.filter(a => a.provider === "codex");

  // Índice de pools por account_id del VPS
  const poolsByVpsId = useMemo(
    () =>
      quotaPools.reduce<Record<string, PoolSummary[]>>((acc, pool) => {
        if (!acc[pool.account_id]) acc[pool.account_id] = [];
        acc[pool.account_id].push(pool);
        return acc;
      }, {}),
    [quotaPools]
  );

  function handleSort(field: SortField) {
    if (sortField === field) {
      setSortDir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  }

  function sortIndicator(field: SortField): string {
    if (sortField !== field) return "";
    return sortDir === "asc" ? " ▲" : " ▼";
  }

  const visibleAccounts = useMemo(() => {
    const base = activeTab === "agy" ? [...agyAccounts] : [...codexAccounts];
    const mult = sortDir === "asc" ? 1 : -1;

    base.sort((a, b) => {
      if (sortField === "name") {
        return mult * a.alias.localeCompare(b.alias, "es", { sensitivity: "base" });
      }
      if (sortField === "email") {
        return mult * (a.email ?? "").localeCompare(b.email ?? "", "es", { sensitivity: "base" });
      }
      const poolsA = poolsByVpsId[a.id] ?? [];
      const poolsB = poolsByVpsId[b.id] ?? [];

      if (sortField === "gemini") {
        const pa = poolsA.find(p => p.pool === "gemini-weekly")?.current_percent_used ?? -1;
        const pb = poolsB.find(p => p.pool === "gemini-weekly")?.current_percent_used ?? -1;
        return mult * (pa - pb);
      }
      if (sortField === "claude") {
        const pa =
          poolsA.find(p => p.pool === "claude-gpt-weekly" || p.pool === "3p-weekly")
            ?.current_percent_used ?? -1;
        const pb =
          poolsB.find(p => p.pool === "claude-gpt-weekly" || p.pool === "3p-weekly")
            ?.current_percent_used ?? -1;
        return mult * (pa - pb);
      }
      // "quota" (Codex)
      const pa = (poolsA.find(p => p.pool === "default") ?? poolsA[0])?.current_percent_used ?? -1;
      const pb = (poolsB.find(p => p.pool === "default") ?? poolsB[0])?.current_percent_used ?? -1;
      return mult * (pa - pb);
    });

    return base;
  }, [activeTab, agyAccounts, codexAccounts, poolsByVpsId, sortField, sortDir]);

  async function handleSwitch(account: AccountInfo) {
    if (noAgentOnPc) return;
    setSwitchingAccount(account.id);
    setSwitchMsg(null);
    setCanUndoSwitch(false);
    try {
      const result = await invoke<SwitchResult>("switch_account", {
        accountId: account.id,
        provider: account.provider,
        deviceId: "desktop-dev",
      });
      if (result.success) {
        setSwitchMsg(`✅ Cambiado a '${account.alias}'. ${result.restart_notice ?? ""}`);
        setCanUndoSwitch(Boolean(result.can_undo));

        // Leer cuota de la nueva cuenta activa (agy --print /usage) y subirla al VPS.
        // Esto actualiza la pantalla de inicio sin esperar el próximo ciclo del poller.
        // Solo aplica para agy (codex lo lee el poller automáticamente).
        if (account.provider === "agy") {
          try {
            await invoke("read_quota_current_account", {
              accountId: account.id,
              provider: account.provider,
              deviceId: "desktop-dev",
            });
          } catch (_) {
            // best-effort: si falla, el poller lo actualizará en el siguiente ciclo
          }
        }

        // Ahora sí refrescar desde el VPS (ya tiene la lectura fresca)
        quota.refetch();
      } else {
        setSwitchMsg(`❌ ${result.error ?? "Error desconocido al cambiar de cuenta."}`);
      }
    } catch (e) {
      setSwitchMsg(`❌ Error: ${String(e)}`);
    } finally {
      setSwitchingAccount(null);
    }
  }

  async function handleUndoSwitch() {
    setUndoingSwitch(true);
    try {
      const result = await invoke<SwitchResult>("undo_last_switch", {
        deviceId: "desktop-dev",
      });
      setCanUndoSwitch(false);
      setSwitchMsg(`↩ Cambio deshecho (restaurado '${result.account_id}'). ${result.restart_notice ?? ""}`);
    } catch (e) {
      setSwitchMsg(`❌ No se pudo deshacer: ${String(e)}`);
    } finally {
      setUndoingSwitch(false);
    }
  }

  const isLoading = vaultAccounts.loading;
  const hasError = vaultAccounts.error;
  const agyIcon = theme === "dark" ? agyDark : agyLight;
  const codexIcon = theme === "dark" ? codexDark : codexLight;

  return (
    <div style={styles.page}>

      {/* ── Modal bloqueante durante switch de cuenta ── */}
      {switchingAccount !== null && (
        <div style={styles.switchOverlay}>
          <div style={styles.switchModal}>
            <div style={styles.switchSpinner} />
            <p style={styles.switchModalTitle}>Iniciando sesión…</p>
            <p style={styles.switchModalSub}>
              {vaultList.find(a => a.id === switchingAccount)?.alias ?? switchingAccount}
            </p>
            <p style={styles.switchModalNote}>
              Leyendo cuota y verificando credenciales…{"\n"}Espera un momento.
            </p>
            <button
              style={styles.switchCancelBtn}
              onClick={() => setSwitchingAccount(null)}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <div style={styles.pageHeader}>
        <h2 style={styles.pageTitle}>Inicio — Cuotas y cuentas</h2>
        <div style={styles.headerActions}>
          <button
            style={styles.refreshBtn}
            onClick={() => { vaultAccounts.refetch(); quota.refetch(); }}
            disabled={isLoading || quota.loading}
          >
            {isLoading || quota.loading ? "⏳" : "↻"} Actualizar
          </button>
          <button style={styles.addBtn} onClick={openAddModal}>
            + Agregar cuenta
          </button>
        </div>
      </div>

      {/* Pestañas por proveedor */}
      <div style={styles.tabsRow}>
        <button
          style={{
            ...styles.tabBtn,
            ...(activeTab === "agy" ? styles.tabBtnActive : {}),
          }}
          onClick={() => { setActiveTab("agy"); setSortField("name"); setSortDir("asc"); }}
        >
          <img src={agyIcon} alt="Antigravity" style={styles.tabIcon} />
          <span>Antigravity ({agyAccounts.length})</span>
        </button>
        <button
          style={{
            ...styles.tabBtn,
            ...(activeTab === "codex" ? styles.tabBtnActive : {}),
          }}
          onClick={() => { setActiveTab("codex"); setSortField("name"); setSortDir("asc"); }}
        >
          <img src={codexIcon} alt="Codex" style={styles.tabIcon} />
          <span>Codex ({codexAccounts.length})</span>
        </button>
      </div>

      {/* Estado del poller y errores visibles */}
      <div style={styles.pollerBar}>
        <span>
          <strong>Poller:</strong>{" "}
          {noAgentOnPc
            ? "Desactivado (sin agente en esta PC)"
            : pollerStatus.data
            ? pollerStatus.data.state === "running"
              ? "Corriendo"
              : pollerStatus.data.state === "paused"
              ? "Pausado"
              : pollerStatus.data.state === "error"
              ? "Error"
              : "Detenido"
            : "Consultando…"}
          {" · "}
          Último envío: {formatRelativeAge(pollerStatus.data?.last_poll_at)}
        </span>
      </div>

      {(pollerError || pollerStatus.error || pollerStatus.data?.error) && (
        <div style={styles.warningBanner}>
          ⚠️ {pollerError ?? pollerStatus.error ?? pollerStatus.data?.error}
        </div>
      )}

      {quota.error && (
        <div style={styles.errorBox}>
          <strong>Error al consultar cuota del VPS:</strong> {quota.error}
          <button onClick={() => quota.refetch()} style={styles.retryBtn}>Reintentar</button>
        </div>
      )}

      {autolockError && (
        <div style={styles.warningBanner}>
          ⚠️ {autolockError}
        </div>
      )}

      {/* Mensaje de switch */}
      {switchMsg && (
        <div style={{
          ...styles.infoBar,
          color: switchMsg.startsWith("❌") ? "var(--color-danger)" : "var(--color-success)"
        }}>
          <span style={{ flex: 1 }}>{switchMsg}</span>
          {canUndoSwitch && (
            <button
              style={{ ...styles.detailBtn, marginRight: 8 }}
              onClick={handleUndoSwitch}
              disabled={undoingSwitch}
            >
              {undoingSwitch ? "Deshaciendo…" : "↩ Deshacer"}
            </button>
          )}
          <button style={styles.closeMsgBtn} onClick={() => { setSwitchMsg(null); setCanUndoSwitch(false); }}>✕</button>
        </div>
      )}

      {/* Error */}
      {hasError && (
        <div style={styles.errorBox}>
          <strong>Error al cargar la bóveda:</strong>{" "}
          {hasError.includes("bloqueada") ? "La bóveda está bloqueada. Desbloquea primero desde el inicio." : hasError}
          <button onClick={() => vaultAccounts.refetch()} style={styles.retryBtn}>Reintentar</button>
        </div>
      )}

      {/* Sin cuentas para el proveedor */}
      {!isLoading && !hasError && visibleAccounts.length === 0 && (
        <div style={styles.empty}>
          <img
            src={activeTab === "agy" ? agyIcon : codexIcon}
            alt={activeTab}
            style={{ width: 48, height: 48, objectFit: "contain" }}
          />
          <p style={{ fontWeight: 600 }}>
            No hay cuentas de {activeTab === "agy" ? "Antigravity" : "Codex"} en tu bóveda
          </p>
          <p style={{ fontSize: 12, color: "var(--color-text-disabled)", maxWidth: 340, textAlign: "center" }}>
            Ve a <strong>Mis Cuentas</strong> para agregar tus cuentas de{" "}
            {activeTab === "agy" ? "Antigravity" : "Codex"}.
            Una vez agregadas aparecerán aquí con sus datos de cuota.
          </p>
        </div>
      )}

      {/* Tabla de Antigravity */}
      {activeTab === "agy" && visibleAccounts.length > 0 && (
        <div style={styles.tableWrapper}>
          <table style={styles.table}>
            <thead>
              <tr style={styles.theadRow}>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("name")}>
                  Nombre{sortIndicator("name")}
                </th>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("email")}>
                  Correo{sortIndicator("email")}
                </th>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("gemini")}>
                  Gemini Weekly{sortIndicator("gemini")}
                </th>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("claude")}>
                  Claude / GPT Weekly{sortIndicator("claude")}
                </th>
                <th style={{ ...styles.th, textAlign: "right" }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {visibleAccounts.map(account => {
                const pools = poolsByVpsId[account.id] ?? [];
                const geminiWeekly = pools.find(p => p.pool === "gemini-weekly");
                const claudeWeekly = pools.find(
                  p => p.pool === "claude-gpt-weekly" || p.pool === "3p-weekly"
                );
                const isSwitching = switchingAccount === account.id;

                return (
                  <tr key={account.id} style={styles.tr}>
                    <td style={styles.td}>
                      <span style={styles.accountAlias}>{account.alias}</span>
                    </td>
                    <td style={styles.td}>
                      <span style={styles.accountEmail}>{account.email || "—"}</span>
                    </td>
                    <td style={styles.td}>
                      <QuotaCell pool={geminiWeekly} />
                    </td>
                    <td style={styles.td}>
                      <QuotaCell pool={claudeWeekly} />
                    </td>
                    <td style={{ ...styles.td, textAlign: "right" }}>
                      <div style={styles.rowActions}>
                        <button
                          style={styles.detailBtn}
                          onClick={() => setDetailAccount(account)}
                          title="Ver detalle de pools, burn rate y última lectura"
                        >
                          Detalles
                        </button>
                        <button
                          style={{
                            ...styles.switchBtn,
                            opacity: noAgentOnPc ? 0.5 : 1,
                            cursor: noAgentOnPc ? "not-allowed" : "pointer",
                          }}
                          onClick={() => handleSwitch(account)}
                          disabled={isSwitching || noAgentOnPc}
                          title={noAgentOnPc ? "Modo sin agente en esta PC activo (solo consulta)" : "Escribir esta credencial en esta PC"}
                        >
                          {isSwitching ? "Cambiando…" : "⚡ Usar"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tabla de Codex */}
      {activeTab === "codex" && visibleAccounts.length > 0 && (
        <div style={styles.tableWrapper}>
          <table style={styles.table}>
            <thead>
              <tr style={styles.theadRow}>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("name")}>
                  Nombre{sortIndicator("name")}
                </th>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("email")}>
                  Correo{sortIndicator("email")}
                </th>
                <th style={{ ...styles.th, ...styles.thSortable }} onClick={() => handleSort("quota")}>
                  Cuota{sortIndicator("quota")}
                </th>
                <th style={{ ...styles.th, textAlign: "right" }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {visibleAccounts.map(account => {
                const pools = poolsByVpsId[account.id] ?? [];
                const codexPool = pools.find(p => p.pool === "default") ?? pools[0];
                const isSwitching = switchingAccount === account.id;

                return (
                  <tr key={account.id} style={styles.tr}>
                    <td style={styles.td}>
                      <span style={styles.accountAlias}>{account.alias}</span>
                    </td>
                    <td style={styles.td}>
                      <span style={styles.accountEmail}>{account.email || "—"}</span>
                    </td>
                    <td style={styles.td}>
                      <QuotaCell pool={codexPool} />
                    </td>
                    <td style={{ ...styles.td, textAlign: "right" }}>
                      <div style={styles.rowActions}>
                        <button
                          style={styles.detailBtn}
                          onClick={() => setDetailAccount(account)}
                          title="Ver detalle de pools, burn rate y última lectura"
                        >
                          Detalles
                        </button>
                        <button
                          style={{
                            ...styles.switchBtn,
                            opacity: noAgentOnPc ? 0.5 : 1,
                            cursor: noAgentOnPc ? "not-allowed" : "pointer",
                          }}
                          onClick={() => handleSwitch(account)}
                          disabled={isSwitching || noAgentOnPc}
                          title={noAgentOnPc ? "Modo sin agente en esta PC activo (solo consulta)" : "Escribir esta credencial en esta PC"}
                        >
                          {isSwitching ? "Cambiando…" : "⚡ Usar"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal de detalle con 6 pestañas (Fase 24) */}
      {detailAccount && (
        <AccountDetailModal
          account={detailAccount}
          pools={poolsByVpsId[detailAccount.id] ?? []}
          onClose={() => setDetailAccount(null)}
          onSwitch={handleSwitch}
          switching={switchingAccount === detailAccount.id}
        />
      )}

      {/* Mensaje feedback agregar cuenta */}
      {addMsg && (
        <div style={{
          ...styles.infoBar,
          color: addMsg.startsWith("✅") ? "var(--color-success)" : "var(--color-danger)",
        }}>
          <span style={{ flex: 1 }}>{addMsg}</span>
          <button style={styles.closeMsgBtn} onClick={() => setAddMsg(null)}>✕</button>
        </div>
      )}

      {/* Modal: Agregar cuenta */}
      {showAddModal && (
        <div
          style={styles.overlay}
          onClick={e => { if (e.target === e.currentTarget && !addImporting && !addLoadingQuota) setShowAddModal(false); }}
        >
          <div style={styles.modal}>
            <div style={styles.modalHeader}>
              <h3 style={styles.modalTitle}>Agregar cuenta a la bóveda</h3>
              <button style={styles.closeBtn} onClick={handleCancelAddModal}>✕</button>
            </div>

            {/* Spinner overlay dentro del modal cuando está procesando */}
            {(addImporting || addLoadingQuota) && (
              <div style={styles.spinnerOverlay}>
                <div style={styles.spinnerBox}>
                  <div style={styles.spinner} />
                  <p style={styles.spinnerText}>
                    {addImporting
                      ? addProvider === "agy"
                        ? "Esperando login en el navegador…"
                        : "Importando credencial…"
                      : "Cargando datos de la cuenta…"}
                  </p>
                  <p style={styles.spinnerSub}>
                    {addImporting && addProvider === "agy"
                      ? "Completa el login OAuth en el navegador. No cierres esta ventana."
                      : "Leyendo cuota inicial del servidor…"}
                  </p>
                  {/* Botón cancelar — solo visible durante OAuth, pequeño y sutil */}
                  {addImporting && addProvider === "agy" && (
                    <button style={styles.cancelSubtleBtn} onClick={handleCancelAddModal}>
                      Cancelar proceso
                    </button>
                  )}
                </div>
              </div>
            )}

            <div style={styles.modalBody}>
              {/* Selector de proveedor */}
              <div style={styles.formRow}>
                <label style={styles.label}>Proveedor</label>
                <div style={styles.providerTabs}>
                  <button
                    style={{
                      ...styles.providerTab,
                      ...(addProvider === "agy" ? styles.providerTabActive : {}),
                    }}
                    onClick={() => setAddProvider("agy")}
                    disabled={addImporting || addLoadingQuota}
                  >
                    <img src={agyIcon} alt="Antigravity" style={styles.tabIcon} />
                    <span>Antigravity (agy)</span>
                  </button>
                  <button
                    style={{
                      ...styles.providerTab,
                      ...(addProvider === "codex" ? styles.providerTabActive : {}),
                    }}
                    onClick={() => setAddProvider("codex")}
                    disabled={addImporting || addLoadingQuota}
                  >
                    <img src={codexIcon} alt="Codex" style={styles.tabIcon} />
                    <span>Codex</span>
                  </button>
                </div>
              </div>

              {/* Instrucciones */}
              <div style={styles.infoBox}>
                <span style={{ fontSize: 11, color: "var(--color-text-secondary)", lineHeight: 1.6 }}>
                  {addProvider === "agy" ? (
                    <>
                      <strong>Login guiado (OAuth):</strong> al confirmar, la app abrirá <code>agy</code> para que
                      inicies sesión en el navegador con la cuenta que quieres guardar (espera hasta 120 s).
                      <br />
                      Al terminar, captura automáticamente el token de <code>gemini:antigravity</code> y lo cifra en tu bóveda.
                    </>
                  ) : (
                    <>
                      <strong>Requisito:</strong> tener Codex instalado y logueado en esta PC
                      con la cuenta que quieres guardar.
                      <br />
                      La app captura el token de <code>~/.codex/auth.json</code>.
                    </>
                  )}
                </span>
              </div>

              {/* Alias */}
              <div style={styles.formRow}>
                <label style={styles.label}>Alias para identificar esta cuenta</label>
                <input
                  style={styles.input}
                  type="text"
                  placeholder='Ej: "trabajo", "personal", "miguel35"'
                  value={addAlias}
                  onChange={e => setAddAlias(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && handleAddImport()}
                  autoFocus
                  disabled={addImporting || addLoadingQuota}
                />
                <span style={styles.fieldHint}>
                  El alias es solo para identificarla. Puede ser cualquier nombre corto.
                </span>
              </div>

              {addError && <div style={styles.errorBox}>{addError}</div>}
            </div>

            <div style={styles.modalFooter}>
              <button
                style={styles.cancelBtn}
                onClick={handleCancelAddModal}
                disabled={addLoadingQuota}
              >
                Cancelar
              </button>
              <button style={styles.saveBtn} onClick={handleAddImport} disabled={addImporting || addLoadingQuota}>
                {addImporting
                  ? addProvider === "agy"
                    ? "⏳ Esperando login…"
                    : "Importando…"
                  : addLoadingQuota
                  ? "⏳ Cargando datos…"
                  : addProvider === "agy"
                  ? "🌐 Iniciar login OAuth"
                  : "✅ Importar y guardar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 24, display: "flex", flexDirection: "column", gap: 16 },
  pageHeader: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  pageTitle: { fontSize: 20, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  headerActions: { display: "flex", gap: 8 },
  refreshBtn: { padding: "7px 14px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer" },
  tabsRow: { display: "flex", gap: 8, borderBottom: "1px solid var(--color-border)", paddingBottom: 10 },
  tabBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    padding: "8px 16px",
    border: "1px solid var(--color-btn-border)",
    borderRadius: "var(--radius-md)",
    background: "var(--color-btn-bg)",
    color: "var(--color-btn-text)",
    fontSize: 13,
    fontWeight: 500,
    cursor: "pointer",
  },
  tabBtnActive: {
    background: "var(--color-primary)",
    color: "var(--color-on-primary)",
    borderColor: "var(--color-primary)",
    fontWeight: 700,
  },
  tabIcon: { width: 18, height: 18, objectFit: "contain" },
  warningBanner: { padding: "10px 16px", background: "var(--color-bg)", border: "1px solid var(--color-secondary)", borderRadius: "var(--radius-md)", fontSize: 12, color: "var(--color-text)" },
  pollerBar: { padding: "8px 14px", background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", fontSize: 12, color: "var(--color-text-secondary)" },
  infoBar: { padding: "10px 14px", background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", fontSize: 13, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 },
  closeMsgBtn: { background: "none", border: "none", cursor: "pointer", fontSize: 14, color: "var(--color-text-disabled)", padding: "0 2px" },
  errorBox: { padding: "12px 16px", background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: "var(--radius-md)", fontSize: 13, color: "#991B1B", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" as const },
  retryBtn: { padding: "5px 10px", border: "1px solid #FECACA", borderRadius: "var(--radius-sm)", background: "white", color: "#991B1B", fontSize: 12, cursor: "pointer" },
  empty: { display: "flex", flexDirection: "column" as const, alignItems: "center", gap: 12, padding: 48, color: "var(--color-text-secondary)", textAlign: "center" },
  tableWrapper: {
    background: "var(--color-bg)",
    border: "1px solid var(--color-border)",
    borderRadius: "var(--radius-md)",
    overflowX: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: 13,
  },
  theadRow: {
    borderBottom: "1px solid var(--color-border)",
    background: "var(--color-bg-tertiary)",
  },
  th: {
    textAlign: "left" as const,
    padding: "10px 14px",
    fontSize: 11,
    fontWeight: 700,
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
    color: "var(--color-text-secondary)",
    whiteSpace: "nowrap" as const,
  },
  thSortable: {
    cursor: "pointer",
    userSelect: "none" as const,
  },
  tr: {
    borderBottom: "1px solid var(--color-border-subtle)",
  },
  td: {
    padding: "11px 14px",
    verticalAlign: "middle" as const,
    color: "var(--color-text)",
  },
  accountAlias: { fontSize: 14, color: "var(--color-text)", fontWeight: 600 },
  accountEmail: { fontSize: 12, color: "var(--color-text-disabled)", fontFamily: "var(--font-mono)" },
  quotaCell: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" as const },
  noDataText: { fontSize: 12, color: "var(--color-text-disabled)" },
  pctPill: { fontSize: 12, fontWeight: 700, padding: "2px 10px", borderRadius: 999, border: "1px solid", whiteSpace: "nowrap" as const },
  resetDate: { fontSize: 12, color: "var(--color-text-secondary)", whiteSpace: "nowrap" as const },
  rowActions: { display: "inline-flex", gap: 6, justifyContent: "flex-end" },
  detailBtn: { padding: "5px 10px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 12, cursor: "pointer" },
  switchBtn: { padding: "6px 14px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 12, cursor: "pointer", fontWeight: 600 },
  // ── Modal Agregar cuenta ──────────────────────────────────────────────────────
  addBtn: { padding: "7px 14px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 13, cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" as const },
  overlay: { position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 },
  modal: { background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)", padding: 24, width: "min(480px, 90vw)", display: "flex", flexDirection: "column" as const, gap: 16, maxHeight: "90vh", overflowY: "auto" as const, position: "relative" as const },
  modalHeader: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  modalTitle: { fontSize: 16, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  modalBody: { display: "flex", flexDirection: "column" as const, gap: 12 },
  closeBtn: { background: "none", border: "none", fontSize: 16, cursor: "pointer", color: "var(--color-text-secondary)", padding: "2px 6px" },
  formRow: { display: "flex", flexDirection: "column" as const, gap: 4 },
  label: { fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)" },
  fieldHint: { fontSize: 10, color: "var(--color-text-disabled)", lineHeight: 1.4 },
  input: { padding: "9px 12px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", fontSize: 14, background: "var(--color-bg-secondary)", color: "var(--color-text)", outline: "none", fontFamily: "inherit" },
  infoBox: { padding: "10px 12px", background: "var(--color-bg-secondary)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)" },
  providerTabs: { display: "flex", gap: 8 },
  providerTab: { flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "8px 12px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer", fontWeight: 500, textAlign: "center" as const },
  providerTabActive: { borderColor: "var(--color-primary)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontWeight: 700 },
  modalFooter: { display: "flex", gap: 10, justifyContent: "flex-end" },
  cancelBtn: { padding: "8px 16px", border: "1px solid var(--color-btn-border)", borderRadius: "var(--radius-md)", background: "var(--color-btn-bg)", color: "var(--color-btn-text)", fontSize: 13, cursor: "pointer" },
  saveBtn: { padding: "8px 18px", border: "1px solid var(--color-primary)", borderRadius: "var(--radius-md)", background: "var(--color-primary)", color: "var(--color-on-primary)", fontSize: 13, cursor: "pointer", fontWeight: 600 },
  // Spinner overlay dentro del modal
  spinnerOverlay: { position: "absolute" as const, inset: 0, background: "rgba(0,0,0,0.04)", borderRadius: "var(--radius-lg)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10, backdropFilter: "blur(3px)" },
  spinnerBox: { display: "flex", flexDirection: "column" as const, alignItems: "center", gap: 14, padding: "32px 24px", textAlign: "center" as const, maxWidth: 320, background: "var(--color-bg)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)", boxShadow: "0 4px 24px rgba(0,0,0,0.12)" },
  spinner: { width: 36, height: 36, border: "3px solid var(--color-border)", borderTopColor: "var(--color-primary)", borderRadius: "50%", animation: "spin 0.8s linear infinite", flexShrink: 0 },
  spinnerText: { fontSize: 15, fontWeight: 600, color: "var(--color-text)", margin: 0 },
  spinnerSub: { fontSize: 12, color: "var(--color-text-secondary)", margin: 0, lineHeight: 1.5 },
  cancelSubtleBtn: { marginTop: 4, padding: "4px 10px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", background: "transparent", color: "var(--color-text-disabled)", fontSize: 11, cursor: "pointer", letterSpacing: "0.01em" },
  // ── Modal bloqueante durante switch de cuenta ─────────────────────────────
  switchOverlay: {
    position: "fixed" as const,
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 9000,
    backdropFilter: "blur(4px)",
  },
  switchModal: {
    background: "var(--color-bg)",
    border: "1px solid var(--color-border)",
    borderRadius: "var(--radius-lg)",
    padding: "36px 32px",
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    gap: 14,
    maxWidth: 360,
    width: "90vw",
    textAlign: "center" as const,
    boxShadow: "0 8px 40px rgba(0,0,0,0.25)",
  },
  switchSpinner: {
    width: 40,
    height: 40,
    flexShrink: 0,
    border: "3px solid var(--color-border)",
    borderTopColor: "var(--color-primary)",
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
  },
  switchModalTitle: { fontSize: 16, fontWeight: 700, color: "var(--color-text)", margin: 0 },
  switchModalSub: { fontSize: 13, color: "var(--color-text-secondary)", fontFamily: "var(--font-mono)", margin: 0 },
  switchModalNote: { fontSize: 12, color: "var(--color-text-disabled)", margin: 0, lineHeight: 1.6, whiteSpace: "pre-line" as const },
  switchCancelBtn: { marginTop: 6, padding: "6px 16px", border: "1px solid var(--color-border)", borderRadius: "var(--radius-md)", background: "transparent", color: "var(--color-text-disabled)", fontSize: 12, cursor: "pointer" },
};
