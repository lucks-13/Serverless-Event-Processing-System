"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type EventRecord = {
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  has_byok: boolean;
  delivery_mode: string;
  target_url?: string | null;
  error_message?: string | null;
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

function badgeClass(status: string): string {
  switch (status) {
    case "processed":
      return "border-emerald-700/60 bg-emerald-500/15 text-emerald-300";
    case "failed_dlq":
      return "border-rose-700/60 bg-rose-500/15 text-rose-300";
    case "retrying":
      return "border-amber-700/60 bg-amber-500/15 text-amber-300";
    default:
      return "border-sky-700/60 bg-sky-500/15 text-sky-300";
  }
}

export default function DashboardPage() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API);
  const [adminToken, setAdminToken] = useState("");
  const [eventId, setEventId] = useState("evt-100");
  const [eventType, setEventType] = useState("order.created");
  const [payloadText, setPayloadText] = useState('{"amount": 49}');
  const [targetUrl, setTargetUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [pruneMinutes, setPruneMinutes] = useState(1440);

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null);
  const [routingSummary, setRoutingSummary] = useState<
    Record<string, RoutingBucket>
  >({});
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [dlq, setDlq] = useState<EventRecord[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [notice, setNotice] = useState("");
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

    try {
      const aRes = await fetch(`${base}/audit?limit=25`, {
        headers: adminHeaders(),
      });
      setAudit(aRes.ok ? await aRes.json() : []);
    } catch {
      setAudit([]);
    }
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

  function scheduleRefresh() {
    setTimeout(() => void refresh(), 400);
    setTimeout(() => void refresh(), 1500);
  }

  async function sendEvent() {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(payloadText || "{}");
    } catch {
      setNotice("Invalid JSON payload");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`${base}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: eventId.trim(),
          event_type: eventType.trim() || "order.created",
          payload: parsed,
          simulate_failure: simulateFailure,
          target_url: targetUrl.trim() || null,
          api_key: apiKey.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(`POST /events failed (${res.status})`);
        return;
      }
      setNotice(`POST /events -> ${data.status ?? "queued"}`);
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
        setNotice(`Demo seeded (dup: ${data.duplicate_demo ?? "n/a"})`);
      } else if (label === "Prune") {
        setNotice(`Pruned ${data.removed_count ?? 0} events`);
      } else if (label === "Replay All") {
        setNotice(`Requeued ${data.replayed_count ?? 0} DLQ items`);
      } else if (label === "Purge DLQ") {
        setNotice(`Cleared ${data.removed_count ?? 0} DLQ items`);
      } else {
        setNotice(`${label} -> ${data.status ?? "ok"}`);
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

  const statCards: Array<[string, number | string, string]> = [
    ["Total", metrics?.total_events ?? 0, "bg-zinc-400"],
    ["Processed", metrics?.processed ?? 0, "bg-emerald-500"],
    ["Queued", metrics?.queued ?? 0, "bg-sky-500"],
    ["Retrying", metrics?.retrying ?? 0, "bg-amber-500"],
    ["DLQ", metrics?.dlq_size ?? 0, "bg-rose-500"],
    ["In Flight", workerStatus?.in_flight ?? 0, "bg-indigo-500"],
    ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "bg-yellow-500"],
    ["Avg Try", metrics?.avg_attempts ?? 0, "bg-zinc-200"],
  ];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {/* Header */}
        <header className="flex flex-col gap-4 rounded-xl border border-zinc-800 bg-zinc-900/80 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-zinc-400">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-rose-500" />
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-sky-500" />
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-500" />
              <span>Control Plane</span>
            </div>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">
              Serverless Event Processing System
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1">
              mode: {health?.mode ?? "unknown"}
            </span>
            <span className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1">
              auth: {health?.auth_required ? "required" : "open"}
            </span>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-zinc-700 px-2.5 py-1 text-sky-300 hover:bg-zinc-800"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-zinc-700 px-2.5 py-1 hover:bg-zinc-800"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-zinc-700 px-2.5 py-1 hover:bg-zinc-800"
            >
              JSONL
            </a>
          </div>
        </header>

        {/* Connection & Admin Controls */}
        <section className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 md:grid-cols-12">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[11px] uppercase text-zinc-400">
              Backend URL
            </span>
            <input
              type="text"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            />
          </label>
          <label className="md:col-span-3">
            <span className="mb-1 block font-mono text-[11px] uppercase text-zinc-400">
              Admin Token
            </span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="internal mode only"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
            />
          </label>
          <div className="flex flex-wrap items-end gap-2 md:col-span-5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void refresh()}
              className="rounded-lg border border-zinc-600 px-3 py-2 font-mono text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
            >
              Refresh
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAdminAction("Seed Demo", "/demo/seed", "POST")
              }
              className="rounded-lg bg-sky-600 px-3.5 py-2 font-mono text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Seed Demo
            </button>
            <label className="flex items-center gap-1.5 font-mono text-xs text-zinc-300">
              <span>Prune (m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) =>
                  setPruneMinutes(Math.max(1, Number(e.target.value) || 1440))
                }
                className="w-20 rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-100"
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
              className="rounded-lg border border-rose-700/70 bg-rose-950/50 px-3 py-2 font-mono text-xs font-medium text-rose-200 hover:bg-rose-900/60 disabled:opacity-50"
            >
              Prune
            </button>
          </div>
        </section>

        {notice && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 font-mono text-xs text-amber-200">
            {notice}
          </div>
        )}

        {/* Metrics Strip */}
        <section className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {statCards.map(([label, value, dot]) => (
            <div
              key={label}
              className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5"
            >
              <div className="flex items-center justify-between font-mono text-[11px] uppercase text-zinc-400">
                <span>{label}</span>
                <span className={`h-2 w-2 rounded-full ${dot}`} />
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold">
                {value}
              </div>
            </div>
          ))}
        </section>

        {/* Ingest + Routing/DLQ */}
        <section className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-7">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Ingest Event
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[11px] text-zinc-400">
                  event_id
                </span>
                <input
                  type="text"
                  value={eventId}
                  onChange={(e) => setEventId(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs"
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[11px] text-zinc-400">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs"
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs text-zinc-300">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 rounded accent-rose-500"
                  />
                  simulate_failure
                </span>
              </label>
            </div>

            <label className="mt-3 block">
              <span className="mb-1 block font-mono text-[11px] text-zinc-400">
                payload (JSON)
              </span>
              <textarea
                rows={3}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs"
              />
            </label>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label>
                <span className="mb-1 block font-mono text-[11px] text-zinc-400">
                  BYOK target_url
                </span>
                <input
                  type="text"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://example.com/webhooks/events"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs"
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[11px] text-zinc-400">
                  BYOK api_key
                </span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs"
                />
              </label>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendEvent()}
                className="rounded-lg bg-sky-600 px-4 py-2 font-mono text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Send Event
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendEvent()}
                className="rounded-lg border border-zinc-600 px-4 py-2 font-mono text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
              >
                Send Duplicate
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  Routing Summary
                </h2>
                <span className="font-mono text-[11px] text-zinc-400">
                  queue: {workerStatus?.queue_depth ?? 0} / retries:{" "}
                  {workerStatus?.max_retries ?? 3}
                </span>
              </div>
              <div className="mt-3 overflow-x-auto rounded-lg border border-zinc-800">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-950/80 text-left text-zinc-400">
                      <th className="px-3 py-2">Handler</th>
                      <th className="px-3 py-2">Total</th>
                      <th className="px-3 py-2">OK</th>
                      <th className="px-3 py-2">Active</th>
                      <th className="px-3 py-2">DLQ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.keys(routingSummary).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-3 text-zinc-500">
                          No routed events yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, bucket]) => (
                        <tr key={handler} className="border-b border-zinc-800/70">
                          <td className="px-3 py-2 font-medium">{handler}</td>
                          <td className="px-3 py-2">{bucket.total}</td>
                          <td className="px-3 py-2 text-emerald-400">
                            {bucket.processed}
                          </td>
                          <td className="px-3 py-2 text-sky-400">
                            {bucket.active}
                          </td>
                          <td className="px-3 py-2 text-rose-400">
                            {bucket.failed_dlq}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-rose-400">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAdminAction("Replay All", "/dlq/replay-all", "POST")
                    }
                    className="rounded-md border border-zinc-600 px-2.5 py-1 font-mono text-xs hover:bg-zinc-800 disabled:opacity-50"
                  >
                    Replay All
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAdminAction("Purge DLQ", "/dlq", "DELETE")
                    }
                    className="rounded-md border border-rose-700/70 px-2.5 py-1 font-mono text-xs text-rose-300 hover:bg-rose-950 disabled:opacity-50"
                  >
                    Purge
                  </button>
                </div>
              </div>
              {dlq.length === 0 ? (
                <p className="mt-2 font-mono text-xs text-zinc-500">
                  No failed events in DLQ.
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-zinc-800 rounded-lg border border-zinc-800">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs"
                    >
                      <span className="truncate">
                        <strong>{item.event_id}</strong> —{" "}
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
                        className="rounded border border-zinc-600 px-2 py-1 text-[11px] hover:bg-zinc-800 disabled:opacity-50"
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

        {/* Events Table */}
        <section className="mt-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Events ({events.length})
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs"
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
                placeholder="Search id, type, payload..."
                className="w-56 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="rounded-lg border border-zinc-600 px-3 py-1.5 font-mono text-xs hover:bg-zinc-800"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 overflow-x-auto rounded-lg border border-zinc-800">
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-zinc-800 bg-zinc-950/80 text-left text-zinc-400">
                  <th className="px-3 py-2">ID</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Mode</th>
                  <th className="px-3 py-2">BYOK</th>
                  <th className="px-3 py-2">Attempts</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-4 text-zinc-500">
                      No matching events.
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr
                      key={ev.event_id}
                      className="border-b border-zinc-800/70 hover:bg-zinc-800/40"
                    >
                      <td className="px-3 py-2 font-medium">{ev.event_id}</td>
                      <td className="px-3 py-2">{ev.event_type}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${badgeClass(ev.status)}`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-3 py-2">{ev.delivery_mode}</td>
                      <td className="px-3 py-2">{ev.has_byok ? "yes" : "no"}</td>
                      <td className="px-3 py-2">{ev.attempts}</td>
                      <td className="px-3 py-2 text-right">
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
                            className="rounded border border-zinc-600 px-2.5 py-1 text-[11px] hover:bg-zinc-800 disabled:opacity-50"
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
                            className="rounded border border-rose-700/70 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-950 disabled:opacity-50"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Audit Log */}
        <section className="mt-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Audit Log ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-2 font-mono text-xs text-zinc-500">
              No audit records visible (requires admin access in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-lg border border-zinc-800">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 bg-zinc-950/80 text-left text-zinc-400">
                    <th className="px-3 py-2">ID</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Mode</th>
                    <th className="px-3 py-2">Target</th>
                    <th className="px-3 py-2">Detail</th>
                    <th className="px-3 py-2">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((entry) => (
                    <tr key={entry.id} className="border-b border-zinc-800/70">
                      <td className="px-3 py-2">{entry.id}</td>
                      <td className="px-3 py-2 font-medium">{entry.action}</td>
                      <td className="px-3 py-2">{entry.actor_mode}</td>
                      <td className="px-3 py-2">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-zinc-400">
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