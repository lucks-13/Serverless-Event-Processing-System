import { NextResponse } from "next/server";

let lastSeedAt = 0;
const COOLDOWN_MS = 30_000;

export async function POST() {
  const now = Date.now();
  if (now - lastSeedAt < COOLDOWN_MS) {
    const retryAfter = Math.ceil((COOLDOWN_MS - (now - lastSeedAt)) / 1000);
    return NextResponse.json(
      { detail: `Demo seed rate-limited; retry in ${retryAfter}s` },
      { status: 429 }
    );
  }

  const base = (
    process.env.RENDER_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    ""
  ).replace(/\/+$/, "");
  const token = process.env.RENDER_ADMIN_TOKEN;

  if (!base || !token) {
    return NextResponse.json(
      { detail: "Server demo proxy is not configured" },
      { status: 503 }
    );
  }

  lastSeedAt = now;
  const res = await fetch(`${base}/demo/seed`, {
    method: "POST",
    headers: { "X-Admin-Token": token },
  });
  const data = await res.json().catch(() => ({}));
  return NextResponse.json(data, { status: res.status });
}