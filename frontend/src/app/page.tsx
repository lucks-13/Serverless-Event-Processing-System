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
    total_events
}