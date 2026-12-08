import { useCallback, useEffect, useRef, useState } from "react";
import { historyStore } from "../storage/historyStore";
import type { HistorySummaryRecord, TranslationHistoryRecord } from "../types";

export function useHistoryManager() {
  const [histories, setHistories] = useState<HistorySummaryRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [usingMemoryFallback, setUsingMemoryFallback] = useState(() =>
    historyStore.isUsingMemoryFallback(),
  );
  const [loadingHistories, setLoadingHistories] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const fetchSeqRef = useRef(0);

  const fetchHistories = useCallback(async (q: string, fav: boolean) => {
    const seq = ++fetchSeqRef.current;
    setLoadingHistories(true);
    try {
      const res = await historyStore.listSummaries({ q: q.trim() || undefined, favorite: fav });
      if (seq !== fetchSeqRef.current) return;
      setHistories(res.results);
      setHistoryTotal(res.total);
      setUsingMemoryFallback(res.usingMemoryFallback);
    } catch {
      // Ignore unexpected browser storage errors
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoadingHistories(false);
      }
    }
  }, []);

  const loadHistories = useCallback(
    () => fetchHistories(searchQuery, onlyFavorites),
    [fetchHistories, searchQuery, onlyFavorites],
  );

  const fetchFullHistoriesForExport = useCallback(async (): Promise<TranslationHistoryRecord[]> => {
    const res = await historyStore.list({
      q: searchQuery.trim() || undefined,
      favorite: onlyFavorites,
    });
    return res.results;
  }, [searchQuery, onlyFavorites]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchHistories(searchQuery, onlyFavorites);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [searchQuery, onlyFavorites, fetchHistories]);

  useEffect(() => {
    return historyStore.subscribe(() => {
      void loadHistories();
    });
  }, [loadHistories]);

  return {
    histories,
    setHistories,
    historyTotal,
    usingMemoryFallback,
    loadingHistories,
    searchQuery,
    setSearchQuery,
    onlyFavorites,
    setOnlyFavorites,
    loadHistories,
    fetchFullHistoriesForExport,
  };
}
