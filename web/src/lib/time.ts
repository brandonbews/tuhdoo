import { useSyncExternalStore } from "react";

type TickListener = () => void;

const listeners = new Set<TickListener>();
let tickValue = Date.now();
let timerId: ReturnType<typeof setInterval> | null = null;

function startTicker(): void {
  if (timerId !== null) return;
  tickValue = Date.now();
  timerId = setInterval(() => {
    tickValue = Date.now();
    listeners.forEach((fn) => fn());
  }, 1000);
}

function stopTickerIfIdle(): void {
  if (listeners.size === 0 && timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }
}

export function subscribeSecondTick(listener: TickListener): () => void {
  listeners.add(listener);
  startTicker();
  return () => {
    listeners.delete(listener);
    stopTickerIfIdle();
  };
}

function getTickSnapshot(): number {
  return tickValue;
}

export function useSecondTick(): number {
  return useSyncExternalStore(subscribeSecondTick, getTickSnapshot, getTickSnapshot);
}

export function formatRelativeTime(ms: number | null, now: number = Date.now()): string {
  if (!ms) return "never";
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatElapsed(startedAtMs: number, now: number = Date.now()): string {
  const totalSec = Math.max(0, Math.floor((now - startedAtMs) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, "0")}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${secs}s`;
}
