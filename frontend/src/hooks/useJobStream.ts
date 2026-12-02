import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { JobRecord } from "../api";

/** Subscribe to a running backend job over Server-Sent Events (SSE). */
export function useJobStream(activeJobId: string | null) {
  const [job, setJob] = useState<JobRecord | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!activeJobId) {
      setJob(null);
      return;
    }

    const es = new EventSource(`/api/jobs/${activeJobId}/events`);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as JobRecord;
        setJob(data);
        if (data.status === "completed" || data.status === "failed" || data.status === "cancelled") {
          es.close();
          queryClient.invalidateQueries();
        }
      } catch {
        // ignore keepalive parse errors
      }
    };
    es.onerror = () => {
      es.close();
    };

    return () => es.close();
  }, [activeJobId, queryClient]);

  return job;
}
