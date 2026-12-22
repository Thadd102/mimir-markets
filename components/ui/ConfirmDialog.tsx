"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import Button from "./Button";

export const CONFIRM_DIALOG_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type ConfirmDialogTone = "danger" | "default";

export type ConfirmDialogKeyState = {
  shiftKey?: boolean;
  /** Index of the focused element among the dialog's focusables, or -1 when focus is outside it. */
  activeIndex: number;
  focusableCount: number;
  busy?: boolean;
};

export type ConfirmDialogKeyAction =
  | { type: "none" }
  | { type: "cancel" }
  | { type: "focus"; index: number };

/**
 * Escape cancels (unless an action is in flight). Tab and Shift+Tab wrap at
 * the edges and pull stray focus back inside, so keyboard users cannot reach
 * the page behind the modal.
 */
export function reduceConfirmDialogKey(
  key: string,
  { shiftKey = false, activeIndex, focusableCount, busy = false }: ConfirmDialogKeyState
): ConfirmDialogKeyAction {
  if (key === "Escape") return busy ? { type: "none" } : { type: "cancel" };
  if (key !== "Tab" || focusableCount <= 0) return { type: "none" };

  const first = 0;
  const last = focusableCount - 1;
  const outside = activeIndex < 0 || activeIndex > last;
  if (shiftKey && (outside || activeIndex === first)) return { type: "focus", index: last };
  if (!shiftKey && (outside || activeIndex === last)) return { type: "focus", index: first };
  return { type: "none" };
}

export interface FocusRestoreTarget {
  focus: (options?: { preventScroll?: boolean }) => void;
  isConnected?: boolean;
}

/** Returns focus to the opener; skips elements removed from the page while the dialog was open. */
export function restoreConfirmDialogFocus(target: FocusRestoreTarget | null | undefined): boolean {
  if (!target || target.isConnected === false) return false;
  target.focus({ preventScroll: true });
  return true;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel: ReactNode;
  tone?: ConfirmDialogTone;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = "default",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(busy);
  const onCancelRef = useRef(onCancel);
  busyRef.current = busy;
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>("[data-confirm-dialog-cancel]")?.focus();
    return () => {
      restoreConfirmDialogFocus(opener);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(CONFIRM_DIALOG_FOCUSABLE_SELECTOR)
      );
      const action = reduceConfirmDialogKey(event.key, {
        shiftKey: event.shiftKey,
        activeIndex: focusable.indexOf(document.activeElement as HTMLElement),
        focusableCount: focusable.length,
        busy: busyRef.current,
      });
      if (action.type === "none") return;
      event.preventDefault();
      if (action.type === "cancel") onCancelRef.current();
      else focusable[action.index]?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;

  const dialog = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className="w-full max-w-md rounded-2xl border border-pv-ink/10 bg-pv-surface p-5 shadow-xl"
      >
        <h2 id={titleId} className="text-sm font-semibold text-pv-text">
          {title}
        </h2>
        {description ? (
          <div id={descriptionId} className="mt-2 text-xs leading-relaxed text-pv-muted">
            {description}
          </div>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            fullWidth={false}
            disabled={busy}
            onClick={onCancel}
            data-confirm-dialog-cancel=""
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={tone === "danger" ? "danger" : "primary"}
            size="sm"
            fullWidth={false}
            loading={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );

  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
