"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { TelemetryGraphs } from "@/components/TelemetryGraphs";

type EventRecord = {
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  has_byok: boolean;
  delivery_mode: string;
  target_url?: string | null;
  error_message?: string | null;
  created_at?: string;
  payload: Record<string, unknown>;
};

type Metrics = {
  total_events: number;
  processed: number;
  retrying: number;
  queued: number;
  failed_dlq: number;
  dlq_size: number;
  in_flight: number;
  unique_processed_ids: number;
  avg_attempts: number;
};

type WorkerStatus = {
  queue_depth: number;
  in_flight: number;
  dlq_size: number;
  pending_byok_secrets: number;
  max_retries: number;
  retry_base_delay: number;
};

type RoutingBucket = {
  total: number;
  processed: number;
  failed_dlq: number;
  active: number;
};

type HealthInfo = {
  status: string;
  mode: string;
  byok_supported: boolean;
  auth_required: boolean;
  fallback_mode: string;
};

type AuditEntry = {
  id: number;
  action: string;
  actor_mode: string;
  target_id?: string | null;
  detail?: string | null;
  created_at: string;
};

const DEFAULT_API =
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";

function statusPill(status: string): string {
  switch (status) {
    case "processed":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "failed_dlq":
      return "border-rose-200 bg-rose-50 text-rose-700";
    case "retrying":
      return "border-amber-200 bg-amber-50 text-amber-800";
    default:
      return "border-cyan-200 bg-cyan-50 text-cyan-800";
  }
}

