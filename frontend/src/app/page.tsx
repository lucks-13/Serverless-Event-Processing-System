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

const DEFAULT_API =
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";

export default function DashboardPage() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API);
  const [eventId, setEventId] = useState("evt-100");
  const [eventType, setEventType] = useState("order.created");
  const [payloadText, setPayloadText] = useState('{"amount": 49}');
  const [targetUrl, setTargetUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");

  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [dlq, setDlq] = useState<EventRecord[]>([]);
  const [notice, setNotice] = useState("");

  const base = apiUrl.replace(/\/+$/, "");

  const refresh = useCallback(async () => {
    try {
      const q = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const [mRes, eRes, dRes] = await Promise.all([
        fetch(`${base}/metrics`),
        fetch(`${base}/events${q}`),
        fetch(`${base}/dlq`),
      ]);
      if (!mRes.ok || !eRes.ok || !dRes.ok) {
        setNotice("Backend returned an error");
        return;
      }
      setMetrics(await mRes.json());
      setEvents(await eRes.json());
      setDlq(await dRes.json());
    } catch {
      setNotice("Backend unreachable");
    }
  }, [base, statusFilter]);

  useEffect(() => {
    let active = true;

    async function load() {
        try {
            const q = statusFilter
                ? `?status=${encodeURIComponent(statusFilter)}`
                : "";
            const [mRes, eRes, dRes] = await Promise.all([
                fetch(`${base}/metrics`),
                fetch(`${base}/dlq`),
            ]);
            if (!active) return;
            if (!mRes.ok || !eRes.ok || !dRes.ok) {
                setNotice("Backend returned an error");
                return;
            }
            const [mData, eData, dData] = await Promise.all([
                mRes.json(),
                eRes.json(),
                dRes.json()
            ]);
            if (!active) return;
            setMetrics(mData);
            setEvents(eData);
            setDlq(dData);
        } catch {
            if (active) {
                setNotice("Backend unreachable");
            }
        }
    }

    void load();
    return 
  }, [base, statusFilter]);

  async function sendEvent(forceId?: string) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(payloadText || "{}");
    } catch {
      setNotice("Invalid JSON payload");
      return;
    }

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
    const data = await res.json();
    setNotice(`POST /events -> ${data.status}`);
    setTimeout(refresh, 400);
    setTimeout(refresh, 1400);
  }

  async function seedDemo() {
    const res = await fetch(`${base}/demo/seed`, { method: "POST" });
    const data = await res.json();
    setNotice(`Demo seeded (dup: ${data.duplicate_demo})`);
    setTimeout(refresh, 400);
    setTimeout(refresh, 1500);
  }

  async function replayItem(id: string) {
    const res = await fetch(`${base}/dlq/${encodeURIComponent(id)}/replay`, {
      method: "POST",
    });
    setNotice(res.ok ? `Requeued ${id}` : `Replay failed for ${id}`);
    setTimeout(refresh, 700);
  }

  async function clearDlq() {
    const res = await fetch(`${base}/dlq`, { method: "DELETE" });
    const data = await res.json();
    setNotice(`Cleared ${data.removed_count} DLQ items`);
    refresh();
  }

  return (
    <main>
        <h1>Serverless Event Processing System</h1>

        <div>
        <label>
          Backend URL : {" "}
          <input type = "text" value = {apiUrl} onChange = {(e) => setApiUrl(e.target.value)} />
        </label>{" "}
        <button type = "button" onClick = {refresh}>Refresh</button>{" "}
        <button type = "button" onClick = {seedDemo}>Seed Demo</button>
      </div>

      {notice && <p>{notice}</p>}

      <hr />

      <h2>Metrics</h2>
      <pre>{JSON.stringify(metrics ?? {}, null, 2)}</pre>

      <hr />

      <h2>Ingest Event</h2>
      <div>
        <label>
          event_id:{" "}
          <input type = "text" value = {eventId} onChange = {(e) => setEventId(e.target.value)} />
        </label>{" "}
        <label>
          event_type:{" "}
          <input type = "text" value = {eventType} onChange={(e) => setEventType(e.target.value)} />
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
        <button type = "button" onClick = {() => sendEvent()}>Send Event</button>{" "}
        <button type = "button" onClick = {() => sendEvent(eventId)}>Send Duplicate</button>
      </div>

      <hr />

      <h2>Dead Letter Queue ({dlq.length})</h2>
      <button type = "button" onClick = {clearDlq}>Purge DLQ</button>
      {dlq.length === 0 ? (
        <p>No failed events in DLQ.</p>
      ) : (
        <ul>
          {dlq.map((item) => (
            <li key = {item.event_id}>
              {item.event_id} ({item.error_message || "failed"}){" "}
              <button type = "button" onClick = {() => replayItem(item.event_id)}>Replay</button>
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
      </label>
      <table border = {1} cellPadding = {4}>
        <thead>
          <tr>
            <th>ID</th>
            <th>Type</th>
            <th>Status</th>
            <th>Mode</th>
            <th>BYOK</th>
            <th>Attempts</th>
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
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}