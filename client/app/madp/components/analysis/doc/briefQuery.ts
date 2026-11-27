/** The project brief (/api/brief/:id) as the parts read it: the same query (key, call, refresh) as the Project
 *  understanding page, so every reader shares one cached copy. */
import { useQuery } from "@tanstack/react-query";
import { BriefRequestError, fetchBrief, type Brief } from "@/madp/components/understanding/briefApi";
import { fileState } from "@/madp/components/understanding/model";

export const briefKey = (projectId: string) => ["understanding-brief", projectId] as const;

/** While a file is read: every 3 s, so its state follows. Otherwise every 60 s (the LIVE tier's idle pace,
 *  src/blocks/data/freshness.ts): each read of the brief costs the server seven Data Gateway reads, and it was asked
 *  every 20 s by every open page that shows it. A person's own changes write the answer into the cache at once. */
export const BRIEF_BUSY_MS = 3_000;
export const BRIEF_IDLE_MS = 60_000;
export function briefRefetchInterval(q: { state: { data?: Pick<Brief, "attachmentStatus"> | undefined } }): number {
  const files = q.state.data?.attachmentStatus ?? [];
  return files.some((f) => ["processing", "pending"].includes(fileState(f.status))) ? BRIEF_BUSY_MS : BRIEF_IDLE_MS;
}

export function useAnalysisBrief(projectId: string, enabled: boolean) {
  return useQuery<Brief, BriefRequestError>({
    queryKey: briefKey(projectId),
    queryFn: ({ signal }) => fetchBrief(projectId, signal),
    enabled: Boolean(projectId) && enabled,
    // while files are being read the status refreshes every few seconds; otherwise now and then
    refetchInterval: briefRefetchInterval,
    retry: (count, e) => !(e instanceof BriefRequestError && e.status < 500) && count < 2,
  });
}
