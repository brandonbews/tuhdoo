import { useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { PriorityGlyph } from "../icons";
import type { EpicStatus, EpicView, Priority } from "../types";
import { EPIC_STATUSES, EPIC_STATUS_LABELS, PRIORITIES, PRIORITY_LABELS } from "../types";

export interface EpicPatchInput {
  title?: string;
  description?: string;
  status?: EpicStatus;
  priority?: Priority | null;
  color?: string | null;
}

interface EpicHeaderProps {
  epic: EpicView;
  onPatch: (epicId: string, repoId: string, patch: EpicPatchInput) => Promise<void>;
  onBackgroundError?: (message: string) => void;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function EpicHeader({ epic, onPatch, onBackgroundError }: EpicHeaderProps) {
  const [description, setDescription] = useState(epic.description);
  const [saving, setSaving] = useState(false);
  const [epicError, setEpicError] = useState<string | null>(null);

  const prevEpicRef = useRef<EpicView>(epic);
  const activeEpicIdRef = useRef<string | null>(epic.id);
  const onBackgroundErrorRef = useRef(onBackgroundError);
  onBackgroundErrorRef.current = onBackgroundError;
  const activeSaveRef = useRef<{
    epicId: string;
    description: string;
    promise: Promise<boolean>;
  } | null>(null);
  const patchQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    return () => {
      activeEpicIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    const prev = prevEpicRef.current;
    prevEpicRef.current = epic;
    activeEpicIdRef.current = epic.id;

    if (prev.id !== epic.id) {
      setDescription(epic.description);
      setEpicError(null);
      setSaving(activeSaveRef.current?.epicId === epic.id);
      return;
    }

    setDescription((cur) => (cur === prev.description ? epic.description : cur));
  }, [epic]);

  const dirtyDescription = description !== epic.description;

  const enqueuePatch = (
    targetEpicId: string,
    targetRepoId: string,
    patch: EpicPatchInput,
  ): Promise<boolean> => {
    const run = patchQueueRef.current.then(async (): Promise<boolean> => {
      try {
        await onPatch(targetEpicId, targetRepoId, patch);
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return false;
        }
        const message = formatError(err);
        if (activeEpicIdRef.current === targetEpicId) {
          setEpicError(message);
        } else {
          onBackgroundErrorRef.current?.(message);
        }
        return false;
      }
    });
    patchQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const saveDescription = (): Promise<boolean> => {
    if (
      activeSaveRef.current?.epicId === epic.id &&
      activeSaveRef.current.description === description
    ) {
      return activeSaveRef.current.promise;
    }
    if (description === epic.description) {
      return Promise.resolve(true);
    }

    const targetEpicId = epic.id;
    const targetRepoId = epic.repo_id;
    const nextDescription = description;
    setSaving(true);
    setEpicError(null);

    let run!: Promise<boolean>;
    run = enqueuePatch(targetEpicId, targetRepoId, { description: nextDescription }).finally(() => {
      if (activeSaveRef.current?.promise === run) {
        activeSaveRef.current = null;
        if (activeEpicIdRef.current === targetEpicId) {
          setSaving(false);
        }
      }
    });

    activeSaveRef.current = {
      epicId: targetEpicId,
      description: nextDescription,
      promise: run,
    };
    return run;
  };

  const applyPropertyPatch = (patch: EpicPatchInput) => {
    const targetEpicId = epic.id;
    const targetRepoId = epic.repo_id;
    const inFlightSameDescription =
      activeSaveRef.current?.epicId === targetEpicId &&
      activeSaveRef.current.description === description;
    const merged: EpicPatchInput =
      dirtyDescription && !inFlightSameDescription ? { description, ...patch } : patch;

    setEpicError(null);
    void enqueuePatch(targetEpicId, targetRepoId, merged);
  };

  return (
    <div className="epic-detail-bar">
      {epicError && <div className="inline-err">{epicError}</div>}

      <div className="epic-detail-controls">
        <div className="props-row">
          <label className="prop-pill">
            <PriorityGlyph priority={epic.priority} />
            <select
              aria-label="Epic priority"
              value={epic.priority === null ? "" : String(epic.priority)}
              onChange={(e) =>
                applyPropertyPatch({
                  priority: e.target.value === "" ? null : (Number(e.target.value) as Priority),
                })
              }
            >
              <option value="">No priority</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </label>

          <label className="prop-pill">
            <select
              aria-label="Epic status"
              value={epic.status}
              onChange={(e) => applyPropertyPatch({ status: e.target.value as EpicStatus })}
            >
              {EPIC_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {EPIC_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {dirtyDescription && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={saving}
            onClick={() => void saveDescription()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      </div>

      <textarea
        className="desc-area epic-desc-input"
        aria-label="Epic description"
        placeholder="Add epic description…"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        onBlur={() => void saveDescription()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void saveDescription();
          }
        }}
      />
    </div>
  );
}
