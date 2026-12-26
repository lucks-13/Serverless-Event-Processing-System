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
  public_demo_ops?: boolean;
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
      return "border-[#00A878]/50 bg-[#E3FBF2] text-[#006B4D]";
    case "failed_dlq":
      return "border-[#FF3B7F]/50 bg-[#FFE4EE] text-[#B5124D]";
    case "retrying":
      return "border-[#FF8A00]/60 bg-[#FFF0D9] text-[#A85600]";
    default:
      return "border-[#3B5BFF]/50 bg-[#E8ECFF] text-[#2239B8]";
  }
}

export default function DashboardPage() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API);
  const [adminToken, setAdminToken] = useState("");
  const [publicDemoMode, setPublicDemoMode] = useState(true);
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
  const usePublicDemo = publicDemoMode && !adminToken.trim();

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

  async function runAction(
    label: string,
    adminPath: string,
    publicPath: string | null,
    method: "POST" | "DELETE",
    body?: unknown
  ) {
    const usePublic = usePublicDemo && publicPath !== null;
    const targetPath = usePublic ? publicPath : adminPath;

    setBusy(true);
    try {
      const headers: HeadersInit = usePublic ? {} : { ...adminHeaders() };
      if (body !== undefined) {
        (headers as Record<string, string>)["Content-Type"] =
          "application/json";
      }
      const res = await fetch(`${base}${targetPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(data.detail || `${label} failed (${res.status})`);
        return;
      }
      if (label === "Seed Demo") {
        setNotice(
          `${usePublic ? "Public demo seeded" : "Demo seeded"} (dup check: ${
            data.duplicate_demo ?? "n/a"
          })`
        );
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
    "w-full border-2 border-[#C7BCEB] bg-[#FFFDF9] px-3 py-2 font-mono text-xs text-[#241B4B] placeholder:text-[#8E84B5] focus:border-[#3B5BFF] focus:outline-none";
  const btnPrimary =
    "border-2 border-[#2239B8] bg-[#3B5BFF] px-3.5 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#FFFDF9] shadow-[2px_2px_0px_#2239B8] transition hover:bg-[#2A49EB] disabled:opacity-45 cursor-pointer";
  const btnInk =
    "border-2 border-[#241B4B] bg-[#FFF4E6] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#241B4B] shadow-[2px_2px_0px_#C7BCEB] transition hover:bg-[#FFEAD2] disabled:opacity-45 cursor-pointer";
  const btnDanger =
    "border-2 border-[#B5124D] bg-[#FF3B7F] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-[#FFFDF9] shadow-[2px_2px_0px_#B5124D] transition hover:bg-[#E82A6E] disabled:opacity-45 cursor-pointer";

  const kpis: Array<[string, number | string, string, string]> = [
    ["Events", metrics?.total_events ?? 0, "#3B5BFF", "bg-[#E8ECFF]"],
    ["Processed", metrics?.processed ?? 0, "#00A878", "bg-[#E3FBF2]"],
    ["Queued", metrics?.queued ?? 0, "#3B5BFF", "bg-[#E8ECFF]"],
    ["Retrying", metrics?.retrying ?? 0, "#FF8A00", "bg-[#FFF0D9]"],
    ["DLQ", metrics?.dlq_size ?? 0, "#FF3B7F", "bg-[#FFE4EE]"],
    ["In Flight", workerStatus?.in_flight ?? 0, "#7C3AED", "bg-[#F1E8FF]"],
    ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "#FF8A00", "bg-[#FFF5DC]"],
    ["Avg Try", metrics?.avg_attempts ?? 0, "#0099CC", "bg-[#E0F7FF]"],
  ];

  return (
    <div className="min-h-screen bg-[#FFF4E6] text-[#241B4B] selection:bg-[#3B5BFF] selection:text-[#FFFDF9]">
      <div className="mx-auto max-w-[1400px] border-x-2 border-[#C7BCEB] bg-[#FFF4E6]">
        <header className="grid grid-cols-1 border-b-2 border-[#241B4B] bg-gradient-to-r from-[#FFEAD2] via-[#FFF4E6] to-[#F3E8FF] lg:grid-cols-12">
          <div className="flex items-stretch lg:col-span-7">
            <div className="flex w-3.5 shrink-0 flex-col">
              <span className="flex-1 bg-[#FF3B7F]" />
              <span className="flex-1 bg-[#FF8A00]" />
              <span className="flex-1 bg-[#00A878]" />
              <span className="flex-1 bg-[#3B5BFF]" />
            </div>
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#5A5180]">
                <span>Synced {lastSyncedAt || "--:--:--"}</span>
              </div>
              <h1 className="mt-1 text-2xl font-extrabold tracking-[-0.03em] text-[#241B4B] sm:text-[30px]">
                Serverless Event Processing System
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-[#C7BCEB] bg-[#F7F1FF]/80 px-5 py-3 font-mono text-[11px] lg:col-span-5 lg:justify-end lg:border-t-0 lg:border-l-2">
            <span className="border border-[#00A878]/50 bg-[#E3FBF2] px-2.5 py-1 font-semibold uppercase text-[#006B4D]">
              {health?.mode ?? "offline"}
            </span>
            <span className="border border-[#7C3AED]/40 bg-[#F1E8FF] px-2.5 py-1 font-semibold uppercase text-[#5B21B6]">
              auth: {health?.auth_required ? "token" : "open"}
            </span>
            <button
              type="button"
              onClick={() => setPublicDemoMode((v) => !v)}
              className={`border-2 px-2.5 py-1 font-bold uppercase cursor-pointer ${
                publicDemoMode
                  ? "border-[#2239B8] bg-[#E8ECFF] text-[#2239B8]"
                  : "border-[#241B4B] bg-[#FFF4E6] text-[#241B4B]"
              }`}
            >
              {publicDemoMode ? "Demo: Public" : "Demo: Admin"}
            </button>
            <button
              type="button"
              onClick={() => setLivePoll((v) => !v)}
              className={`border-2 px-2.5 py-1 font-bold uppercase cursor-pointer ${
                livePoll
                  ? "border-[#006B4D] bg-[#00A878] text-[#FFFDF9]"
                  : "border-[#241B4B] bg-[#FFF4E6] text-[#241B4B]"
              }`}
            >
              {livePoll ? "Live 3s" : "Manual"}
            </button>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="border border-[#3B5BFF]/40 bg-[#E8ECFF] px-2 py-1 font-semibold text-[#2239B8] hover:bg-[#DCE3FF]"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="border border-[#C7BCEB] bg-[#FFFDF9] px-2 py-1 font-semibold text-[#241B4B] hover:bg-[#FFEAD2]"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="border border-[#C7BCEB] bg-[#FFFDF9] px-2 py-1 font-semibold text-[#241B4B] hover:bg-[#FFEAD2]"
            >
              JSONL
            </a>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-3 border-b-2 border-[#C7BCEB] bg-[#FFEAD2] px-5 py-3.5 md:grid-cols-12">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#5A5180]">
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
            <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#5A5180]">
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
              onClick={() =>
                void runAction(
                  "Seed Demo",
                  "/demo/seed",
                  "/demo/public-seed",
                  "POST"
                )
              }
              className={btnPrimary}
            >
              Seed Demo
            </button>
            <label className="flex items-center gap-1.5 border-2 border-[#C7BCEB] bg-[#FFFDF9] px-2.5 py-1.5 font-mono text-[11px] font-semibold">
              <span className="text-[#5A5180]">TTL(m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) =>
                  setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))
                }
                className="w-16 bg-transparent text-right text-[#241B4B] outline-none"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction("Prune", "/admin/prune", null, "POST", {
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
          <div className="flex items-center justify-between border-b-2 border-[#FF8A00] bg-[#FFF0D9] px-5 py-2.5 font-mono text-xs font-semibold text-[#8A4700]">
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

        <section className="grid grid-cols-2 gap-3 border-b-2 border-[#C7BCEB] bg-[#F3E8FF]/65 p-5 sm:grid-cols-4 lg:grid-cols-8">
          {kpis.map(([label, value, accent, tint]) => (
            <div
              key={label}
              className={`border-2 border-[#C7BCEB] ${tint} p-3.5 shadow-[3px_3px_0px_#DFD5F5]`}
            >
              <div className="flex items-center justify-between font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#5A5180]">
                <span>{label}</span>
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: accent }}
                />
              </div>
              <div className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-[#241B4B]">
                {value}
              </div>
            </div>
          ))}
        </section>

        <section className="grid grid-cols-1 border-b-2 border-[#C7BCEB] lg:grid-cols-12">
          <div className="border-b-2 border-[#C7BCEB] bg-[#FFFDF9] p-5 lg:col-span-7 lg:border-b-0 lg:border-r-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#241B4B]">
                Ingest Event
              </h2>
              <span className="border border-[#7C3AED]/30 bg-[#F3E8FF] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#5B21B6]">
                order.* → billing · iot.* → telemetry
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5180]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5180]">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className={fieldCls}
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs font-semibold text-[#241B4B]">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 accent-[#FF3B7F]"
                  />
                  simulate_failure
                </span>
              </label>
            </div>

            <label className="mt-3 block">
              <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5180]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5180]">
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
                <span className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-wider text-[#5A5180]">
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

          <div className="flex flex-col justify-between gap-5 bg-[#FFF9F2] p-5 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#241B4B]">
                  Routing Matrix
                </h2>
                <span className="font-mono text-[10px] font-semibold text-[#5A5180]">
                  depth {workerStatus?.queue_depth ?? 0} · max{" "}
                  {workerStatus?.max_retries ?? 3}x
                </span>
              </div>
              <div className="mt-3 overflow-x-auto border-2 border-[#C7BCEB] bg-[#FFFDF9]">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b-2 border-[#C7BCEB] bg-[#F3E8FF] text-left text-[10px] uppercase text-[#4B3F72]">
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
                        <td colSpan={5} className="px-3 py-3 text-[#7C72A3]">
                          No handlers active yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, b]) => (
                        <tr
                          key={handler}
                          className="border-b border-[#EAE3FA] hover:bg-[#FFF4E6]"
                        >
                          <td className="px-3 py-2 font-bold text-[#241B4B]">
                            {handler}
                          </td>
                          <td className="px-2.5 py-2 tabular-nums">{b.total}</td>
                          <td className="px-2.5 py-2 font-semibold tabular-nums text-[#006B4D]">
                            {b.processed}
                          </td>
                          <td className="px-2.5 py-2 font-semibold tabular-nums text-[#2239B8]">
                            {b.active}
                          </td>
                          <td className="px-2.5 py-2 font-semibold tabular-nums text-[#B5124D]">
                            {b.failed_dlq}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t-2 border-[#C7BCEB] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#B5124D]">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        "Replay All",
                        "/dlq/replay-all",
                        "/dlq/public-replay-all",
                        "POST"
                      )
                    }
                    className={btnInk}
                  >
                    Replay All
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction("Purge DLQ", "/dlq", null, "DELETE")
                    }
                    className={btnDanger}
                  >
                    Purge
                  </button>
                </div>
              </div>
              {dlq.length === 0 ? (
                <p className="mt-2 border border-dashed border-[#C7BCEB] bg-[#FFFDF9] px-3 py-2 font-mono text-xs text-[#6D6396]">
                  Queue clear.
                </p>
              ) : (
                <ul className="mt-2.5 divide-y divide-[#EAE3FA] border-2 border-[#FF3B7F]/40 bg-[#FFFDF9]">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs"
                    >
                      <span className="truncate text-[#241B4B]">
                        <strong>{item.event_id}</strong> ·{" "}
                        {item.error_message || "failed"}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            `Replay ${item.event_id}`,
                            `/dlq/${encodeURIComponent(item.event_id)}/replay`,
                            `/dlq/${encodeURIComponent(item.event_id)}/public-replay`,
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

        <section className="grid grid-cols-1 border-b-2 border-[#C7BCEB] lg:grid-cols-12">
          <div className="bg-[#FFFDF9] p-5 lg:col-span-8 lg:border-r-2 lg:border-[#C7BCEB]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#241B4B]">
                Event Ledger ({events.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="border-2 border-[#C7BCEB] bg-[#FFF4E6] px-2.5 py-1.5 font-mono text-xs text-[#241B4B]"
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
                  className="w-52 border-2 border-[#C7BCEB] bg-[#FFF4E6] px-2.5 py-1.5 font-mono text-xs text-[#241B4B]"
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

            <div className="mt-3 overflow-x-auto border-2 border-[#C7BCEB]">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b-2 border-[#C7BCEB] bg-[#F3E8FF] text-left text-[10px] uppercase text-[#4B3F72]">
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
                      <td colSpan={6} className="px-3 py-5 text-[#7C72A3]">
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
                          className={`border-b border-[#EAE3FA] transition cursor-pointer ${
                            activeRow
                              ? "bg-[#E8ECFF]"
                              : "hover:bg-[#FFF4E6]"
                          }`}
                        >
                          <td className="px-3 py-2 font-bold text-[#241B4B]">
                            {ev.event_id}
                            {ev.has_byok && (
                              <span className="ml-1.5 border border-[#FF8A00]/60 bg-[#FFF0D9] px-1 text-[9px] text-[#A85600]">
                                BYOK
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">{ev.event_type}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-block border px-1.5 py-0.5 text-[10px] font-bold uppercase ${statusPill(ev.status)}`}
                            >
                              {ev.status}
                            </span>
                          </td>
                          <td className="px-3 py-2">{ev.delivery_mode}</td>
                          <td className="px-3 py-2 tabular-nums">
                            {ev.attempts}
                          </td>
                          <td
                            className="px-3 py-2 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    `Requeue ${ev.event_id}`,
                                    `/events/${encodeURIComponent(ev.event_id)}/requeue`,
                                    `/events/${encodeURIComponent(ev.event_id)}/public-requeue`,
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
                                  void runAction(
                                    `Delete ${ev.event_id}`,
                                    `/events/${encodeURIComponent(ev.event_id)}`,
                                    null,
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

          <aside className="bg-[#FFEAD2]/70 p-5 lg:col-span-4">
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#241B4B]">
              Payload Inspector
            </h2>
            {!selectedEvent ? (
              <p className="mt-3 border border-dashed border-[#C7BCEB] bg-[#FFFDF9] p-4 font-mono text-xs text-[#6D6396]">
                Click any row in the ledger to inspect routing, delivery mode,
                and JSON payload.
              </p>
            ) : (
              <div className="mt-3 space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between border-b-2 border-[#C7BCEB] pb-2">
                  <span className="font-extrabold text-[#241B4B]">
                    {selectedEvent.event_id}
                  </span>
                  <span
                    className={`border px-1.5 py-0.5 text-[10px] font-bold uppercase ${statusPill(selectedEvent.status)}`}
                  >
                    {selectedEvent.status}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-2 border border-[#C7BCEB] bg-[#FFFDF9] p-3 text-[11px]">
                  <div>
                    <dt className="text-[#6D6396]">Type</dt>
                    <dd className="font-bold text-[#241B4B]">
                      {selectedEvent.event_type}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#6D6396]">Delivery</dt>
                    <dd className="font-bold text-[#5B21B6]">
                      {selectedEvent.delivery_mode}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[#6D6396]">Target URL</dt>
                    <dd className="truncate text-[#241B4B]">
                      {selectedEvent.target_url || "simulated"}
                    </dd>
                  </div>
                </dl>
                {selectedEvent.error_message && (
                  <div className="border-2 border-[#FF3B7F]/50 bg-[#FFE4EE] p-2.5 text-[11px] font-semibold text-[#B5124D]">
                    {selectedEvent.error_message}
                  </div>
                )}
                <pre className="max-h-64 overflow-auto border-2 border-[#7C3AED]/40 bg-[#231942] p-3 text-[11px] text-[#FCE7F3]">
                  {JSON.stringify(selectedEvent.payload, null, 2)}
                </pre>
              </div>
            )}
          </aside>
        </section>

        <section className="bg-[#FFF9F2] p-5">
          <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#241B4B]">
            Audit Trail ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-2 font-mono text-xs text-[#6D6396]">
              No audit records visible (provide X-Admin-Token in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto border-2 border-[#C7BCEB] bg-[#FFFDF9]">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b-2 border-[#C7BCEB] bg-[#F3E8FF] text-left text-[10px] uppercase text-[#4B3F72]">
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
                      className="border-b border-[#EAE3FA] hover:bg-[#FFF4E6]"
                    >
                      <td className="px-3 py-2 tabular-nums">{entry.id}</td>
                      <td className="px-3 py-2 font-bold text-[#241B4B]">
                        {entry.action}
                      </td>
                      <td className="px-3 py-2">{entry.actor_mode}</td>
                      <td className="px-3 py-2">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-[#6D6396]">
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