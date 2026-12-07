import { useCallback, useEffect, useRef, useState } from 'react';
import { interlockApi } from '../api/interlockApi.js';

/**
 * Polls junctions, selected junction snapshot, and audit history every ~1s.
 * Cancels in-flight requests on junction switch/unmount and ignores stale responses.
 * Preserves last successful data visibly marked isStale=true if backend disconnects.
 */
export function useJunctionPolling(selectedId, historyFilters) {
  const [junctions, setJunctions] = useState([]);
  const [activeJunction, setActiveJunction] = useState(null);
  const [history, setHistory] = useState({ total: 0, items: [] });
  const [loading, setLoading] = useState(true);
  const [isStale, setIsStale] = useState(false);
  const [connectionError, setConnectionError] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef(null);

  const refreshNow = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    try {
      const listData = await interlockApi.listJunctions(controller.signal);
      if (seq !== requestSeqRef.current) return;

      const list = listData.junctions || [];
      setJunctions(list);

      const targetId =
        list.some((j) => j.id === selectedId) ? selectedId : list[0]?.id || null;

      if (targetId) {
        const [detailData, histData] = await Promise.all([
          interlockApi.getJunction(targetId, controller.signal),
          interlockApi.getHistory(targetId, historyFilters, controller.signal)
        ]);
        if (seq !== requestSeqRef.current) return;
        setActiveJunction(detailData.junction);
        setHistory({ total: histData.total, items: histData.items || [] });
      } else {
        setActiveJunction(null);
        setHistory({ total: 0, items: [] });
      }

      setIsStale(false);
      setConnectionError(null);
      setLastUpdatedAt(new Date().toISOString());
      setLoading(false);
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (seq !== requestSeqRef.current) return;
      // Preserve last successful snapshot but visibly flag as STALE
      setIsStale(true);
      setConnectionError(err.message || 'Backend connection lost');
      setLoading(false);
    }
  }, [selectedId, historyFilters]);

  useEffect(() => {
    refreshNow();
    const timer = setInterval(refreshNow, 1000);
    return () => {
      clearInterval(timer);
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [refreshNow]);

  return {
    junctions,
    activeJunction,
    history,
    loading,
    isStale,
    connectionError,
    lastUpdatedAt,
    refreshNow
  };
}

