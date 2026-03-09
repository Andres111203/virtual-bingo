import { useState, useEffect, useCallback } from "react";
import { supabase } from "./supabaseClient";

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const PRICE = 3000;
const PRIZE_PERCENT = 0.7;
const RESERVE_HOURS = 2;

// ─── HELPERS ─────────────────────────────────────────────────────────────────
const formatCOP = (n) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const timeLeft = (expiresAt) => {
  if (!expiresAt) return null;
  const diff = new Date(expiresAt) - new Date();
  if (diff <= 0) return null;
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const s = Math.floor((diff % 60000) / 1000);
  return `${h}h ${m}m ${s}s`;
};

const statusColor = (s) =>
  ({ available: "#00e676", reserved: "#ffab00", paid: "#ff1744" }[s] ?? "#888");

const statusLabel = (s) =>
  ({ available: "Disponible", reserved: "Encargada", paid: "Pagada" }[s] ?? s);

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
export default function App() {
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("public");
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [filter, setFilter] = useState("all");
  const [tick, setTick] = useState(0);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({ name: "", whatsapp: "" });
  const [formError, setFormError] = useState("");
  const [formLoading, setFormLoading] = useState(false);
  const [toast, setToast] = useState(null);

  // ── Auth listener ──
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setSession(session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, session) => setSession(session));
    return () => subscription.unsubscribe();
  }, []);

  // ── Load tables ──
  const fetchTables = useCallback(async () => {
    const { data, error } = await supabase
      .from("bingo_tables")
      .select("*")
      .order("id");
    if (!error) setTables(data);
    setLoading(false);
  }, []);

  useEffect(() => { fetchTables(); }, [fetchTables]);

  // ── Realtime subscription ──
  useEffect(() => {
    const channel = supabase
      .channel("bingo_tables_changes")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "bingo_tables" }, (payload) => {
        setTables((prev) => prev.map((t) => (t.id === payload.new.id ? payload.new : t)));
      })
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, []);

  // ── Tick for countdowns ──
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // ── Auto-expire reservations locally ──
  useEffect(() => {
    const now = new Date();
    tables.forEach((t) => {
      if (t.status === "reserved" && t.expires_at && new Date(t.expires_at) < now) {
        supabase.from("bingo_tables").update({
          status: "available", buyer: null, whatsapp: null,
          reserved_at: null, expires_at: null,
        }).eq("id", t.id).then(() => {});
      }
    });
  }, [tick]);

  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  // ── Stats ──
  const paid = tables.filter((t) => t.status === "paid");
  const stats = {
    available: tables.filter((t) => t.status === "available").length,
    reserved: tables.filter((t) => t.status === "reserved").length,
    paid: paid.length,
    revenue: paid.length * PRICE,
    prize: Math.floor(paid.length * PRICE * PRIZE_PERCENT),
    profit: Math.floor(paid.length * PRICE * (1 - PRIZE_PERCENT)),
    totalIfFull: 255 * PRICE,
  };

  const filteredTables = filter === "all" ? tables : tables.filter((t) => t.status === filter);

  // ── Public: Reserve ──
  const handleTableClick = (table) => {
    if (table.status !== "available") {
      if (table.status === "reserved") {
        const tl = timeLeft(table.expires_at);
        showToast(`Tabla #${table.id} encargada${tl ? ` — expira en ${tl}` : ""}`, "info");
      }
      return;
    }
    setForm({ name: "", whatsapp: "" });
    setFormError("");
    setModal({ tableId: table.id });
  };

  const handleReserve = async () => {
    if (!form.name.trim()) { setFormError("Ingresa tu nombre"); return; }
    if (!form.whatsapp.trim()) { setFormError("Ingresa tu WhatsApp"); return; }
    setFormLoading(true);
    const now = new Date();
    const expires = new Date(now.getTime() + RESERVE_HOURS * 60 * 60 * 1000);
    const { error } = await supabase.from("bingo_tables").update({
      status: "reserved",
      buyer: form.name.trim(),
      whatsapp: form.whatsapp.trim(),
      reserved_at: now.toISOString(),
      expires_at: expires.toISOString(),
    }).eq("id", modal.tableId).eq("status", "available");
    setFormLoading(false);
    if (error) { showToast("Error al reservar, intenta de nuevo", "error"); return; }
    setModal(null);
    showToast(`✅ Tabla #${modal.tableId} reservada por 2 horas. ¡Envía el comprobante de pago!`);
  };

  // ── Admin: Auth ──
  const handleLogin = async () => {
    setAuthLoading(true);
    setAuthError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setAuthLoading(false);
    if (error) setAuthError("Correo o contraseña incorrectos");
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setView("public");
  };

  // ── Admin: Actions ──
  const markPaid = async (id) => {
    const { error } = await supabase.from("bingo_tables").update({
      status: "paid", paid_at: new Date().toISOString(),
    }).eq("id", id);
    if (!error) showToast(`✅ Tabla #${id} marcada como PAGADA`);
  };

  const markAvailable = async (id) => {
    const { error } = await supabase.from("bingo_tables").update({
      status: "available", buyer: null, whatsapp: null,
      reserved_at: null, expires_at: null, paid_at: null,
    }).eq("id", id);
    if (!error) showToast(`Tabla #${id} liberada`, "info");
  };

  const resetAll = async () => {
    if (!confirm("¿Resetear TODAS las tablas? Se borrará todo el progreso.")) return;
    const updates = tables.map((t) =>
      supabase.from("bingo_tables").update({
        status: "available", buyer: null, whatsapp: null,
        reserved_at: null, expires_at: null, paid_at: null,
      }).eq("id", t.id)
    );
    await Promise.all(updates);
    showToast("Todas las tablas reseteadas", "info");
  };

  // ─── RENDER ───────────────────────────────────────────────────────────────
  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@400;500;700&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #080810; }
        ::-webkit-scrollbar { width: 6px; }
        ::-webkit-scrollbar-track { background: #12121e; }
        ::-webkit-scrollbar-thumb { background: #2a2a4a; border-radius: 3px; }
        .table-btn { transition: transform 0.12s, box-shadow 0.12s; }
        .table-btn:hover { transform: scale(1.15); z-index: 2; position: relative; }
        .table-btn.available:hover { box-shadow: 0 0 12px #00e676aa; }
        input { outline: none; }
        input:focus { border-color: #ffab00 !important; }
        .nav-btn { transition: all 0.2s; }
        .nav-btn:hover { opacity: 0.85; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.6; } }
      `}</style>

      {/* Toast */}
      {toast && (
        <div style={{
          position: "fixed", top: 24, right: 24, zIndex: 9999,
          background: toast.type === "error" ? "#7f1d1d" : toast.type === "info" ? "#1e3a5f" : "#064e3b",
          color: "#fff", padding: "14px 22px", borderRadius: 14,
          fontFamily: "'DM Sans', sans-serif", fontWeight: 600, fontSize: 14,
          boxShadow: "0 8px 32px rgba(0,0,0,0.5)", maxWidth: 340,
          animation: "fadeIn 0.3s ease",
          borderLeft: `4px solid ${toast.type === "error" ? "#ef4444" : toast.type === "info" ? "#3b82f6" : "#00e676"}`,
        }}>
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <header style={{
        background: "linear-gradient(180deg, #0d0d1a 0%, #080810 100%)",
        borderBottom: "1px solid #1a1a30",
        padding: "0 28px",
        display: "flex", alignItems: "center", justifyContent: "space-between",
        height: 64, position: "sticky", top: 0, zIndex: 100,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 28 }}>🎱</span>
          <span style={{
            fontFamily: "'Bebas Neue', sans-serif",
            fontSize: 28, letterSpacing: 3, color: "#ffab00",
          }}>BINGO VIRTUAL</span>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <NavBtn active={view === "public"} onClick={() => setView("public")}>🎟 Tablas</NavBtn>
          <NavBtn active={view === "admin"} onClick={() => setView("admin")}>⚙️ Admin</NavBtn>
          {session && (
            <button onClick={handleLogout} className="nav-btn" style={{
              padding: "7px 14px", borderRadius: 8, border: "1px solid #2a2a4a",
              background: "transparent", color: "#64748b", cursor: "pointer",
              fontFamily: "'DM Sans', sans-serif", fontSize: 13,
            }}>Salir</button>
          )}
        </div>
      </header>

     {/* Stats bar */}
      <div style={{
        display: "flex", gap: 10, padding: "12px 40px", flexWrap: "wrap",
        background: "#0a0a16", borderBottom: "1px solid #12122a",
        overflowX: "auto",
      }}>
        <Chip label="Disponibles" value={stats.available} color="#00e676" />
        <Chip label="Encargadas" value={stats.reserved} color="#ffab00" />
        <Chip label="Pagadas" value={stats.paid} color="#ff1744" />
        {session && (
          <>
            <div style={{ width: 1, background: "#1a1a30", margin: "0 4px" }} />
            <Chip label="Recaudado" value={formatCOP(stats.revenue)} color="#a78bfa" />
            <Chip label="Premio acumulado" value={formatCOP(stats.prize)} color="#00e676" />
            <Chip label="Tu ganancia" value={formatCOP(stats.profit)} color="#38bdf8" />
          </>
        )}
      </div>

      <main style={{ padding: "28px 40px", width: "100%", fontFamily: "'DM Sans', sans-serif" }}>

        {/* ═══ PUBLIC VIEW ═══ */}
        {view === "public" && (
          <>
            {/* Info banner */}
            <div style={{
                background: "linear-gradient(135deg, #0d1f35, #0a1628)",
                border: "1px solid #1e3a5f", borderRadius: 18,
                padding: "20px 24px", marginBottom: 24, width: "100%",
                display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center",
            }}>
              <div>
                <p style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1 }}>Precio por tabla</p>
                <p style={{ fontSize: 32, fontFamily: "'Bebas Neue'", letterSpacing: 2, color: "#ffab00" }}>{formatCOP(PRICE)}</p>
              </div>
              <div>
                <p style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1 }}>Premio acumulado</p>
                <p style={{ fontSize: 32, fontFamily: "'Bebas Neue'", letterSpacing: 2, color: "#00e676" }}>{formatCOP(stats.prize)}</p>
              </div>
              <div style={{ flex: 1, minWidth: 220, fontSize: 13, color: "#64748b", lineHeight: 1.8 }}>
                <span style={{ color: "#94a3b8", fontWeight: 700 }}>¿Cómo participar?</span><br />
                1. Elige una tabla verde disponible<br />
                2. Registra tu nombre y WhatsApp<br />
                3. Paga y envía el comprobante al admin<br />
                4. ¡Espera el sorteo y a ganar!
              </div>
            </div>

            {/* Legend */}
            <div style={{ display: "flex", gap: 20, marginBottom: 16, flexWrap: "wrap" }}>
              {["available", "reserved", "paid"].map((s) => (
                <div key={s} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, color: "#64748b" }}>
                  <div style={{ width: 12, height: 12, borderRadius: 3, background: statusColor(s) }} />
                  {statusLabel(s)}
                </div>
              ))}
            </div>

            {/* Grid */}
            {loading ? (
              <div style={{ textAlign: "center", padding: 80, color: "#64748b" }}>
                <div style={{ fontSize: 40, animation: "pulse 1s infinite" }}>🎱</div>
                <p style={{ marginTop: 12 }}>Cargando tablas...</p>
              </div>
            ) : (
              <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(17, 1fr)",
                gap: 6,
              }}>
                {tables.map((table) => {
                  const tl = table.status === "reserved" ? timeLeft(table.expires_at) : null;
                  return (
                    <button
                      key={table.id}
                      className={`table-btn ${table.status}`}
                      title={
                        table.status === "available" ? `Tabla #${table.id} — Disponible. Clic para reservar.` :
                        table.status === "reserved" ? `Tabla #${table.id}\nEncargada por: ${table.buyer}\nExpira: ${tl ?? "pronto"}` :
                        `Tabla #${table.id}\nPagada por: ${table.buyer}`
                      }
                      onClick={() => handleTableClick(table)}
                      style={{
                        aspectRatio: "1",
                        borderRadius: 7,
                        background: statusColor(table.status) + "22",
                        border: `1.5px solid ${statusColor(table.status)}`,
                        color: statusColor(table.status),
                        fontFamily: "'DM Sans', sans-serif",
                        fontWeight: 700, fontSize: 11,
                        cursor: table.status === "available" ? "pointer" : "default",
                        display: "flex", alignItems: "center", justifyContent: "center",
                      }}
                    >
                      {table.status === "paid" ? "✕" : table.id}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ═══ ADMIN VIEW ═══ */}
        {view === "admin" && (
          <>
            {!session ? (
              /* Login form */
              <div style={{
                maxWidth: 380, margin: "60px auto",
                background: "#0d0d1a", border: "1px solid #1a1a30",
                borderRadius: 20, padding: 36,
              }}>
                <div style={{ textAlign: "center", marginBottom: 28 }}>
                  <span style={{ fontSize: 44 }}>🔐</span>
                  <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: 2, color: "#ffab00", marginTop: 8 }}>
                    PANEL ADMIN
                  </h2>
                </div>

                <label style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1 }}>Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                  placeholder="tu@email.com"
                  style={inputStyle}
                />

                <label style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1, marginTop: 14, display: "block" }}>Contraseña</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                  placeholder="••••••••"
                  style={inputStyle}
                />

                {authError && (
                  <p style={{ color: "#ef4444", fontSize: 13, marginTop: 10 }}>{authError}</p>
                )}

                <button
                  onClick={handleLogin}
                  disabled={authLoading}
                  style={{
                    width: "100%", marginTop: 20, padding: "13px",
                    borderRadius: 12, border: "none", cursor: authLoading ? "default" : "pointer",
                    background: authLoading ? "#1a1a30" : "#ffab00",
                    color: authLoading ? "#64748b" : "#000",
                    fontFamily: "'Bebas Neue'", fontSize: 18, letterSpacing: 2,
                    transition: "all 0.2s",
                  }}
                >
                  {authLoading ? "Entrando..." : "Entrar"}
                </button>
              </div>
            ) : (
              /* Admin panel */
              <>
                <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap", alignItems: "center" }}>
                  <h2 style={{ flex: 1, fontFamily: "'Bebas Neue'", fontSize: 26, letterSpacing: 2, color: "#ffab00" }}>
                    PANEL DE ADMINISTRACIÓN
                  </h2>
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    style={{
                      padding: "9px 14px", borderRadius: 10,
                      background: "#0d0d1a", color: "#e2e8f0",
                      border: "1px solid #1a1a30", fontSize: 13,
                      fontFamily: "'DM Sans', sans-serif",
                    }}
                  >
                    <option value="all">Todas ({tables.length})</option>
                    <option value="available">Disponibles ({stats.available})</option>
                    <option value="reserved">Encargadas ({stats.reserved})</option>
                    <option value="paid">Pagadas ({stats.paid})</option>
                  </select>
                  <button onClick={resetAll} style={{
                    padding: "9px 16px", borderRadius: 10, border: "1px solid #7f1d1d",
                    background: "transparent", color: "#ef4444", cursor: "pointer",
                    fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 700,
                  }}>
                    🗑 Reset todo
                  </button>
                </div>

                {/* Financial summary */}
                <div style={{
                  background: "linear-gradient(135deg, #0a1f14, #081510)",
                  border: "1px solid #14532d", borderRadius: 16, padding: 20, marginBottom: 24,
                  display: "flex", gap: 28, flexWrap: "wrap",
                }}>
                  <FinRow label="Total si se llenan" value={formatCOP(stats.totalIfFull)} />
                  <FinRow label="Recaudado" value={formatCOP(stats.revenue)} />
                  <FinRow label={`Premio (${Math.round(PRIZE_PERCENT * 100)}%)`} value={formatCOP(stats.prize)} color="#00e676" />
                  <FinRow label={`Tu ganancia (${Math.round((1 - PRIZE_PERCENT) * 100)}%)`} value={formatCOP(stats.profit)} color="#38bdf8" />
                </div>

                {/* Tables list */}
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {filteredTables.length === 0 && (
                    <p style={{ color: "#334155", textAlign: "center", padding: 40 }}>
                      No hay tablas en este estado
                    </p>
                  )}
                  {filteredTables.map((table) => {
                    const tl = table.status === "reserved" ? timeLeft(table.expires_at) : null;
                    return (
                      <div key={table.id} style={{
                        display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
                        background: "#0a0a16",
                        border: `1px solid ${statusColor(table.status)}33`,
                        borderRadius: 12, padding: "12px 16px",
                      }}>
                        <div style={{
                          width: 42, height: 42, borderRadius: 9,
                          background: statusColor(table.status) + "22",
                          border: `1.5px solid ${statusColor(table.status)}`,
                          display: "flex", alignItems: "center", justifyContent: "center",
                          fontWeight: 800, fontSize: 13, color: statusColor(table.status),
                          flexShrink: 0, fontFamily: "'DM Sans', sans-serif",
                        }}>
                          {table.id}
                        </div>
                        <div style={{ flex: 1, minWidth: 140 }}>
                          <p style={{ fontWeight: 700, fontSize: 14, color: "#e2e8f0" }}>
                            Tabla #{table.id}{" "}
                            <span style={{ color: statusColor(table.status), fontWeight: 500, fontSize: 13 }}>
                              — {statusLabel(table.status)}
                            </span>
                          </p>
                          {table.buyer && (
                            <p style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
                              👤 {table.buyer} · 📱 {table.whatsapp}
                              {tl && (
                                <span style={{ color: "#ffab00", marginLeft: 10, animation: "pulse 2s infinite" }}>
                                  ⏱ {tl}
                                </span>
                              )}
                            </p>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                          {table.status === "reserved" && (
                            <ActionBtn color="#00e676" onClick={() => markPaid(table.id)}>
                              ✅ Marcar pagada
                            </ActionBtn>
                          )}
                          {(table.status === "reserved" || table.status === "paid") && (
                            <ActionBtn color="#64748b" onClick={() => markAvailable(table.id)}>
                              🔓 Liberar
                            </ActionBtn>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}
      </main>

      {/* ═══ MODAL RESERVAR ═══ */}
      {modal && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)",
          display: "flex", alignItems: "center", justifyContent: "center",
          zIndex: 1000, padding: 20, backdropFilter: "blur(4px)",
        }}>
          <div style={{
            background: "#0d0d1a", border: "1px solid #1a1a30",
            borderRadius: 20, padding: 32, width: "100%", maxWidth: 420,
            animation: "fadeIn 0.25s ease",
          }}>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 26, letterSpacing: 2, color: "#ffab00", marginBottom: 6 }}>
              🎟 TABLA #{modal.tableId}
            </h2>
            <p style={{ fontSize: 13, color: "#64748b", marginBottom: 24, lineHeight: 1.6 }}>
              Precio: <strong style={{ color: "#ffab00" }}>{formatCOP(PRICE)}</strong><br />
              Se reservará por <strong style={{ color: "#e2e8f0" }}>2 horas</strong> mientras realizas el pago.<br />
              Envía el comprobante al admin por WhatsApp.
            </p>

            <label style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1 }}>Tu nombre</label>
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Nombre completo"
              style={inputStyle}
            />

            <label style={{ fontSize: 12, color: "#64748b", textTransform: "uppercase", letterSpacing: 1, marginTop: 14, display: "block" }}>WhatsApp</label>
            <input
              value={form.whatsapp}
              onChange={(e) => setForm((f) => ({ ...f, whatsapp: e.target.value }))}
              placeholder="+57 300 000 0000"
              style={inputStyle}
            />

            {formError && <p style={{ color: "#ef4444", fontSize: 13, marginTop: 8 }}>{formError}</p>}

            <div style={{ display: "flex", gap: 10, marginTop: 22 }}>
              <button
                onClick={() => setModal(null)}
                style={{
                  flex: 1, padding: "12px", borderRadius: 11,
                  border: "1px solid #1a1a30", background: "transparent",
                  color: "#64748b", cursor: "pointer",
                  fontFamily: "'DM Sans', sans-serif", fontWeight: 700,
                }}
              >
                Cancelar
              </button>
              <button
                onClick={handleReserve}
                disabled={formLoading}
                style={{
                  flex: 2, padding: "12px", borderRadius: 11, border: "none",
                  background: formLoading ? "#1a1a30" : "#ffab00",
                  color: formLoading ? "#64748b" : "#000",
                  cursor: formLoading ? "default" : "pointer",
                  fontFamily: "'Bebas Neue'", fontSize: 18, letterSpacing: 2,
                  transition: "all 0.2s",
                }}
              >
                {formLoading ? "Reservando..." : "Reservar 2 horas"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ─── SMALL COMPONENTS ─────────────────────────────────────────────────────────
function NavBtn({ children, active, onClick }) {
  return (
    <button onClick={onClick} className="nav-btn" style={{
      padding: "8px 16px", borderRadius: 9, cursor: "pointer",
      background: active ? "#ffab00" : "#0d0d1a",
      color: active ? "#000" : "#64748b",
      fontFamily: "'DM Sans', sans-serif", fontWeight: 700, fontSize: 13,
      border: active ? "none" : "1px solid #1a1a30",
    }}>
      {children}
    </button>
  );
}

function Chip({ label, value, color }) {
  return (
    <div style={{
      background: color + "11", border: `1px solid ${color}33`,
      borderRadius: 10, padding: "7px 14px", minWidth: 90,
    }}>
      <p style={{ fontSize: 10, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.8 }}>{label}</p>
      <p style={{ fontSize: 15, fontWeight: 800, color, fontFamily: "'DM Sans', sans-serif", marginTop: 1 }}>{value}</p>
    </div>
  );
}

function FinRow({ label, value, color = "#e2e8f0" }) {
  return (
    <div>
      <p style={{ fontSize: 11, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.8 }}>{label}</p>
      <p style={{ fontSize: 20, fontWeight: 800, color, fontFamily: "'DM Sans', sans-serif", marginTop: 2 }}>{value}</p>
    </div>
  );
}

function ActionBtn({ children, color, onClick }) {
  return (
    <button onClick={onClick} style={{
      padding: "7px 14px", borderRadius: 9,
      border: `1px solid ${color}55`, background: color + "11",
      color, cursor: "pointer", fontFamily: "'DM Sans', sans-serif",
      fontWeight: 700, fontSize: 12, transition: "all 0.15s",
    }}
      onMouseEnter={(e) => e.currentTarget.style.background = color + "22"}
      onMouseLeave={(e) => e.currentTarget.style.background = color + "11"}
    >
      {children}
    </button>
  );
}

// ─── STYLES ───────────────────────────────────────────────────────────────────
const inputStyle = {
  width: "100%", padding: "11px 14px", marginTop: 7,
  borderRadius: 10, border: "1px solid #1a1a30",
  background: "#080810", color: "#e2e8f0", fontSize: 15,
  fontFamily: "'DM Sans', sans-serif", display: "block",
  transition: "border-color 0.2s",
};
