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

function statusStyle(status: string): {
  border: string;
  bg: string;
  text: string;
} {
  switch (status) {
    case "processed":
      return {
        border: "rgba(56, 178, 138, 0.55)",
        bg: "rgba(56, 178, 138, 0.14)",
        text: "#6EE7BE",
      };
    case "failed_dlq":
      return {
        border: "rgba(224, 90, 71, 0.6)",
        bg: "rgba(224, 90, 71, 0.16)",
        text: "#FF9B8C",
      };
    case "retrying":
      return {
        border: "rgba(227, 168, 75, 0.6)",
        bg: "rgba(227, 168, 75, 0.16)",
        text: "#F5CA7B",
      };
    default:
      return {
        border: "rgba(91, 155, 213, 0.55)",
        bg: "rgba(91, 155, 213, 0.15)",
        text: "#9CC7EE",
      };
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
  const [copiedId, setCopiedId] = useState("");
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

  async function copyPayload(record: EventRecord) {
    const text = JSON.stringify(record.payload, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(record.event_id);
      setTimeout(() => setCopiedId(""), 1600);
    } catch {
      setNotice("Clipboard write unavailable in this context");
    }
  }

  function exportUrl(format: "json" | "jsonl") {
    const params = new URLSearchParams({ format });
    if (statusFilter) params.set("status", statusFilter);
    return `${base}/events/export?${params.toString()}`;
  }

  const paletteStyle = {
    "--canvas": "#17211E",
    "--surface": "#212F2B",
    "--surface-alt": "#1B2724",
    "--well": "#111917",
    "--rule": "#364A43",
    "--rule-strong": "#536E64",
    "--ink": "#E6EFEA",
    "--muted": "#9BB0A8",
    "--copper": "#D97742",
    "--copper-deep": "#B65D2D",
    "--verdigris": "#38B28A",
    "--terracotta": "#E05A47",
    "--ochre": "#E3A84B",
    "--hydro": "#5B9BD5",
  } as React.CSSProperties;

  const fieldCls =
    "w-full rounded-sm border border-[var(--rule)] bg-[var(--well)] px-3 py-2 font-mono text-xs text-[var(--ink)] placeholder:text-[var(--muted)]/60 focus:border-[var(--copper)] focus:outline-none";

  const btnCopper =
    "rounded-sm border border-[var(--copper)] bg-[var(--copper)] px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#141A18] transition hover:bg-[#E58854] disabled:opacity-45 cursor-pointer";

  const btnSage =
    "rounded-sm border border-[var(--rule-strong)] bg-[var(--surface-alt)] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ink)] transition hover:border-[var(--verdigris)] hover:text-[#98F0D2] disabled:opacity-45 cursor-pointer";

  const btnClay =
    "rounded-sm border border-[var(--terracotta)]/70 bg-[rgba(224,90,71,0.12)] px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#FF9B8C] transition hover:bg-[var(--terracotta)] hover:text-[#141A18] disabled:opacity-45 cursor-pointer";

  const kpis: Array<[string, number | string, string, string]> = [
    ["Events", metrics?.total_events ?? 0, "var(--ink)", ""],
    ["Processed", metrics?.processed ?? 0, "var(--verdigris)", "processed"],
    ["Queued", metrics?.queued ?? 0, "var(--hydro)", "queued"],
    ["Retrying", metrics?.retrying ?? 0, "var(--ochre)", "retrying"],
    ["DLQ", metrics?.dlq_size ?? 0, "var(--terracotta)", "failed_dlq"],
    ["In Flight", workerStatus?.in_flight ?? 0, "#97B8A8", ""],
    ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "#E8C073", ""],
    ["Avg Try", metrics?.avg_attempts ?? 0, "#7FD4B8", ""],
  ];

  return (
    <div
      style={paletteStyle}
      className="min-h-screen bg-[var(--canvas)] text-[var(--ink)] selection:bg-[var(--copper)] selection:text-[#141A18]"
    >
      <div
        className="min-h-screen"
        style={{
          backgroundImage:
            "radial-gradient(circle at 12% 0%, rgba(56, 178, 138, 0.14), transparent 36%), radial-gradient(circle at 92% 8%, rgba(217, 119, 66, 0.13), transparent 34%)",
        }}
      >
        <div className="mx-auto max-w-[1400px] border-x border-[var(--rule)]">
          <header className="grid grid-cols-1 border-b border-[var(--rule-strong)] bg-[var(--surface)] lg:grid-cols-12">
            <div className="flex items-stretch lg:col-span-7">
              <div className="flex w-2.5 shrink-0 flex-col">
                <span className="flex-1 bg-[var(--copper)]" />
                <span className="flex-1 bg-[var(--verdigris)]" />
                <span className="flex-1 bg-[var(--ochre)]" />
              </div>
              <div className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10px] uppercase tracking-[0.22em] text-[var(--muted)]">
                  <span>FastAPI + Next.js</span>
                  <span aria-hidden="true">•</span>
                  <span>Botanical Nocturne</span>
                  <span aria-hidden="true">•</span>
                  <span>Synced {lastSyncedAt || "--:--:--"}</span>
                </div>
                <h1 className="mt-1 text-2xl font-bold tracking-[-0.025em] sm:text-[28px]">
                  Event Control Plane
                </h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule)] bg-[var(--surface-alt)] px-5 py-3 font-mono text-[11px] lg:col-span-5 lg:justify-end lg:border-t-0 lg:border-l">
              <span className="rounded-sm border border-[var(--rule-strong)] bg-[var(--well)] px-2.5 py-1 uppercase text-[#98F0D2]">
                {health?.mode ?? "offline"}
              </span>
              <span className="rounded-sm border border-[var(--rule)] bg-[var(--well)] px-2.5 py-1 uppercase text-[var(--muted)]">
                auth: {health?.auth_required ? "token" : "open"}
              </span>
              <button
                type="button"
                onClick={() => setLivePoll((v) => !v)}
                className="rounded-sm border px-2.5 py-1 uppercase transition cursor-pointer"
                style={{
                  borderColor: livePoll
                    ? "var(--verdigris)"
                    : "var(--rule-strong)",
                  backgroundColor: livePoll
                    ? "rgba(56, 178, 138, 0.2)"
                    : "var(--well)",
                  color: livePoll ? "#98F0D2" : "var(--ink)",
                }}
              >
                {livePoll ? "Live 3s" : "Manual"}
              </button>
              <a
                href={`${base}/metrics/prometheus`}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm border border-transparent px-2 py-1 text-[#F5CA7B] underline decoration-[var(--copper)] decoration-2 underline-offset-4 hover:border-[var(--rule)]"
              >
                Prom
              </a>
              <a
                href={exportUrl("json")}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm border border-transparent px-2 py-1 text-[var(--muted)] underline decoration-[var(--rule-strong)] underline-offset-4 hover:text-[var(--ink)]"
              >
                JSON
              </a>
              <a
                href={exportUrl("jsonl")}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm border border-transparent px-2 py-1 text-[var(--muted)] underline decoration-[var(--rule-strong)] underline-offset-4 hover:text-[var(--ink)]"
              >
                JSONL
              </a>
            </div>
          </header>

          <section className="grid grid-cols-1 gap-3 border-b border-[var(--rule)] bg-[var(--surface-alt)] px-5 py-3.5 md:grid-cols-12">
            <label className="md:col-span-4">
              <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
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
              <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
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
                className={btnSage}
              >
                Refresh
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAdminAction("Seed Demo", "/demo/seed", "POST")
                }
                className={btnCopper}
              >
                Seed Demo
              </button>
              <label className="flex items-center gap-1.5 rounded-sm border border-[var(--rule)] bg-[var(--well)] px-2.5 py-1.5 font-mono text-[11px]">
                <span className="text-[var(--muted)]">TTL(m)</span>
                <input
                  type="number"
                  min={1}
                  value={pruneMinutes}
                  onChange={(e) =>
                    setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))
                  }
                  className="w-16 bg-transparent text-right text-[var(--ink)] outline-none"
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
                className={btnClay}
              >
                Prune
              </button>
            </div>
          </section>

          {notice && (
            <div
              className="flex items-center justify-between border-b px-5 py-2 font-mono text-xs text-[#F5CA7B]"
              style={{
                borderColor: "rgba(227, 168, 75, 0.45)",
                backgroundColor: "rgba(227, 168, 75, 0.12)",
              }}
            >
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

          <section className="grid grid-cols-2 border-b border-[var(--rule-strong)] bg-[var(--surface)] sm:grid-cols-4 lg:grid-cols-8">
            {kpis.map(([label, value, color, filterValue], idx) => {
              const isFilterActive =
                filterValue !== "" && statusFilter === filterValue;
              return (
                <button
                  key={label}
                  type="button"
                  disabled={filterValue === ""}
                  onClick={() =>
                    setStatusFilter((prev) =>
                      prev === filterValue ? "" : filterValue
                    )
                  }
                  className={`px-4 py-3.5 text-left transition ${
                    idx > 0 ? "border-l border-[var(--rule)]" : ""
                  } ${
                    filterValue !== ""
                      ? "hover:bg-[var(--surface-alt)] cursor-pointer"
                      : "cursor-default"
                  }`}
                  style={{
                    backgroundColor: isFilterActive
                      ? "rgba(217, 119, 66, 0.14)"
                      : undefined,
                  }}
                >
                  <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span>{label}</span>
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--ink)]">
                    {value}
                  </div>
                </button>
              );
            })}
          </section>

          <div className="border-b border-[var(--rule)] bg-[var(--canvas)] p-5">
            <TelemetryGraphs events={events} routingSummary={routingSummary} />
          </div>

          <section className="grid grid-cols-1 border-b border-[var(--rule)] lg:grid-cols-12">
            <div className="border-b border-[var(--rule)] bg-[var(--surface)] p-5 lg:col-span-7 lg:border-b-0 lg:border-r">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#F5CA7B]">
                  Ingest Event
                </h2>
                <span className="font-mono text-[10px] text-[var(--muted)]">
                  order.* → billing_handler · iot.* → telemetry_handler
                </span>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label>
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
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
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                    event_type
                  </span>
                  <input
                    type="text"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value)}
                    className={fieldCls}
                  />
                </label>
                <label className="flex items-end pb-2 font-mono text-xs text-[var(--ink)]">
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={simulateFailure}
                      onChange={(e) => setSimulateFailure(e.target.checked)}
                      className="h-4 w-4 accent-[#E05A47]"
                    />
                    simulate_failure
                  </span>
                </label>
              </div>

              <label className="mt-3 block">
                <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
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
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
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
                  <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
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
                  className={btnCopper}
                >
                  Dispatch Event
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void sendEvent(eventId)}
                  className={btnSage}
                >
                  Test Duplicate
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-5 bg-[var(--surface-alt)] p-5 lg:col-span-5">
              <div>
                <div className="flex items-center justify-between">
                  <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#98F0D2]">
                    Routing Matrix
                  </h2>
                  <span className="font-mono text-[10px] text-[var(--muted)]">
                    depth {workerStatus?.queue_depth ?? 0} · max{" "}
                    {workerStatus?.max_retries ?? 3}x
                  </span>
                </div>
                <div className="mt-3 overflow-x-auto rounded-sm border border-[var(--rule)] bg-[var(--well)]">
                  <table className="w-full border-collapse font-mono text-xs">
                    <thead>
                      <tr className="border-b border-[var(--rule)] bg-[var(--surface)] text-left text-[10px] uppercase text-[var(--muted)]">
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
                          <td
                            colSpan={5}
                            className="px-3 py-3 text-[var(--muted)]"
                          >
                            No handlers active yet.
                          </td>
                        </tr>
                      ) : (
                        Object.entries(routingSummary).map(([handler, b]) => (
                          <tr
                            key={handler}
                            className="border-b border-[var(--rule)]/50"
                          >
                            <td className="px-3 py-2 font-semibold text-[var(--ink)]">
                              {handler}
                            </td>
                            <td className="px-2.5 py-2 tabular-nums">
                              {b.total}
                            </td>
                            <td className="px-2.5 py-2 tabular-nums text-[#6EE7BE]">
                              {b.processed}
                            </td>
                            <td className="px-2.5 py-2 tabular-nums text-[#9CC7EE]">
                              {b.active}
                            </td>
                            <td className="px-2.5 py-2 tabular-nums text-[#FF9B8C]">
                              {b.failed_dlq}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="border-t border-[var(--rule)] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#FF9B8C]">
                    Dead Letter Queue ({dlq.length})
                  </h2>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAdminAction(
                          "Replay All",
                          "/dlq/replay-all",
                          "POST"
                        )
                      }
                      className={btnSage}
                    >
                      Replay All
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAdminAction("Purge DLQ", "/dlq", "DELETE")
                      }
                      className={btnClay}
                    >
                      Purge
                    </button>
                  </div>
                </div>
                {dlq.length === 0 ? (
                  <p className="mt-2 font-mono text-xs text-[var(--muted)]">
                    Queue clear.
                  </p>
                ) : (
                  <ul className="mt-2.5 divide-y divide-[var(--rule)] rounded-sm border border-[var(--rule)] bg-[var(--well)]">
                    {dlq.map((item) => (
                      <li
                        key={item.event_id}
                        className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs"
                      >
                        <span className="truncate">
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
                          className={btnSage}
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

          <section className="grid grid-cols-1 border-b border-[var(--rule)] lg:grid-cols-12">
            <div className="bg-[var(--canvas)] p-5 lg:col-span-8 lg:border-r lg:border-[var(--rule)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em]">
                  Event Ledger ({events.length})
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className={fieldCls + " !w-auto"}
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
                    className={fieldCls + " !w-52"}
                  />
                  {(searchQuery || statusFilter) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setStatusFilter("");
                      }}
                      className={btnSage}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-3 overflow-x-auto rounded-sm border border-[var(--rule)] bg-[var(--well)]">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[var(--rule)] bg-[var(--surface)] text-left text-[10px] uppercase text-[var(--muted)]">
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
                        <td
                          colSpan={6}
                          className="px-3 py-5 text-[var(--muted)]"
                        >
                          No matching events.
                        </td>
                      </tr>
                    ) : (
                      events.map((ev) => {
                        const activeRow = selectedEvent?.event_id === ev.event_id;
                        const badge = statusStyle(ev.status);
                        return (
                          <tr
                            key={ev.event_id}
                            onClick={() => setSelectedEvent(ev)}
                            className="border-b border-[var(--rule)]/50 transition cursor-pointer hover:bg-[var(--surface-alt)]"
                            style={{
                              backgroundColor: activeRow
                                ? "rgba(217, 119, 66, 0.14)"
                                : undefined,
                            }}
                          >
                            <td className="px-3 py-2 font-semibold text-[var(--ink)]">
                              {ev.event_id}
                              {ev.has_byok && (
                                <span
                                  className="ml-1.5 rounded-sm border px-1 text-[9px] text-[#F5CA7B]"
                                  style={{
                                    borderColor: "rgba(227, 168, 75, 0.55)",
                                  }}
                                >
                                  BYOK
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">{ev.event_type}</td>
                            <td className="px-3 py-2">
                              <span
                                className="inline-block rounded-sm border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                                style={{
                                  borderColor: badge.border,
                                  backgroundColor: badge.bg,
                                  color: badge.text,
                                }}
                              >
                                {ev.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-[var(--muted)]">
                              {ev.delivery_mode}
                            </td>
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
                                    void runAdminAction(
                                      `Requeue ${ev.event_id}`,
                                      `/events/${encodeURIComponent(
                                        ev.event_id
                                      )}/requeue`,
                                      "POST",
                                      { simulate_failure: false }
                                    )
                                  }
                                  className={btnSage}
                                >
                                  Requeue
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runAdminAction(
                                      `Delete ${ev.event_id}`,
                                      `/events/${encodeURIComponent(
                                        ev.event_id
                                      )}`,
                                      "DELETE"
                                    )
                                  }
                                  className={btnClay}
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

            <aside className="bg-[var(--surface)] p-5 lg:col-span-4">
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#9CC7EE]">
                  Payload Inspector
                </h2>
                {selectedEvent && (
                  <button
                    type="button"
                    onClick={() => void copyPayload(selectedEvent)}
                    className={btnSage}
                  >
                    {copiedId === selectedEvent.event_id
                      ? "Copied"
                      : "Copy JSON"}
                  </button>
                )}
              </div>
              {!selectedEvent ? (
                <p className="mt-3 font-mono text-xs text-[var(--muted)]">
                  Click any row in the ledger to inspect routing, delivery mode,
                  and JSON payload.
                </p>
              ) : (
                <div className="mt-3 space-y-3 font-mono text-xs">
                  <div className="flex items-center justify-between border-b border-[var(--rule)] pb-2">
                    <span className="font-bold text-[var(--ink)]">
                      {selectedEvent.event_id}
                    </span>
                    <span
                      className="rounded-sm border px-1.5 py-0.5 text-[10px] uppercase"
                      style={{
                        borderColor: statusStyle(selectedEvent.status).border,
                        backgroundColor: statusStyle(selectedEvent.status).bg,
                        color: statusStyle(selectedEvent.status).text,
                      }}
                    >
                      {selectedEvent.status}
                    </span>
                  </div>
                  <dl className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <dt className="text-[var(--muted)]">Type</dt>
                      <dd className="font-medium">{selectedEvent.event_type}</dd>
                    </div>
                    <div>
                      <dt className="text-[var(--muted)]">Delivery</dt>
                      <dd className="font-medium">
                        {selectedEvent.delivery_mode}
                      </dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-[var(--muted)]">Target URL</dt>
                      <dd className="truncate text-[#F5CA7B]">
                        {selectedEvent.target_url || "simulated"}
                      </dd>
                    </div>
                  </dl>
                  {selectedEvent.error_message && (
                    <div
                      className="rounded-sm border p-2 text-[11px] text-[#FF9B8C]"
                      style={{
                        borderColor: "rgba(224, 90, 71, 0.55)",
                        backgroundColor: "rgba(224, 90, 71, 0.14)",
                      }}
                    >
                      {selectedEvent.error_message}
                    </div>
                  )}
                  <pre className="max-h-64 overflow-auto rounded-sm border border-[var(--rule)] bg-[var(--well)] p-3 text-[11px] text-[#98F0D2]">
                    {JSON.stringify(selectedEvent.payload, null, 2)}
                  </pre>
                </div>
              )}
            </aside>
          </section>

          <section className="bg-[var(--surface-alt)] p-5">
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[var(--muted)]">
              Audit Trail ({audit.length})
            </h2>
            {audit.length === 0 ? (
              <p className="mt-2 font-mono text-xs text-[var(--muted)]">
                No audit records visible (provide X-Admin-Token in internal
                mode).
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-sm border border-[var(--rule)] bg-[var(--well)]">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[var(--rule)] bg-[var(--surface)] text-left text-[10px] uppercase text-[var(--muted)]">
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
                        className="border-b border-[var(--rule)]/50"
                      >
                        <td className="px-3 py-2 tabular-nums">{entry.id}</td>
                        <td className="px-3 py-2 font-semibold text-[#F5CA7B]">
                          {entry.action}
                        </td>
                        <td className="px-3 py-2">{entry.actor_mode}</td>
                        <td className="px-3 py-2">{entry.target_id || "-"}</td>
                        <td className="px-3 py-2">{entry.detail || "-"}</td>
                        <td className="px-3 py-2 text-[var(--muted)]">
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
    </div>
  );
}