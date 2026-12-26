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
      return "border-[#1E6B52] bg-[#1E6B52]/12 text-[#1E6B52] dark:text-[#6EE7B7]";
    case "failed_dlq":
      return "border-[#B83A2D] bg-[#B83A2D]/14 text-[#B83A2D] dark:text-[#FCA5A5]";
    case "retrying":
      return "border-[#B37A1E] bg-[#B37A1E]/14 text-[#8F5F12] dark:text-[#FCD34D]";
    default:
      return "border-[#234F8C] bg-[#234F8C]/12 text-[#234F8C] dark:text-[#93C5FD]";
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
    "w-full border border-[#181816]/25 bg-white px-3 py-2 font-mono text-xs text-[#181816] placeholder:text-[#6B685E] focus:border-[#234F8C] focus:outline-none dark:border-[#373C45] dark:bg-[#12151A] dark:text-[#ECE9E0] dark:placeholder:text-[#7E8591]";
  const btnPrimary =
    "border border-[#234F8C] bg-[#234F8C] px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#F7F4EC] transition hover:bg-[#1B3E6F] disabled:opacity-45 cursor-pointer";
  const btnInk =
    "border border-[#181816] bg-transparent px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#181816] transition hover:bg-[#181816] hover:text-[#EAE5D9] dark:border-[#D6D1C4] dark:text-[#ECE9E0] dark:hover:bg-[#ECE9E0] dark:hover:text-[#14171C] disabled:opacity-45 cursor-pointer";
  const btnDanger =
    "border border-[#B83A2D] bg-transparent px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#B83A2D] transition hover:bg-[#B83A2D] hover:text-[#F7F4EC] disabled:opacity-45 cursor-pointer";

  const kpis: Array<[string, number | string, string]> = [
    ["Events", metrics?.total_events ?? 0, "#EAE5D9"],
    ["Processed", metrics?.processed ?? 0, "#34D399"],
    ["Queued", metrics?.queued ?? 0, "#60A5FA"],
    ["Retrying", metrics?.retrying ?? 0, "#FBBF24"],
    ["DLQ", metrics?.dlq_size ?? 0, "#F87171"],
    ["In Flight", workerStatus?.in_flight ?? 0, "#A78BFA"],
    ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "#F59E0B"],
    ["Avg Try", metrics?.avg_attempts ?? 0, "#D6D1C4"],
  ];

  return (
    <div className="min-h-screen bg-[#EAE5D9] text-[#181816] selection:bg-[#234F8C] selection:text-white dark:bg-[#121418] dark:text-[#ECE9E0]">
      <div className="mx-auto max-w-[1400px] border-x border-[#181816]/30 dark:border-[#343942]">
        {/* Masthead */}
        <header className="grid grid-cols-1 border-b-2 border-[#181816] lg:grid-cols-12 dark:border-[#4A515E]">
          <div className="flex items-stretch lg:col-span-7">
            <div className="flex w-3 shrink-0 flex-col">
              <span className="flex-1 bg-[#B83A2D]" />
              <span className="flex-1 bg-[#234F8C]" />
              <span className="flex-1 bg-[#B37A1E]" />
            </div>
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] uppercase tracking-[0.22em] text-[#5D5A52] dark:text-[#989FA9]">
                <span>FastAPI + Next.js</span>
                <span aria-hidden="true">/</span>
                <span>Idempotent Queue</span>
                <span aria-hidden="true">/</span>
                <span>Synced {lastSyncedAt || "--:--:--"}</span>
              </div>
              <h1 className="mt-1 text-2xl font-bold tracking-[-0.03em] sm:text-[28px]">
                Event Control Plane
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#181816]/25 bg-[#E2DCCD] px-5 py-3 font-mono text-[11px] lg:col-span-5 lg:justify-end lg:border-t-0 lg:border-l dark:border-[#343942] dark:bg-[#181B20]">
            <span className="border border-[#181816]/40 bg-white/70 px-2 py-1 uppercase dark:border-[#4A515E] dark:bg-[#121418]">
              {health?.mode ?? "offline"}
            </span>
            <span className="border border-[#181816]/40 bg-white/70 px-2 py-1 uppercase dark:border-[#4A515E] dark:bg-[#121418]">
              auth: {health?.auth_required ? "token" : "open"}
            </span>
            <button
              type="button"
              onClick={() => setLivePoll((v) => !v)}
              className={`border px-2.5 py-1 uppercase cursor-pointer ${
                livePoll
                  ? "border-[#1E6B52] bg-[#1E6B52] text-white"
                  : "border-[#181816]/40 text-[#181816] dark:border-[#4A515E] dark:text-[#ECE9E0]"
              }`}
            >
              {livePoll ? "Live 3s" : "Manual"}
            </button>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-[#234F8C] decoration-2 underline-offset-4 hover:text-[#234F8C]"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-[#181816]/40 underline-offset-4 hover:text-[#234F8C]"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-[#181816]/40 underline-offset-4 hover:text-[#234F8C]"
            >
              JSONL
            </a>
          </div>
        </header>

        {/* Connection & Action Strip */}
        <section className="grid grid-cols-1 gap-3 border-b border-[#181816]/25 bg-[#F2EFE7] px-5 py-3.5 md:grid-cols-12 dark:border-[#343942] dark:bg-[#16191E]">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.18em] text-[#5D5A52] dark:text-[#989FA9]">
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
            <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.18em] text-[#5D5A52] dark:text-[#989FA9]">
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
            <button type="button" disabled={busy} onClick={() => void refresh()} className={btnInk}>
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
            <label className="flex items-center gap-1.5 border border-[#181816]/25 bg-white px-2.5 py-1.5 font-mono text-[11px] dark:border-[#373C45] dark:bg-[#12151A]">
              <span className="text-[#5D5A52] dark:text-[#989FA9]">TTL(m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) => setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))}
                className="w-16 bg-transparent text-right outline-none"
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
          <div className="flex items-center justify-between border-b border-[#B37A1E] bg-[#B37A1E]/15 px-5 py-2 font-mono text-xs text-[#6B460B] dark:text-[#FCD34D]">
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

        {/* Slate-Charcoal Telemetry Band */}
        <section className="grid grid-cols-2 border-b-2 border-[#181816] bg-[#1C1F24] text-[#ECE9E0] sm:grid-cols-4 lg:grid-cols-8 dark:border-[#4A515E]">
          {kpis.map(([label, value, color], idx) => (
            <div
              key={label}
              className={`px-4 py-3.5 ${
                idx > 0 ? "border-l border-white/10" : ""
              }`}
            >
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-[#9BA3B0]">
                <span className="h-1.5 w-1.5" style={{ backgroundColor: color }} />
                <span>{label}</span>
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums">
                {value}
              </div>
            </div>
          ))}
        </section>

        {/* Graphs */}
        <div className="border-b border-[#181816]/25 bg-[#EAE5D9] p-5 dark:border-[#343942] dark:bg-[#121418]">
          <TelemetryGraphs events={events} routingSummary={routingSummary} />
        </div>

        {/* Composer + Routing & DLQ */}
        <section className="grid grid-cols-1 border-b border-[#181816]/25 lg:grid-cols-12 dark:border-[#343942]">
          <div className="border-b border-[#181816]/25 bg-[#F2EFE7] p-5 lg:col-span-7 lg:border-b-0 lg:border-r dark:border-[#343942] dark:bg-[#16191E]">
            <div className="flex items-center justify-between">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
                Ingest Event
              </h2>
              <span className="font-mono text-[10px] text-[#5D5A52] dark:text-[#989FA9]">
                order.* → billing · iot.* → telemetry
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#5D5A52] dark:text-[#989FA9]">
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
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#5D5A52] dark:text-[#989FA9]">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className={fieldCls}
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 accent-[#B83A2D]"
                  />
                  simulate_failure
                </span>
              </label>
            </div>

            <label className="mt-3 block">
              <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#5D5A52] dark:text-[#989FA9]">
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
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#5D5A52] dark:text-[#989FA9]">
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
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#5D5A52] dark:text-[#989FA9]">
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
                className={btnInk}
              >
                Test Duplicate
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-5 p-5 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
                  Routing Matrix
                </h2>
                <span className="font-mono text-[10px] text-[#5D5A52] dark:text-[#989FA9]">
                  depth {workerStatus?.queue_depth ?? 0} · max {workerStatus?.max_retries ?? 3}x
                </span>
              </div>
              <div className="mt-3 overflow-x-auto border border-[#181816]/25 dark:border-[#343942]">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[#181816]/20 bg-[#E2DCCD] text-left text-[10px] uppercase dark:border-[#343942] dark:bg-[#1B1F26]">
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
                        <td colSpan={5} className="px-3 py-3 text-[#6B685E]">
                          No handlers active yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, b]) => (
                        <tr key={handler} className="border-b border-[#181816]/10 dark:border-[#2A2F38]">
                          <td className="px-3 py-2 font-semibold">{handler}</td>
                          <td className="px-2.5 py-2 tabular-nums">{b.total}</td>
                          <td className="px-2.5 py-2 tabular-nums text-[#1E6B52] dark:text-[#6EE7B7]">
                            {b.processed}
                          </td>
                          <td className="px-2.5 py-2 tabular-nums text-[#234F8C] dark:text-[#93C5FD]">
                            {b.active}
                          </td>
                          <td className="px-2.5 py-2 tabular-nums text-[#B83A2D] dark:text-[#FCA5A5]">
                            {b.failed_dlq}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t border-[#181816]/20 pt-4 dark:border-[#343942]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#B83A2D] dark:text-[#FCA5A5]">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAdminAction("Replay All", "/dlq/replay-all", "POST")}
                    className={btnInk}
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
                <p className="mt-2 font-mono text-xs text-[#6B685E]">Queue clear.</p>
              ) : (
                <ul className="mt-2.5 divide-y divide-[#181816]/15 border border-[#181816]/25 dark:divide-[#2A2F38] dark:border-[#343942]">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 bg-white/60 px-3 py-2 font-mono text-xs dark:bg-[#16191E]"
                    >
                      <span className="truncate">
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
                        className={btnInk}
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
        <section className="grid grid-cols-1 border-b border-[#181816]/25 lg:grid-cols-12 dark:border-[#343942]">
          <div className="p-5 lg:col-span-8 lg:border-r lg:border-[#181816]/25 dark:lg:border-[#343942]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
                Event Ledger ({events.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="border border-[#181816]/25 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-[#373C45] dark:bg-[#12151A]"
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
                  className="w-52 border border-[#181816]/25 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-[#373C45] dark:bg-[#12151A]"
                />
                {searchQuery && (
                  <button type="button" onClick={() => setSearchQuery("")} className={btnInk}>
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 overflow-x-auto border border-[#181816]/25 dark:border-[#343942]">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#181816]/20 bg-[#E2DCCD] text-left text-[10px] uppercase dark:border-[#343942] dark:bg-[#1B1F26]">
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
                      <td colSpan={6} className="px-3 py-5 text-[#6B685E]">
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
                          className={`border-b border-[#181816]/10 transition cursor-pointer dark:border-[#2A2F38] ${
                            activeRow
                              ? "bg-[#234F8C]/12"
                              : "hover:bg-white/60 dark:hover:bg-[#1B1F26]"
                          }`}
                        >
                          <td className="px-3 py-2 font-semibold">
                            {ev.event_id}
                            {ev.has_byok && (
                              <span className="ml-1.5 border border-[#B37A1E]/60 px-1 text-[9px] text-[#8F5F12] dark:text-[#FCD34D]">
                                BYOK
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">{ev.event_type}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-block border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusPill(ev.status)}`}
                            >
                              {ev.status}
                            </span>
                          </td>
                          <td className="px-3 py-2">{ev.delivery_mode}</td>
                          <td className="px-3 py-2 tabular-nums">{ev.attempts}</td>
                          <td
                            className="px-3 py-2 text-right"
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
                                className={btnInk}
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

          <aside className="bg-[#F2EFE7] p-5 lg:col-span-4 dark:bg-[#16191E]">
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
              Payload Inspector
            </h2>
            {!selectedEvent ? (
              <p className="mt-3 font-mono text-xs text-[#6B685E]">
                Click any row in the ledger to inspect routing, delivery mode, and JSON payload.
              </p>
            ) : (
              <div className="mt-3 space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between border-b border-[#181816]/15 pb-2 dark:border-[#343942]">
                  <span className="font-bold">{selectedEvent.event_id}</span>
                  <span className={`border px-1.5 py-0.5 text-[10px] uppercase ${statusPill(selectedEvent.status)}`}>
                    {selectedEvent.status}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <dt className="text-[#5D5A52] dark:text-[#989FA9]">Type</dt>
                    <dd className="font-medium">{selectedEvent.event_type}</dd>
                  </div>
                  <div>
                    <dt className="text-[#5D5A52] dark:text-[#989FA9]">Delivery</dt>
                    <dd className="font-medium">{selectedEvent.delivery_mode}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[#5D5A52] dark:text-[#989FA9]">Target URL</dt>
                    <dd className="truncate">{selectedEvent.target_url || "simulated"}</dd>
                  </div>
                </dl>
                {selectedEvent.error_message && (
                  <div className="border border-[#B83A2D]/50 bg-[#B83A2D]/10 p-2 text-[11px] text-[#B83A2D] dark:text-[#FCA5A5]">
                    {selectedEvent.error_message}
                  </div>
                )}
                <pre className="max-h-64 overflow-auto border border-[#181816]/25 bg-[#1C1F24] p-3 text-[11px] text-[#ECE9E0]">
                  {JSON.stringify(selectedEvent.payload, null, 2)}
                </pre>
              </div>
            )}
          </aside>
        </section>

        {/* Audit Trail */}
        <section className="p-5">
          <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
            Audit Trail ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-2 font-mono text-xs text-[#6B685E]">
              No audit records visible (provide X-Admin-Token in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto border border-[#181816]/25 dark:border-[#343942]">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#181816]/20 bg-[#E2DCCD] text-left text-[10px] uppercase dark:border-[#343942] dark:bg-[#1B1F26]">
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
                    <tr key={entry.id} className="border-b border-[#181816]/10 dark:border-[#2A2F38]">
                      <td className="px-3 py-2 tabular-nums">{entry.id}</td>
                      <td className="px-3 py-2 font-semibold">{entry.action}</td>
                      <td className="px-3 py-2">{entry.actor_mode}</td>
                      <td className="px-3 py-2">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-[#6B685E] dark:text-[#989FA9]">{entry.created_at}</td>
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