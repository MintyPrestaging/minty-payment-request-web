"use client";

/**
 * The bills a bulk publish handed to the server's job, watched on every page of the app (2026-12-25:
 * the progress toast and the "N payment requests published." toast lived on the list page only, and
 * opening a bill lost them).
 *
 * `watch(ids)` starts watching (the list's Bulk Publish). While a list page is open it reports its own
 * complete reads (`useReportListRows`), so nothing is read twice; on any other page this provider reads
 * the list quietly every `POLL_MS` itself. The progress toast (`showProgress`) shows the count; when
 * every watched bill is done it says how many went and names each refused one, and `refused` tells
 * the list which to tick again. The watched ids are kept per company in sessionStorage, so a reload
 * goes on watching.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { useToast } from "@/components/Toast";
import { fetchBills, type BillListItem } from "@/lib/api";
import { getAuth } from "@/lib/auth";
import { failedSummary, publishedSentence, settled } from "@/lib/bulkPublish";

export const POLL_MS = 5000;
const PAGE_SIZE = 100;
const MOST_PAGES = 50;
const STORE_KEY = "minty_pr_publish_watch";

type Row = Pick<
  BillListItem,
  "id" | "contact" | "reference" | "published" | "publishing" | "publish_refused_reason"
>;
type Read = { rows: readonly Row[]; current: boolean };

type PublishWatch = {
  /** the bills being watched */
  watching: string[];
  watch: (ids: readonly string[]) => void;
  /** the refused bills of the last run that ended (`seq` 0: none yet) */
  refused: { seq: number; ids: string[] };
  report: (rows: readonly Row[]) => void;
  attachList: () => () => void;
};

const PublishWatchContext = createContext<PublishWatch | null>(null);

export function usePublishWatch(): PublishWatch {
  const ctx = useContext(PublishWatchContext);
  if (!ctx) throw new Error("usePublishWatch must be used within <PublishWatchProvider>");
  return ctx;
}

/** The list page hands over its own reads (only a complete list) and, while open, does the reading. */
export function useReportListRows(rows: readonly Row[], complete: boolean): void {
  const { report, attachList } = usePublishWatch();
  useEffect(() => attachList(), [attachList]);
  useEffect(() => {
    if (complete) report(rows);
  }, [rows, complete, report]);
}

function storeKey(): string | null {
  const entityId = getAuth()?.entityId;
  return entityId ? `${STORE_KEY}:${entityId}` : null;
}

/** The whole list, quietly: the same walk as the list page, without its filters. */
async function readAll(): Promise<BillListItem[]> {
  const all: BillListItem[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= MOST_PAGES; page += 1) {
    const chunk = await fetchBills({ page, page_size: PAGE_SIZE });
    let added = 0;
    for (const b of chunk) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      all.push(b);
      added += 1;
    }
    if (added === 0 || chunk.length < PAGE_SIZE) break;
  }
  return all;
}

export function PublishWatchProvider({ children }: { children: ReactNode }) {
  const { showToast, showProgress } = useToast();
  const [watching, setWatching] = useState<string[]>([]);
  const [read, setRead] = useState<Read>({ rows: [], current: false });
  const [lists, setLists] = useState(0);
  const [refused, setRefused] = useState<{ seq: number; ids: string[] }>({ seq: 0, ids: [] });

  // a reload goes on watching what this company's tab was watching
  useEffect(() => {
    const key = storeKey();
    if (!key) return;
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(key) ?? "[]") as unknown;
      if (Array.isArray(kept) && kept.length && kept.every((id) => typeof id === "string")) {
        setWatching(kept as string[]);
      }
    } catch (err) {
      console.warn("The bills being published couldn't be read back; not watching them.", err);
    }
  }, []);
  useEffect(() => {
    const key = storeKey();
    if (!key) return;
    if (watching.length) window.sessionStorage.setItem(key, JSON.stringify(watching));
    else window.sessionStorage.removeItem(key);
  }, [watching]);

  const watch = useCallback((ids: readonly string[]) => {
    if (!ids.length) return;
    setWatching((w) => Array.from(new Set([...w, ...ids])));
    // the rows held were read before the press: nothing counts until the next read
    setRead((r) => ({ ...r, current: false }));
  }, []);
  const report = useCallback((rows: readonly Row[]) => setRead({ rows, current: true }), []);
  const attachList = useCallback(() => {
    setLists((n) => n + 1);
    return () => setLists((n) => n - 1);
  }, []);

  // no list page open: read the list here while bills are watched
  const reading = watching.length > 0 && lists === 0;
  useEffect(() => {
    if (!reading) return;
    let live = true;
    const once = async () => {
      try {
        const rows = await readAll();
        if (live) setRead({ rows, current: true });
      } catch (err) {
        console.warn("The list didn't refresh while publishing; trying again shortly.", err);
      }
    };
    void once();
    const timer = window.setInterval(() => void once(), POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [reading]);

  const { rows: readRows, current: readCurrent } = read;
  const progress = useMemo(
    () => settled(watching, readRows, readCurrent),
    [watching, readRows, readCurrent],
  );

  useEffect(() => {
    if (watching.length === 0) {
      showProgress(null);
      return;
    }
    showProgress({ label: "Publishing to Xero", done: progress.finished, total: watching.length });
  }, [watching, progress, showProgress]);

  const nameOf = useCallback(
    (id: string) => {
      const row = readRows.find((r) => r.id === id);
      if (!row) return undefined;
      return row.reference ? `${row.contact} (${row.reference})` : row.contact;
    },
    [readRows],
  );

  // every watched bill done: how many went, and each refused one named
  useEffect(() => {
    if (watching.length === 0 || !readCurrent || !progress.done) return;
    setWatching([]);
    const published = publishedSentence(progress.published.length);
    if (published) showToast(published, "info");
    const summary = failedSummary(progress.refused, nameOf);
    if (summary) showToast(summary, "error");
    if (progress.refused.length) {
      setRefused((r) => ({ seq: r.seq + 1, ids: progress.refused.map((f) => f.id) }));
    }
  }, [watching, readCurrent, progress, nameOf, showToast]);

  const value = useMemo<PublishWatch>(
    () => ({ watching, watch, refused, report, attachList }),
    [watching, watch, refused, report, attachList],
  );
  return <PublishWatchContext.Provider value={value}>{children}</PublishWatchContext.Provider>;
}
