import { useCallback, useEffect, useState } from "react";
import { historyStore } from "../storage/historyStore";
import type { TranslationHistoryRecord } from "../types";

export function useHistoryManager() {
  const [histories, setHistories] = useState<TranslationHistoryRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [loadingHistories, setLoadingHistories] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);

  const fetchHistories = useCallback(async (q: string, fav: boolean) => {
    setLoadingHistories(true);
    try {
      const res = await historyStore.list({ q: q.trim() || undefined, favorite: fav });
      setHistories(res.results);
      setHistoryTotal(res.total);
    } catch {
      // Ignore unexpected browser storage errors
    } finally {
      setLoadingHistories(false);
    }
  }, []);

  const loadHistories = useCallback(
    () => fetchHistories(searchQuery, onlyFavorites),
    [fetchHistories, searchQuery, onlyFavorites],
  );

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
    loadingHistories,
    searchQuery,
    setSearchQuery,
    onlyFavorites,
    setOnlyFavorites,
    loadHistories,
  };
}
