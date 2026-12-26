"use client";

import { useCallback, useEffect, useState } from "react";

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

function statusTone(status: string): string {
  switch (status) {
    case "processed":
      return "border-[#15803d] bg-[#15803d]/10 text-[#15803d]";
    case "failed_dlq":
      return "border-[#c93b2b] bg-[#c93b2b]/10 text-[#c93b2b]";
    case "retrying":
      return "border-[#c2820a] bg-[#c2820a]/10 text-[#c2820a]";
    default:
      return "border-[#1d4ed8] bg-[#1d4ed8]/10 text-[#1d4ed8]";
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
  const [routingSummary, setRoutingSummary] = useState<Record<string, RoutingBucket>>({});
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [dlq, setDlq] = useState<EventRecord[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [notice, setNotice] = useState("");

  const base = apiUrl.replace(/\/+$/, "");

  const adminHeaders = useCallback((): HeadersInit => {
    const token = adminToken.trim();
    return token ? { "X-Admin-Token": token } : {};
  }, [adminToken]);

  const loadAudit = useCallback(
    async (headers: HeadersInit) => {
      try {
        const res = await fetch(`${base}/audit?limit=25`, { headers });
        if (res.ok) {
          setAudit(await res.json());
        } else {
          setAudit([]);
        }
      } catch {
        setAudit([]);
      }
    },
    [base]
  );

  const refresh = useCallback(async () => {
    try {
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
        setNotice("Backend returned an error");
        return;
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
      await loadAudit(adminHeaders());
      setNotice("");
    } catch {
      setNotice("Backend unreachable");
    }
  }, [adminHeaders, base, loadAudit, searchQuery, statusFilter]);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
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
        if (!active) return;
        if (!hRes.ok || !mRes.ok || !wRes.ok || !rRes.ok || !eRes.ok || !dRes.ok) {
          setNotice("Backend returned an error");
          return;
        }
        const [hData, mData, wData, rData, eData, dData] = await Promise.all([
          hRes.json(),
          mRes.json(),
          wRes.json(),
          rRes.json(),
          eRes.json(),
          dRes.json(),
        ]);
        if (!active) return;
        setHealth(hData);
        setMetrics(mData);
        setWorkerStatus(wData);
        setRoutingSummary(rData);
        setEvents(eData);
        setDlq(dData);
        await loadAudit(adminHeaders());
        setNotice("");
      } catch {
        if (active) {
          setNotice("Backend unreachable");
        }
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [adminHeaders, base, loadAudit, searchQuery, statusFilter]);

  async function sendEvent(forceId?: string) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(payloadText || "{}");
    } catch {
      setNotice("Invalid JSON payload");
      return;
    }

    try {
      const res = await fetch(`${base}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: (forceId || eventId).trim(),
          event_type: eventType.trim() || "order.created",
          payload: parsed,
          simulate_failure: simulateFailure,
          target_url: targetUrl.trim() || null,
          api_key: apiKey.trim() || null,
        }),
      });
      if (!res.ok) {
        setNotice(`POST /events failed (${res.status})`);
        return;
      }
      const data = await res.json();
      setNotice(`POST /events -> ${data.status}`);
      setTimeout(() => void refresh(), 400);
      setTimeout(() => void refresh(), 1400);
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function seedDemo() {
    try {
      const res = await fetch(`${base}/demo/seed`, {
        method: "POST",
        headers: adminHeaders(),
      });
      if (!res.ok) {
        setNotice(`Demo seed failed (${res.status})`);
        return;
      }
      const data = await res.json();
      setNotice(`Demo seeded (dup: ${data.duplicate_demo})`);
      setTimeout(() => void refresh(), 400);
      setTimeout(() => void refresh(), 1500);
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function replayItem(id: string) {
    try {
      const res = await fetch(`${base}/dlq/${encodeURIComponent(id)}/replay`, {
        method: "POST",
        headers: adminHeaders(),
      });
      setNotice(res.ok ? `Requeued ${id}` : `Replay failed for ${id} (${res.status})`);
      setTimeout(() => void refresh(), 700);
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function replayAllDlq() {
    try {
      const res = await fetch(`${base}/dlq/replay-all`, {
        method: "POST",
        headers: adminHeaders(),
      });
      if (!res.ok) {
        setNotice(`Replay all failed (${res.status})`);
        return;
      }
      const data = await res.json();
      setNotice(`Requeued ${data.replayed_count} DLQ items`);
      setTimeout(() => void refresh(), 700);
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function clearDlq() {
    try {
      const res = await fetch(`${base}/dlq`, {
        method: "DELETE",
        headers: adminHeaders(),
      });
      if (!res.ok) {
        setNotice(`Purge DLQ failed (${res.status})`);
        return;
      }
      const data = await res.json();
      setNotice(`Cleared ${data.removed_count} DLQ items`);
      void refresh();
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function requeueEventRow(id: string) {
    try {
      const res = await fetch(`${base}/events/${encodeURIComponent(id)}/requeue`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...adminHeaders() },
        body: JSON.stringify({ simulate_failure: false }),
      });
      setNotice(res.ok ? `Requeued ${id}` : `Requeue failed for ${id} (${res.status})`);
      setTimeout(() => void refresh(), 700);
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function deleteEventRow(id: string) {
    try {
      const res = await fetch(`${base}/events/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: adminHeaders(),
      });
      setNotice(res.ok ? `Deleted ${id}` : `Delete failed for ${id} (${res.status})`);
      void refresh();
    } catch {
      setNotice("Backend unreachable");
    }
  }

  async function pruneEvents() {
    try {
      const res = await fetch(`${base}/admin/prune`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...adminHeaders() },
        body: JSON.stringify({ older_than_minutes: Math.max(1, pruneMinutes) }),
      });
      if (!res.ok) {
        setNotice(`Prune failed (${res.status})`);
        return;
      }
      const data = await res.json();
      setNotice(`Pruned ${data.removed_count} events`);
      void refresh();
    } catch {
      setNotice("Backend unreachable");
    }
  }

  function exportUrl(format: "json" | "jsonl") {
    const params = new URLSearchParams({ format });
    if (statusFilter) params.set("status", statusFilter);
    return `${base}/events/export?${params.toString()}`;
  }

  const inputClass =
    "w-full border border-neutral-400 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 outline-none focus:border-[#1d4ed8] dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100";
  const btnPrimary =
    "border border-[#1d4ed8] bg-[#1d4ed8] px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-white hover:bg-[#1e40af] cursor-pointer";
  const btnNeutral =
    "border border-neutral-900 bg-transparent px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-900 hover:bg-neutral-900 hover:text-white dark:border-neutral-300 dark:text-neutral-100 dark:hover:bg-neutral-100 dark:hover:text-neutral-950 cursor-pointer";
  const btnDanger =
    "border border-[#c93b2b] bg-transparent px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#c93b2b] hover:bg-[#c93b2b] hover:text-white cursor-pointer";

  return (
    <main className="min-h-screen bg-[#f4f2ec] text-neutral-950 dark:bg-[#0e0f11] dark:text-neutral-100">
      <div className="mx-auto max-w-[1380px] border-x-2 border-neutral-950 dark:border-neutral-700">
        <header className="grid grid-cols-1 border-b-2 border-neutral-950 lg:grid-cols-12 dark:border-neutral-700">
          <div className="flex items-stretch lg:col-span-8">
            <div className="w-4 shrink-0 bg-[#c93b2b]" />
            <div className="w-2 shrink-0 bg-[#1d4ed8]" />
            <div className="w-2 shrink-0 bg-[#c2820a]" />
            <div className="px-5 py-4">
              <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-neutral-600 dark:text-neutral-400">
                Control Plane // FastAPI + Next.js
              </p>
              <h1 className="mt-1 text-2xl font-bold tracking-tight uppercase">
                Serverless Event Processing System
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-neutral-950 px-5 py-3 font-mono text-xs lg:col-span-4 lg:justify-end lg:border-t-0 lg:border-l-2 dark:border-neutral-700">
            <span className="border border-neutral-950 px-2 py-0.5 uppercase dark:border-neutral-500">
              Mode: {health?.mode ?? "unknown"}
            </span>
            <span className="border border-neutral-950 px-2 py-0.5 uppercase dark:border-neutral-500">
              Auth: {health?.auth_required ? "required" : "open"}
            </span>
            <a
              href={`${base}/metrics/prometheus`}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-[#1d4ed8] underline-offset-4"
            >
              Prom
            </a>
            <a
              href={exportUrl("json")}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-neutral-500 underline-offset-4"
            >
              JSON
            </a>
            <a
              href={exportUrl("jsonl")}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-neutral-500 underline-offset-4"
            >
              JSONL
            </a>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-3 border-b-2 border-neutral-950 bg-neutral-100 px-5 py-3 md:grid-cols-12 dark:border-neutral-700 dark:bg-neutral-900">
          <label className="md:col-span-4">
            <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-neutral-600 dark:text-neutral-400">
              Backend URL
            </span>
            <input
              type="text"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              className={inputClass}
            />
          </label>
          <label className="md:col-span-3">
            <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-neutral-600 dark:text-neutral-400">
              Admin Token
            </span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="internal mode only"
              className={inputClass}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2 md:col-span-5">
            <button type="button" onClick={() => void refresh()} className={btnNeutral}>
              Refresh
            </button>
            <button type="button" onClick={() => void seedDemo()} className={btnPrimary}>
              Seed Demo
            </button>
            <label className="flex items-center gap-1.5 font-mono text-[11px] uppercase">
              <span>Prune (m)</span>
              <input
                type="number"
                min={1}
                value={pruneMinutes}
                onChange={(e) => setPruneMinutes(Number(e.target.value) || 1440)}
                className="w-20 border border-neutral-400 bg-white px-2 py-1 font-mono text-xs text-neutral-950 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              />
            </label>
            <button type="button" onClick={() => void pruneEvents()} className={btnDanger}>
              Prune
            </button>
          </div>
        </section>

        {notice && (
          <div className="border-b-2 border-[#c2820a] bg-[#c2820a]/15 px-5 py-2 font-mono text-xs font-semibold text-neutral-950 dark:text-amber-200">
            {notice}
          </div>
        )}

        <section className="grid grid-cols-2 border-b-2 border-neutral-950 sm:grid-cols-4 lg:grid-cols-8 dark:border-neutral-700">
          {[
            ["Total", metrics?.total_events ?? 0, "border-neutral-950"],
            ["Processed", metrics?.processed ?? 0, "border-[#15803d]"],
            ["Queued", metrics?.queued ?? 0, "border-[#1d4ed8]"],
            ["Retrying", metrics?.retrying ?? 0, "border-[#c2820a]"],
            ["DLQ", metrics?.dlq_size ?? 0, "border-[#c93b2b]"],
            ["In Flight", workerStatus?.in_flight ?? 0, "border-[#1d4ed8]"],
            ["BYOK Keys", workerStatus?.pending_byok_secrets ?? 0, "border-[#c2820a]"],
            ["Avg Try", metrics?.avg_attempts ?? 0, "border-neutral-950"],
          ].map(([label, val, accent], idx) => (
            <div
              key={String(label)}
              className={`border-t-4 ${String(accent)} px-4 py-3 ${
                idx > 0 ? "border-l border-neutral-300 dark:border-neutral-800" : ""
              }`}
            >
              <div className="font-mono text-[10px] uppercase tracking-widest text-neutral-500 dark:text-neutral-400">
                {label}
              </div>
              <div className="mt-1 font-mono text-xl font-bold">{val}</div>
            </div>
          ))}
        </section>

        <section className="grid grid-cols-1 border-b-2 border-neutral-950 lg:grid-cols-12 dark:border-neutral-700">
          <div className="border-b-2 border-neutral-950 p-5 lg:col-span-7 lg:border-b-0 lg:border-r-2 dark:border-neutral-700">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.16em]">
              Ingest Event
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className="mb-1 block font-mono text-[10px] uppercase text-neutral-500">
                  event_id
                </span>
                <input
                  type="text"
                  value={eventId}
                  onChange={(e) => setEventId(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[10px] uppercase text-neutral-500">
                  event_type
                </span>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="flex items-end pb-2 font-mono text-xs">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simulateFailure}
                    onChange={(e) => setSimulateFailure(e.target.checked)}
                    className="h-4 w-4 accent-[#c93b2b]"
                  />
                  simulate_failure
                </span>
              </label>
            </div>
            <div className="mt-3">
              <span className="mb-1 block font-mono text-[10px] uppercase text-neutral-500">
                payload (JSON)
              </span>
              <textarea
                rows={3}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className={inputClass}
              />
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label>
                <span className="mb-1 block font-mono text-[10px] uppercase text-neutral-500">
                  BYOK target_url
                </span>
                <input
                  type="text"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://example.com/webhooks/events"
                  className={inputClass}
                />
              </label>
              <label>
                <span className="mb-1 block font-mono text-[10px] uppercase text-neutral-500">
                  BYOK api_key
                </span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className={inputClass}
                />
              </label>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void sendEvent()} className={btnPrimary}>
                Send Event
              </button>
              <button type="button" onClick={() => void sendEvent(eventId)} className={btnNeutral}>
                Send Duplicate
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between p-5 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-xs font-bold uppercase tracking-[0.16em]">
                  Routing Summary
                </h2>
                <span className="font-mono text-[11px] text-neutral-500">
                  queue: {workerStatus?.queue_depth ?? 0}
                  <span className="mx-1.5 text-neutral-400" aria-hidden="true">
                    /
                  </span>
                  retries: {workerStatus?.max_retries ?? 3}
                </span>
              </div>
              <div className="mt-3 overflow-x-auto border border-neutral-300 dark:border-neutral-800">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-neutral-300 bg-neutral-200/70 text-left dark:border-neutral-800 dark:bg-neutral-900">
                      <th className="px-2.5 py-1.5">Handler</th>
                      <th className="px-2.5 py-1.5">Total</th>
                      <th className="px-2.5 py-1.5">OK</th>
                      <th className="px-2.5 py-1.5">Active</th>
                      <th className="px-2.5 py-1.5">DLQ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(routingSummary).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-2.5 py-3 text-neutral-500">
                          No routed events yet.
                        </td>
                      </tr>
                    ) : (
                      Object.entries(routingSummary).map(([handler, bucket]) => (
                        <tr key={handler} className="border-b border-neutral-200 dark:border-neutral-800">
                          <td className="px-2.5 py-1.5 font-semibold">{handler}</td>
                          <td className="px-2.5 py-1.5">{bucket.total}</td>
                          <td className="px-2.5 py-1.5 text-[#15803d]">{bucket.processed}</td>
                          <td className="px-2.5 py-1.5 text-[#1d4ed8]">{bucket.active}</td>
                          <td className="px-2.5 py-1.5 text-[#c93b2b]">{bucket.failed_dlq}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="mt-5 border-t border-neutral-300 pt-4 dark:border-neutral-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-mono text-xs font-bold uppercase tracking-[0.16em] text-[#c93b2b]">
                  Dead Letter Queue ({dlq.length})
                </h2>
                <div className="flex gap-2">
                  <button type="button" onClick={() => void replayAllDlq()} className={btnNeutral}>
                    Replay All
                  </button>
                  <button type="button" onClick={() => void clearDlq()} className={btnDanger}>
                    Purge
                  </button>
                </div>
              </div>
              {dlq.length === 0 ? (
                <p className="mt-2 font-mono text-xs text-neutral-500">No failed events in DLQ.</p>
              ) : (
                <ul className="mt-2 divide-y divide-neutral-200 border border-neutral-300 dark:divide-neutral-800 dark:border-neutral-800">
                  {dlq.map((item) => (
                    <li
                      key={item.event_id}
                      className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs"
                    >
                      <span className="truncate">
                        <strong>{item.event_id}</strong> — {item.error_message || "failed"}
                      </span>
                      <button
                        type="button"
                        onClick={() => void replayItem(item.event_id)}
                        className={btnNeutral}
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

        <section className="border-b-2 border-neutral-950 p-5 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.16em]">
              Events ({events.length})
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="border border-neutral-400 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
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
                className="w-56 border border-neutral-400 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery("")} className={btnNeutral}>
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 overflow-x-auto border border-neutral-300 dark:border-neutral-800">
            <table className="w-full border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-neutral-300 bg-neutral-200/70 text-left dark:border-neutral-800 dark:bg-neutral-900">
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
                    <td colSpan={7} className="px-3 py-4 text-neutral-500">
                      No matching events.
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr
                      key={ev.event_id}
                      className="border-b border-neutral-200 hover:bg-neutral-100 dark:border-neutral-800 dark:hover:bg-neutral-900/60"
                    >
                      <td className="px-3 py-2 font-semibold">{ev.event_id}</td>
                      <td className="px-3 py-2">{ev.event_type}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusTone(ev.status)}`}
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
                            onClick={() => void requeueEventRow(ev.event_id)}
                            className={btnNeutral}
                          >
                            Requeue
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteEventRow(ev.event_id)}
                            className={btnDanger}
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

        <section className="p-5">
          <h2 className="font-mono text-xs font-bold uppercase tracking-[0.16em]">
            Audit Log ({audit.length})
          </h2>
          {audit.length === 0 ? (
            <p className="mt-2 font-mono text-xs text-neutral-500">
              No audit records visible (requires admin access in internal mode).
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto border border-neutral-300 dark:border-neutral-800">
              <table className="w-full border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-neutral-300 bg-neutral-200/70 text-left dark:border-neutral-800 dark:bg-neutral-900">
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
                    <tr key={entry.id} className="border-b border-neutral-200 dark:border-neutral-800">
                      <td className="px-3 py-2">{entry.id}</td>
                      <td className="px-3 py-2 font-semibold">{entry.action}</td>
                      <td className="px-3 py-2">{entry.actor_mode}</td>
                      <td className="px-3 py-2">{entry.target_id || "-"}</td>
                      <td className="px-3 py-2">{entry.detail || "-"}</td>
                      <td className="px-3 py-2 text-neutral-500">{entry.created_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}