export default function DashboardPage() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API);
  const [adminToken, setAdminToken] = useState("");
  const [eventId, setEventId] = useState("evt-100");
  const [eventType, setEventType] = useState("order.created");
  const [payloadText, setPayloadText] = useState('{"amount": 49, "currency": "USD"}');
  const [targetUrl, setTargetUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [pruneMinutes, setPruneMinutes] = useState(1440);
  const [livePoll, setLivePoll] = useState(false);

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null);
  const [routingSummary, setRoutingSummary] = useState<Record<string, RoutingBucket>>({});
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [dlq, setDlq] = useState<EventRecord[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventRecord | null>(null);
  const [notice, setNotice] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const base = useMemo(() => apiUrl.replace(/\/+$/, ""), [apiUrl]);

  const adminHeaders = useCallback((): HeadersInit => {
    const token = adminToken.trim();
    return token ? { "X-Admin-Token": token } : {};
  }, [adminToken]);

  const fetchAll = useCallback(async () => {
    const trimmedSearch = searchQuery.trim();
    const eventsUrl = trimmedSearch
      ? `${base}/events/search?q=${encodeURIComponent(trimmedSearch)}`
      : `${base}/events${statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ""}`;

    const [hRes, mRes, wRes, rRes, eRes, dRes] = await Promise.all([
      fetch(`${base}/health`),
      fetch(`${base}/metrics`),
      fetch(`${base}/worker/status`),
      fetch(`${base}/events/routing-summary`),
      fetch(eventsUrl),
      fetch(`${base}/dlq`),
    ]);

    if (!hRes.ok || !mRes.ok || !wRes.ok || !rRes.ok || !eRes.ok || !dRes.ok) {
      throw new Error("Backend returned an error");
    }

    const [hData, mData, wData, rData, eData, dData] = await Promise.all([
      hRes.json(),
      mRes.json(),
      wRes.json(),
      rRes.json(),
      eRes.json(),
      dRes.json(),
    ]);

    setHealth(hData);
    setMetrics(mData);
    setWorkerStatus(wData);
    setRoutingSummary(rData);
    setEvents(eData);
    setDlq(dData);
    setSelectedEvent((prev) =>
      prev ? (eData as EventRecord[]).find((row) => row.event_id === prev.event_id) ?? prev : null
    );

    try {
      const aRes = await fetch(`${base}/audit?limit=25`, {
        headers: adminHeaders(),
      });
      setAudit(aRes.ok ? await aRes.json() : []);
    } catch {
      setAudit([]);
    }

    setLastSyncedAt(new Date().toLocaleTimeString([], { hour12: false }));
  }, [adminHeaders, base, searchQuery, statusFilter]);

  const refresh = useCallback(async () => {
    try {
      await fetchAll();
      setNotice("");
    } catch {
      setNotice("Backend unreachable or returned an error");
    }
  }, [fetchAll]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await fetchAll();
        if (!cancelled) setNotice("");
      } catch {
        if (!cancelled) setNotice("Backend unreachable or returned an error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchAll]);

  useEffect(() => {
    if (!livePoll) return;
    const timer = setInterval(() => {
      void fetchAll().catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [fetchAll, livePoll]);

  function scheduleRefresh() {
    setTimeout(() => void refresh(), 350);
    setTimeout(() => void refresh(), 1400);
  }

  async function sendEvent(overrideId?: string) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(payloadText || "{}");
    } catch {
      setNotice("Payload must be valid JSON");
      return;
    }

    const idToSend = (overrideId ?? eventId).trim();
    if (!idToSend) {
      setNotice("event_id is required");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`${base}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: idToSend,
          event_type: eventType.trim() || "order.created",
          payload: parsed,
          simulate_failure: simulateFailure,
          target_url: targetUrl.trim() || null,
          api_key: apiKey.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(`POST /events rejected (${res.status})`);
        return;
      }
      setNotice(`${idToSend} -> ${data.status ?? "queued"}`);
      scheduleRefresh();
    } catch {
      setNotice("Backend unreachable");
    } finally {
      setBusy(false);
    }
  }

  async function runAdminAction(
    label: string,
    path: string,
    method: "POST" | "DELETE",
    body?: unknown
  ) {
    setBusy(true);
    try {
      const headers: HeadersInit = { ...adminHeaders() };
      if (body !== undefined) {
        (headers as Record<string, string>)["Content-Type"] = "application/json";
      }
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(`${label} failed (${res.status})`);
        return;
      }
      if (label === "Seed Demo") {
        setNotice(`Demo seeded (dup check: ${data.duplicate_demo ?? "n/a"})`);
      } else if (label === "Prune") {
        setNotice(`Pruned ${data.removed_count ?? 0} stale records`);
      } else if (label === "Replay All") {
        setNotice(`Requeued ${data.replayed_count ?? 0} DLQ items`);
      } else if (label === "Purge DLQ") {
        setNotice(`Cleared ${data.removed_count ?? 0} DLQ items`);
      } else {
        setNotice(`${label}: ${data.status ?? "ok"}`);
      }
      scheduleRefresh();
    } catch {
      setNotice("Backend unreachable");
    } finally {
      setBusy(false);
    }
  }

  function exportUrl(format: "json" | "jsonl") {
    const params = new URLSearchParams({ format });
    if (statusFilter) params.set("status", statusFilter);
    return `${base}/events/export?${params.toString()}`;
  }

  const fieldCls =
    "w-full rounded-lg border border-slate-300 bg-slate-50/70 px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-cyan-700 focus:bg-white focus:outline-none";
  const btnPrimary =
    "rounded-lg bg-cyan-700 px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-white shadow-xs transition hover:bg-cyan-800 disabled:opacity-45 cursor-pointer";
  const btnSoft =
    "rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-800 transition hover:border-slate-400 hover:bg-slate-100 disabled:opacity-45 cursor-pointer";
  const btnDanger =
    "rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-700 transition hover:bg-rose-100 disabled:opacity-45 cursor-pointer";

  const kpis: Array<[string, number | string, string, string]> = [
    ["Total Events", metrics?.total_events ?? 0, "text-slate-900", "bg-slate-500"],
    ["Processed", metrics?.processed ?? 0, "text-emerald-700", "bg-emerald-500"],
    ["Queued", metrics?.queued ?? 0, "text-cyan-800", "bg-cyan-600"],
    ["Retrying", metrics?.retrying ?? 0, "text-amber-700", "bg-amber-500"],
    ["DLQ", metrics?.dlq_size ?? 0, "text-rose-700", "bg-rose-600"],
    ["In Flight", workerStatus?.in_flight ?? 0, "text-violet-700", "bg-violet-600"],
    ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "text-indigo-700", "bg-indigo-500"],
    ["Avg Attempts", metrics?.avg_attempts ?? 0, "text-slate-800", "bg-teal-600"],
  ];

  return (
    <div className="min-h-screen bg-[#F3F6FA] text-slate-900">
      {/* Top Blueprint Accent Bar */}
      <div className="h-1.5 w-full bg-gradient-to-r from-cyan-700 via-violet-600 to-amber-500" />

      <div className="mx-auto max-w-[1380px] space-y-5 px-4 py-6 sm:px-6">
        {/* Header */}
        <header className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:flex-row lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-cyan-800">
              <span className="rounded-full bg-cyan-50 px-2.5 py-0.5 ring-1 ring-cyan-200">
                Nordic Blueprint
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">FastAPI + Next.js</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">Synced {lastSyncedAt || "--:--:--"}</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Event Control Plane
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-slate-700">
              mode: <strong className="text-slate-950">{health?.mode ?? "offline"}</strong>
            </span>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-slate-700">
              auth: <strong className="text-slate-950">{health?.auth_required ? "token" : "open"}</strong>
            </span>
            <button
              type="button"
              onClick={() => setLivePoll((v) => !v)}
              className={`rounded-full px-3 py-1 font-medium transition cursor-pointer ${
                livePoll
                  ? "bg-emerald-600 text-white"
                  : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {livePoll ? "Live 3s" : "Manual"}
            </button>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-violet-700 hover:bg-violet-100"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 hover:bg-slate-50"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 hover:bg-slate-50"
            >
              JSONL
            </a>
          </div>
        </header>

        {/* Connection & Admin Controls */}
        <section className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs md:grid-cols-12">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Backend Endpoint
            </span>
            <input
              type="text"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              className={fieldCls}
            />
          </label>
          <label className="md:col-span-3">
            <span className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Admin Token
            </span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="internal mode only"
              className={fieldCls}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2 md:col-span-5">
            <button type="button" disabled={busy} onClick={() => void refresh()} className={btnSoft}>
              Refresh
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAdminAction("Seed Demo", "/demo/seed", "POST")}
              className={btnPrimary}
            >
              Seed Demo
            </button>
            <label className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700">
              <span className="text-slate-500">TTL(m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) => setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))}
                className="w-16 bg-transparent text-right font-semibold text-slate-900 focus:outline-none"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAdminAction("Prune", "/admin/prune", "POST", {
                  older_than_minutes: pruneMinutes,
                })
              }
              className={btnDanger}
            >
              Prune
            </button>
          </div>
        </section>

        {notice && (
          <div className="flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 font-mono text-xs text-amber-900">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice("")}
              className="uppercase tracking-wider underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {kpis.map(([label, value, valueCls, barCls]) => (
            <div
              key={label}
              className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs"
            >
              <div className={`h-1 w-full ${barCls}`} />
              <div className="p-3.5">
                <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {label}
                </div>
                <div className={`mt-1 font-mono text-2xl font-bold tabular-nums ${valueCls}`}>
                  {value}
                </div>
              </div>
            </div>
          ))}
        </section>

        {/* Telemetry Graphs */}
        <TelemetryGraphs events={events} routingSummary={routingSummary} />

        {/* Composer + Routing & DLQ */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:col-span-7">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                Ingest Event
              </h2>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600">
                order.* → billing · iot.* → telemetry
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[10px] font-semibold uppercase text-slate-500">
                  event_id
                </span>
                <input
                  type="text"
                  value={eventId}
                  onChange={(e) => setEventId(e.target.value)}
                  className={fieldCls}
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[10px] font-semibold uppercase text-slate-500">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className={fieldCls}
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs text-slate-700">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 rounded accent-rose-600"
                  />
                  simulate_failure
                </span>
              </label>
            </div>

            <label className="mt-3 block">
              <span className="mb-1 block font-mono text-[10px] font-semibold uppercase text-slate-500">
                payload (JSON)
              </span>
              <textarea
                rows={3}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className={fieldCls}
              />
            </label>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label>
                <span className="mb-1 block font-mono text-[10px] font-semibold uppercase text-slate-500">
                  BYOK target_url
                </span>
                <input
                  type="text"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://example.com/webhooks/events"
                  className={fieldCls}
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[10px] font-semibold uppercase text-slate-500">
                  BYOK api_key
                </span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className={fieldCls}
                />
              </label>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void sendEvent()} className={btnPrimary}>
                Dispatch Event
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendEvent(eventId)}
                className={btnSoft}
              >
                Test Duplicate
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-5 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:col-span-5">
            <div>
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                  Routing Matrix
                </h2>
                <span className="font-mono text-[11px] text-slate-500">
                  depth {workerStatus?.queue_depth ?? 0} · max {workerStatus?.max_retries ?? 3}x
                </span>
              </div>
              <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10px] uppercase text-slate-500">
                      <th className="px-3 py-2">Handler</th>
                      <th className="px-2.5 py-2">Total</th>
                      <th className="px-2.5 py-2">OK</th>
                      <th className="px-2.5 py-2">Act</th>
                      <th className="px-2.5 py-2">DLQ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.keys(routingSummary).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-4 text-slate-400">
                          No handlers active yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, b]) => (
                        <tr key={handler} className="border-b border-slate-100 last:border-0">
                          <td className="px-3 py-2 font-semibold text-slate-800">{handler}</td>
                          <td className="px-2.5 py-2 tabular-nums text-slate-700">{b.total}</td>
                          <td className="px-2.5 py-2 tabular-nums text-emerald-700">{b.processed}</td>
                          <td className="px-2.5 py-2 tabular-nums text-cyan-800">{b.active}</td>
                          <td className="px-2.5 py-2 tabular-nums text-rose-700">{b.failed_dlq}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-rose-700">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAdminAction("Replay All", "/dlq/replay-all", "POST")}
                    className={btnSoft}
                  >
                    Replay All
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAdminAction("Purge DLQ", "/dlq", "DELETE")}
                    className={btnDanger}
                  >
                    Purge
                  </button>
                </div>
              </div>
              {dlq.length === 0 ? (
                <p className="mt-2 font-mono text-xs text-slate-400">Queue clear.</p>
              ) : (
                <ul className="mt-2.5 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 bg-rose-50/40 px-3 py-2 font-mono text-xs"
                    >
                      <span className="truncate text-slate-800">
                        <strong>{item.event_id}</strong> · {item.error_message || "failed"}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAdminAction(
                            `Replay ${item.event_id}`,
                            `/dlq/${encodeURIComponent(item.event_id)}/replay`,
                            "POST"
                          )
                        }
                        className={btnSoft}
                      >
                        Replay
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* Events Ledger + Inspector */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                Event Ledger ({events.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-800"
                >
                  <option value="">All statuses</option>
                  <option value="queued">queued</option>
                  <option value="retrying">retrying</option>
                  <option value="processed">processed</option>
                  <option value="failed_dlq">failed_dlq</option>
                </select>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter id, type, payload..."
                  className="w-52 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-800"
                />
                {searchQuery && (
                  <button type="button" onClick={() => setSearchQuery("")} className={btnSoft}>
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10px] uppercase text-slate-500">
                    <th className="px-3 py-2">ID</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Mode</th>
                    <th className="px-3 py-2">Tries</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {events.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-slate-400">
                        No matching events.
                      </td>
                    </tr>
                  ) : (
                    events.map((ev) => {
                      const activeRow = selectedEvent?.event_id === ev.event_id;
                      return (
                        <tr
                          key={ev.event_id}
                          onClick={() => setSelectedEvent(ev)}
                          className={`border-b border-slate-100 last:border-0 transition cursor-pointer ${
                            activeRow ? "bg-cyan-50/80" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="px-3 py-2.5 font-semibold text-slate-900">
                            {ev.event_id}
                            {ev.has_byok && (
                              <span className="ml-1.5 rounded bg-violet-100 px-1.5 py-0.5 text-[9px] font-semibold text-violet-700">
                                BYOK
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700">{ev.event_type}</td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${statusPill(ev.status)}`}
                            >
                              {ev.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">{ev.delivery_mode}</td>
                          <td className="px-3 py-2.5 tabular-nums text-slate-700">{ev.attempts}</td>
                          <td
                            className="px-3 py-2.5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAdminAction(
                                    `Requeue ${ev.event_id}`,
                                    `/events/${encodeURIComponent(ev.event_id)}/requeue`,
                                    "POST",
                                    { simulate_failure: false }
                                  )
                                }
                                className={btnSoft}
                              >
                                Requeue
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAdminAction(
                                    `Delete ${ev.event_id}`,
                                    `/events/${encodeURIComponent(ev.event_id)}`,
                                    "DELETE"
                                  )
                                }
                                className={btnDanger}
                              >
                                Del
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <aside className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs lg:col-span-4">
            <h2 className="border-b border-slate-100 pb-3 font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
              Payload Inspector
            </h2>
            {!selectedEvent ? (
              <p className="mt-4 font-mono text-xs text-slate-400">
                Click any row in the ledger to inspect routing, delivery mode, and JSON payload.
              </p>
            ) : (
              <div className="mt-4 space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">{selectedEvent.event_id}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase ${statusPill(selectedEvent.status)}`}>
                    {selectedEvent.status}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-[11px]">
                  <div>
                    <dt className="text-slate-400">Type</dt>
                    <dd className="font-semibold text-slate-800">{selectedEvent.event_type}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Delivery</dt>
                    <dd className="font-semibold text-slate-800">{selectedEvent.delivery_mode}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-400">Target URL</dt>
                    <dd className="truncate text-slate-700">{selectedEvent.target_url || "simulated"}</dd>
                  </div>
                </dl>
                {selectedEvent.error_message && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-700">
                    {selectedEvent.error_message}
                  </div>
                )}
                <pre className="max-h-64 overflow-auto rounded-xl bg-slate-900 p-3.5 text-[11px] text-cyan-100">
                  {JSON.stringify(selectedEvent.payload, null, 2)}
                </pre>
              </div>
            )}
          </aside>
        </section>

        {/* Audit Trail */}
        <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
          <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
            Audit Trail ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-2 font-mono text-xs text-slate-400">
              No audit records visible (provide X-Admin-Token in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10px] uppercase text-slate-500">
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Mode</th>
                    <th className="px-3 py-2">Target</th>
                    <th className="px-3 py-2">Detail</th>
                    <th className="px-3 py-2">Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((entry) => (
                    <tr key={entry.id} className="border-b border-slate-100 last:border-0">
                      <td className="px-3 py-2 tabular-nums text-slate-500">{entry.id}</td>
                      <td className="px-3 py-2 font-semibold text-slate-900">{entry.action}</td>
                      <td className="px-3 py-2 text-slate-600">{entry.actor_mode}</td>
                      <td className="px-3 py-2 text-slate-700">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2 text-slate-700">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-slate-400">{entry.created_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}