"use client";

import { handler } from "next/dist/build/templates/app-route";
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

  return (
    <main>
      <h1>Serverless Event Processing System</h1>
      <p>
        Mode: <strong>{health?.mode ?? "unknown"}</strong> | Auth required:{" "} <strong>{health?.auth_required ? "yes" : "no"}</strong> |{" "}
        <a href={`${base}/metrics/prometheus`} target="_blank" rel="noreferrer">Prometheus metrics</a> |{" "}
        <a href={exportUrl("json")} target="_blank" rel="noreferrer">Export JSON</a> |{" "}
        <a href={exportUrl("jsonl")} target="_blank" rel="noreferrer">Export JSONL</a>
      </p>
      <div>
        <label>
          Backend URL :{" "}
          <input type = "text" value = {apiUrl} onChange = {(e) => setApiUrl(e.target.value)} />
        </label>{" "}
        <label>
          Admin Token :{" "}
          <input type = "password" value = {adminToken} onChange = {(e) => setAdminToken(e.target.value)} placeholder = "internal mode only" />
        </label>{" "}
        <button type = "button" onClick = {() => void refresh()}>Refresh</button>{" "}
        <button type = "button" onClick = {() => void seedDemo()}>Seed Demo</button>{" "}
        <label>
          Prune older than (min):{" "}
          <input type = "number" min = {1} value = {pruneMinutes} onChange = {(e) => setPruneMinutes(Number(e.target.value) || 1440)} />
        </label>{" "}
        <button type = "button" onClick = {() => void pruneEvents()}>Prune</button>
      </div>
      {notice && <p>{notice}</p>}
      <hr />
      <h2>Metrics and Worker</h2>
      <pre>{JSON.stringify({ metrics: metrics ?? {}, worker: workerStatus ?? {} }, null, 2)}</pre>
      <h3>Routing Summary</h3>
      <table border = {1} cellPadding = {4}>
        <thead>
          <tr>
            <th>Handler</th>
            <th>Total</th>
            <th>Processed</th>
            <th>Active</th>
            <th>DLQ</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(routingSummary).map(([handler, bucket]) => (
            <tr key = {handler}>
              <td>{handler}</td>
              <td>{bucket.total}</td>
              <td>{bucket.processed}</td>
              <td>{bucket.active}</td>
              <td>{bucket.failed_dlq}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr />
      <h2>Ingest Event</h2>
      <div>
        <label>
          event_id:{" "}
          <input type = "text" value = {eventId} onChange = {(e) => setEventId(e.target.value)} />
        </label>{" "}
        <label>
          event_type:{" "}
          <input type = "text" value = {eventType} onChange = {(e) => setEventType(e.target.value)} />
        </label>{" "}
        <label>
          <input type = "checkbox" checked = {simulateFailure} onChange = {(e) => setSimulateFailure(e.target.checked)} />{" "}
          simulate_failure
        </label>
      </div>
      <div>
        <textarea rows = {3} cols = {50} value = {payloadText} onChange = {(e) => setPayloadText(e.target.value)} />
      </div>
      <h3>BYOK Target</h3>
      <div>
        <label>
          target_url:{" "}
          <input type = "text" value = {targetUrl} onChange = {(e) => setTargetUrl(e.target.value)} placeholder = "https://example.com/webhooks/events" />
        </label>{" "}
        <label>
          api_key:{" "}
          <input type = "password" value = {apiKey} onChange = {(e) => setApiKey(e.target.value)} />
        </label>
      </div>
      <div>
        <button type = "button" onClick = {() => void sendEvent()}>Send Event</button>{" "}
        <button type = "button" onClick = {() => void sendEvent(eventId)}>Send Duplicate</button>
      </div>
      <hr />
      <h2>Dead Letter Queue ({dlq.length})</h2>
      <button type = "button" onClick = {() => void replayAllDlq()}>Replay All DLQ</button>{" "}
      <button type = "button" onClick = {() => void clearDlq()}>Purge DLQ</button>
      {dlq.length === 0 ? (
        <p>No failed events in DLQ.</p>
      ) : (
        <ul>
          {dlq.map((item) => (
            <li key = {item.event_id}>
              {item.event_id} ({item.error_message || "failed"}){" "}
              <button type = "button" onClick = {() => void replayItem(item.event_id)}>Replay</button>
            </li>
          ))}
        </ul>
      )}
      <hr />
      <h2>Events ({events.length})</h2>
      <label>
        Status filter:{" "}
        <select value = {statusFilter} onChange = {(e) => setStatusFilter(e.target.value)}>
          <option value = "">All</option>
          <option value = "queued">queued</option>
          <option value = "retrying">retrying</option>
          <option value = "processed">processed</option>
          <option value = "failed_dlq">failed_dlq</option>
        </select>
      </label>{" "}
      <label>
        Search:{" "}
        <input type = "text" value = {searchQuery} onChange = {(e) => setSearchQuery(e.target.value)} placeholder = "id, type, payload..." />
      </label>{" "}
      {searchQuery && (
        <button type = "button" onClick = {() => setSearchQuery("")}>Clear</button>
      )}
      <table border = {1} cellPadding = {4}>
        <thead>
          <tr>
            <th>ID</th>
            <th>Type</th>
            <th>Status</th>
            <th>Mode</th>
            <th>BYOK</th>
            <th>Attempts</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {events.map((ev) => (
            <tr key = {ev.event_id}>
              <td>{ev.event_id}</td>
              <td>{ev.event_type}</td>
              <td>{ev.status}</td>
              <td>{ev.delivery_mode}</td>
              <td>{ev.has_byok ? "yes" : "no"}</td>
              <td>{ev.attempts}</td>
              <td>
                <button type = "button" onClick = {() => void requeueEventRow(ev.event_id)}>Requeue</button>{" "}
                <button type = "button" onClick = {() => void deleteEventRow(ev.event_id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr />
      <h2>Audit Log ({audit.length})</h2>
      {audit.length === 0 ? (
        <p>No audit records visible (requires admin access in internal mode).</p>
      ) : (
        <table border = {1} cellPadding = {4}>
          <thead>
            <tr>
              <th>ID</th>
              <th>Action</th>
              <th>Mode</th>
              <th>Target</th>
              <th>Detail</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {audit.map((entry) => (
              <tr key = {entry.id}>
                <td>{entry.id}</td>
                <td>{entry.action}</td>
                <td>{entry.actor_mode}</td>
                <td>{entry.target_id || "-"}</td>
                <td>{entry.detail || "-"}</td>
                <td>{entry.created_at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}