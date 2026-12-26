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
      return "border-[#059669] bg-[#D1FAE5] text-[#065F46]";
    case "failed_dlq":
      return "border-[#E11D48] bg-[#FFE4E6] text-[#9F1239]";
    case "retrying":
      return "border-[#EA580C] bg-[#FFEDD5] text-[#9A3412]";
    default:
      return "border-[#2563EB] bg-[#DBEAFE] text-[#1E40AF]";
  }
}

export default function DashboardPage() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API);
  const [adminToken, setAdminToken] = useState("");
  const [eventId, setEventId] = useState("evt-100");
  const [eventType, setEventType] = useState("order.created");
  const [payloadText, setPayloadText] = useState(
    '{"amount": 49, "currency": "USD"}'
  );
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
  const [routingSummary, setRoutingSummary] = useState<
    Record<string, RoutingBucket>
  >({});
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [dlq, setDlq] = useState<EventRecord[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventRecord | null>(null);
  const [notice, setNotice] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState("");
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
      : `${base}/events${
          statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ""
        }`;

    const [hRes, mRes, wRes, rRes, eRes, dRes] = await Promise.all([
      fetch(`${base}/health`),
      fetch(`${base}/metrics`),
      fetch(`${base}/worker/status`),
      fetch(`${base}/events/routing-summary`),
      fetch(eventsUrl),
      fetch(`${base}/dlq`),
    ]);

    if (
      !hRes.ok ||
      !mRes.ok ||
      !wRes.ok ||
      !rRes.ok ||
      !eRes.ok ||
      !dRes.ok
    ) {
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
      prev
        ? (eData as EventRecord[]).find((row) => row.event_id === prev.event_id) ??
          prev
        : null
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
        (headers as Record<string, string>)["Content-Type"] =
          "application/json";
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
    "w-full border-2 border-[#1E2559]/25 bg-[#FFFDF7] px-3 py-2 font-mono text-xs text-[#1E2559] placeholder:text-[#6B729E] focus:border-[#2563EB] focus:outline-none";
  const btnPrimary =
    "border-2 border-[#1E2559] bg-[#2563EB] px-3.5 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#FFFDF7] shadow-[3px_3px_0px_#1E2559] transition hover:bg-[#1D4ED8] active:translate-x-[1px] active:translate-y-[1px] disabled:opacity-45 cursor-pointer";
  const btnMint =
    "border-2 border-[#1E2559] bg-[#059669] px-3.5 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#FFFDF7] shadow-[3px_3px_0px_#1E2559] transition hover:bg-[#047857] active:translate-x-[1px] active:translate-y-[1px] disabled:opacity-45 cursor-pointer";
  const btnInk =
    "border-2 border-[#1E2559] bg-[#FFFDF7] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#1E2559] shadow-[3px_3px_0px_#F59E0B] transition hover:bg-[#FDECC8] disabled:opacity-45 cursor-pointer";
  const btnDanger =
    "border-2 border-[#1E2559] bg-[#E11D48] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#FFFDF7] shadow-[3px_3px_0px_#1E2559] transition hover:bg-[#BE123C] disabled:opacity-45 cursor-pointer";

  const kpis: Array<{
    label: string;
    value: number | string;
    accent: string;
    bg: string;
  }> = [
    {
      label: "Events",
      value: metrics?.total_events ?? 0,
      accent: "#2563EB",
      bg: "#EFF6FF",
    },
    {
      label: "Processed",
      value: metrics?.processed ?? 0,
      accent: "#059669",
      bg: "#ECFDF5",
    },
    {
      label: "Queued",
      value: metrics?.queued ?? 0,
      accent: "#0891B2",
      bg: "#ECFEFF",
    },
    {
      label: "Retrying",
      value: metrics?.retrying ?? 0,
      accent: "#EA580C",
      bg: "#FFF7ED",
    },
    {
      label: "DLQ",
      value: metrics?.dlq_size ?? 0,
      accent: "#E11D48",
      bg: "#FFF1F2",
    },
    {
      label: "In Flight",
      value: workerStatus?.in_flight ?? 0,
      accent: "#7C3AED",
      bg: "#F5F3FF",
    },
    {
      label: "BYOK Keys",
      value: workerStatus?.pending_byok_secrets ?? 0,
      accent: "#D97706",
      bg: "#FEF3C7",
    },
    {
      label: "Avg Try",
      value: metrics?.avg_attempts ?? 0,
      accent: "#1E2559",
      bg: "#FDECC8",
    },
  ];

  return (
    <div className="min-h-screen bg-[#FFF7E6] text-[#1E2559] selection:bg-[#F59E0B] selection:text-[#1E2559]">
      <div className="mx-auto max-w-[1420px] px-4 py-6 sm:px-6">
        <header className="grid grid-cols-1 border-2 border-[#1E2559] bg-[#FFFDF7] shadow-[6px_6px_0px_#2563EB] lg:grid-cols-12">
          <div className="flex items-stretch lg:col-span-7">
            <div className="flex w-4 shrink-0 flex-col border-r-2 border-[#1E2559]">
              <span className="flex-1 bg-[#E11D48]" />
              <span className="flex-1 bg-[#F59E0B]" />
              <span className="flex-1 bg-[#059669]" />
              <span className="flex-1 bg-[#2563EB]" />
            </div>
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#4B558A]">
                <span className="bg-[#FEF3C7] px-2 py-0.5 text-[#92400E]">
                  FastAPI + Next.js
                </span>
                <span>Idempotent Queue</span>
                <span>Synced {lastSyncedAt || "--:--:--"}</span>
              </div>
              <h1 className="mt-1.5 text-2xl font-black tracking-[-0.03em] text-[#1E2559] sm:text-3xl">
                Event Control Plane
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-[#1E2559] bg-[#FDECC8] px-5 py-3.5 font-mono text-[11px] font-bold lg:col-span-5 lg:justify-end lg:border-t-0 lg:border-l-2">
            <span className="border border-[#1E2559] bg-[#FFFDF7] px-2.5 py-1 uppercase">
              {health?.mode ?? "offline"}
            </span>
            <span className="border border-[#1E2559] bg-[#FFFDF7] px-2.5 py-1 uppercase">
              auth: {health?.auth_required ? "token" : "open"}
            </span>
            <button
              type="button"
              onClick={() => setLivePoll((v) => !v)}
              className={`border-2 border-[#1E2559] px-2.5 py-1 uppercase cursor-pointer ${
                livePoll
                  ? "bg-[#059669] text-[#FFFDF7]"
                  : "bg-[#FFFDF7] text-[#1E2559]"
              }`}
            >
              {livePoll ? "Live 3s" : "Manual"}
            </button>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="border border-[#2563EB] bg-[#DBEAFE] px-2 py-1 text-[#1E40AF] hover:bg-[#BFDBFE]"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="border border-[#0891B2] bg-[#CFFAFE] px-2 py-1 text-[#155E75] hover:bg-[#A5F3FC]"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="border border-[#7C3AED] bg-[#EDE9FE] px-2 py-1 text-[#5B21B6] hover:bg-[#DDD6FE]"
            >
              JSONL
            </a>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-1 gap-3 border-2 border-[#1E2559] bg-[#FDECC8] p-4 shadow-[4px_4px_0px_#1E2559] md:grid-cols-12">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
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
            <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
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
          <div className="flex flex-wrap items-end gap-2.5 md:col-span-5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void refresh()}
              className={btnInk}
            >
              Refresh
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAdminAction("Seed Demo", "/demo/seed", "POST")}
              className={btnMint}
            >
              Seed Demo
            </button>
            <label className="flex items-center gap-1.5 border-2 border-[#1E2559] bg-[#FFFDF7] px-2.5 py-1.5 font-mono text-[11px] font-semibold">
              <span className="text-[#4B558A]">TTL(m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) =>
                  setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))
                }
                className="w-16 bg-transparent text-right text-[#1E2559] outline-none"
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
          <div className="mt-4 flex items-center justify-between border-2 border-[#1E2559] bg-[#FEF3C7] px-4 py-2.5 font-mono text-xs font-bold text-[#92400E] shadow-[3px_3px_0px_#EA580C]">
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

        <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {kpis.map((kpi) => (
            <div
              key={kpi.label}
              className="border-2 border-[#1E2559] p-3.5 shadow-[3px_3px_0px_#1E2559]"
              style={{ backgroundColor: kpi.bg }}
            >
              <div className="flex items-center justify-between font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#4B558A]">
                <span>{kpi.label}</span>
                <span
                  className="h-2.5 w-2.5 border border-[#1E2559]"
                  style={{ backgroundColor: kpi.accent }}
                />
              </div>
              <div className="mt-1.5 font-mono text-2xl font-black text-[#1E2559] tabular-nums">
                {kpi.value}
              </div>
            </div>
          ))}
        </section>

        <div className="mt-5">
          <TelemetryGraphs events={events} routingSummary={routingSummary} />
        </div>

        <section className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="border-2 border-[#1E2559] bg-[#FFFDF7] p-5 shadow-[4px_4px_0px_#7C3AED] lg:col-span-7">
            <div className="flex items-center justify-between border-b border-[#1E2559]/15 pb-2.5">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
                Ingest Event
              </h2>
              <span className="bg-[#EDE9FE] px-2 py-0.5 font-mono text-[10px] font-bold text-[#5B21B6]">
                order.* -> billing · iot.* -> telemetry
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#4B558A]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#4B558A]">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className={fieldCls}
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs font-semibold text-[#1E2559]">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 accent-[#E11D48]"
                  />
                  simulate_failure
                </span>
              </label>
            </div>

            <label className="mt-3 block">
              <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#4B558A]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#4B558A]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#4B558A]">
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

            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendEvent()}
                className={btnPrimary}
              >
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

          <div className="flex flex-col justify-between gap-5 border-2 border-[#1E2559] bg-[#FFFDF7] p-5 shadow-[4px_4px_0px_#0891B2] lg:col-span-5">
            <div>
              <div className="flex items-center justify-between border-b border-[#1E2559]/15 pb-2.5">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
                  Routing Matrix
                </h2>
                <span className="bg-[#E0F2FE] px-2 py-0.5 font-mono text-[10px] font-bold text-[#0369A1]">
                  depth {workerStatus?.queue_depth ?? 0} · max{" "}
                  {workerStatus?.max_retries ?? 3}x
                </span>
              </div>
              <div className="mt-3 overflow-x-auto border border-[#1E2559]/25">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[#1E2559]/20 bg-[#FDECC8] text-left text-[10px] uppercase text-[#1E2559]">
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
                        <td colSpan={5} className="px-3 py-3 text-[#4B558A]">
                          No handlers active yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, b]) => (
                        <tr
                          key={handler}
                          className="border-b border-[#1E2559]/10 bg-[#FFF7E6]"
                        >
                          <td className="px-3 py-2 font-bold text-[#1E2559]">
                            {handler}
                          </td>
                          <td className="px-2.5 py-2 tabular-nums">{b.total}</td>
                          <td className="px-2.5 py-2 font-bold text-[#059669] tabular-nums">
                            {b.processed}
                          </td>
                          <td className="px-2.5 py-2 font-bold text-[#2563EB] tabular-nums">
                            {b.active}
                          </td>
                          <td className="px-2.5 py-2 font-bold text-[#E11D48] tabular-nums">
                            {b.failed_dlq}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t-2 border-[#1E2559]/15 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#E11D48]">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAdminAction("Replay All", "/dlq/replay-all", "POST")
                    }
                    className={btnInk}
                  >
                    Replay All
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAdminAction("Purge DLQ", "/dlq", "DELETE")
                    }
                    className={btnDanger}
                  >
                    Purge
                  </button>
                </div>
              </div>
              {dlq.length === 0 ? (
                <p className="mt-2 border border-dashed border-[#059669]/40 bg-[#ECFDF5] px-3 py-2 font-mono text-xs font-semibold text-[#065F46]">
                  Queue clear.
                </p>
              ) : (
                <ul className="mt-2.5 divide-y divide-[#1E2559]/15 border-2 border-[#1E2559]">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 bg-[#FFF1F2] px-3 py-2 font-mono text-xs"
                    >
                      <span className="truncate text-[#9F1239]">
                        <strong>{item.event_id}</strong> ·{" "}
                        {item.error_message || "failed"}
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

        <section className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="border-2 border-[#1E2559] bg-[#FFFDF7] p-5 shadow-[4px_4px_0px_#F59E0B] lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2559]/15 pb-3">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
                Event Ledger ({events.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="border-2 border-[#1E2559]/25 bg-[#FFF7E6] px-2.5 py-1.5 font-mono text-xs font-semibold text-[#1E2559]"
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
                  className="w-52 border-2 border-[#1E2559]/25 bg-[#FFF7E6] px-2.5 py-1.5 font-mono text-xs text-[#1E2559]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className={btnInk}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 overflow-x-auto border border-[#1E2559]/25">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#1E2559]/20 bg-[#FDECC8] text-left text-[10px] uppercase text-[#1E2559]">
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
                      <td colSpan={6} className="px-3 py-5 text-[#4B558A]">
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
                          className={`border-b border-[#1E2559]/10 transition cursor-pointer ${
                            activeRow
                              ? "bg-[#DBEAFE]"
                              : "bg-[#FFFDF7] hover:bg-[#FFF7E6]"
                          }`}
                        >
                          <td className="px-3 py-2 font-bold text-[#1E2559]">
                            {ev.event_id}
                            {ev.has_byok && (
                              <span className="ml-1.5 border border-[#EA580C] bg-[#FFEDD5] px-1 text-[9px] font-bold text-[#9A3412]">
                                BYOK
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">{ev.event_type}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-block border px-1.5 py-0.5 text-[10px] font-bold uppercase ${statusPill(
                                ev.status
                              )}`}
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
                                    `/events/${encodeURIComponent(
                                      ev.event_id
                                    )}/requeue`,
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

          <aside className="border-2 border-[#1E2559] bg-[#FDECC8] p-5 shadow-[4px_4px_0px_#2563EB] lg:col-span-4">
            <h2 className="border-b border-[#1E2559]/20 pb-2.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
              Payload Inspector
            </h2>
            {!selectedEvent ? (
              <p className="mt-3 border border-dashed border-[#1E2559]/30 bg-[#FFFDF7] p-3 font-mono text-xs text-[#4B558A]">
                Click any row in the ledger to inspect routing, delivery mode,
                and JSON payload.
              </p>
            ) : (
              <div className="mt-3 space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between border-b border-[#1E2559]/20 pb-2">
                  <span className="font-black text-[#1E2559]">
                    {selectedEvent.event_id}
                  </span>
                  <span
                    className={`border px-1.5 py-0.5 text-[10px] font-bold uppercase ${statusPill(
                      selectedEvent.status
                    )}`}
                  >
                    {selectedEvent.status}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-2 border border-[#1E2559]/15 bg-[#FFFDF7] p-2.5 text-[11px]">
                  <div>
                    <dt className="text-[#4B558A]">Type</dt>
                    <dd className="font-bold text-[#1E2559]">
                      {selectedEvent.event_type}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#4B558A]">Delivery</dt>
                    <dd className="font-bold text-[#0891B2]">
                      {selectedEvent.delivery_mode}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[#4B558A]">Target URL</dt>
                    <dd className="truncate text-[#1E2559]">
                      {selectedEvent.target_url || "simulated"}
                    </dd>
                  </div>
                </dl>
                {selectedEvent.error_message && (
                  <div className="border-2 border-[#E11D48] bg-[#FFE4E6] p-2 text-[11px] font-semibold text-[#9F1239]">
                    {selectedEvent.error_message}
                  </div>
                )}
                <pre className="max-h-64 overflow-auto border-2 border-[#1E2559] bg-[#FFFDF7] p-3 text-[11px] text-[#1E2559]">
                  {JSON.stringify(selectedEvent.payload, null, 2)}
                </pre>
              </div>
            )}
          </aside>
        </section>

        <section className="mt-5 border-2 border-[#1E2559] bg-[#FFFDF7] p-5 shadow-[4px_4px_0px_#059669]">
          <h2 className="border-b border-[#1E2559]/15 pb-2.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#1E2559]">
            Audit Trail ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-3 font-mono text-xs text-[#4B558A]">
              No audit records visible (provide X-Admin-Token in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto border border-[#1E2559]/25">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#1E2559]/20 bg-[#FDECC8] text-left text-[10px] uppercase text-[#1E2559]">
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
                    <tr
                      key={entry.id}
                      className="border-b border-[#1E2559]/10 bg-[#FFF7E6]"
                    >
                      <td className="px-3 py-2 tabular-nums">{entry.id}</td>
                      <td className="px-3 py-2 font-bold text-[#1E2559]">
                        {entry.action}
                      </td>
                      <td className="px-3 py-2">{entry.actor_mode}</td>
                      <td className="px-3 py-2">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-[#4B558A]">
                        {entry.created_at}
                      </td>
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