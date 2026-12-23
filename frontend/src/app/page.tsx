"use client";

import { useCallback, useEffect, useState } from "react";

type EventRecord = {
    event_id: string;
    event_type: string;
    status: string;
    attempts: number;
    
}