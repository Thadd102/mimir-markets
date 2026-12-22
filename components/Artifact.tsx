"use client";

import { motion, type HTMLMotionProps } from "framer-motion";
import { useId } from "react";

interface ArtifactProps extends Omit<HTMLMotionProps<"div">, "children"> {
  children: React.ReactNode;
  /** Serial number label (deterministically derived from `id` or React `useId` if true, custom if non-empty string) */
  serial?: boolean | string;
  /** Watermark text overlay */
  watermark?: string;
  /** Stamp badge in top-right */
  stamp?: React.ReactNode;
  /** Hover lift */
  hoverable?: boolean;
  className?: string;
}

function hashStableId(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Derive a deterministic dossier serial number (`PV-XXXXXXXX`) from a stable
 * identifier such as an explicit `id` prop or React `useId()`, avoiding
 * render-time randomness that breaks SSR hydration.
 */
export function deriveArtifactSerial(stableId: string): string {
  const normalized = stableId.trim() || "artifact";
  const hex = hashStableId(normalized).toString(16).toUpperCase().padStart(8, "0");
  return `PV-${hex}`;
}

/**
 * Resolve the rendered serial label for an `Artifact` from its `serial` prop
 * and a stable fallback identifier.
 */
export function resolveArtifactSerial(
  serial: boolean | string | undefined,
  stableId: string,
): string | null {
  if (serial === true) {
    return deriveArtifactSerial(stableId);
  }
  if (typeof serial === "string" && serial.length > 0) {
    return serial;
  }
  return null;
}

/**
 * Artifact — bordered document / dossier aesthetic.
 *
 * Used for claim tickets, proof logs, records, sealed documents.
 * Monospaced metadata, serial numbers, stamp marks.
 */
export default function Artifact({
  children,
  serial = false,
  watermark,
  stamp,
  hoverable = false,
  className = "",
  ...props
}: ArtifactProps) {
  const generatedId = useId();
  const stableId =
    typeof props.id === "string" && props.id.trim().length > 0
      ? props.id.trim()
      : generatedId;
  const serialNumber = resolveArtifactSerial(serial, stableId);

  return (
    <motion.div
      className={`relative border border-pv-ink/[0.12] rounded-lg bg-pv-surface/80 overflow-hidden ${
        hoverable ? "hover:border-pv-ink/[0.22] hover:bg-pv-surface/90 cursor-pointer transition-all duration-200" : ""
      } ${className}`}
      whileHover={hoverable ? { y: -2 } : undefined}
      {...props}
    >
      {/* Watermark */}
      {watermark && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none overflow-hidden">
          <span className="font-display text-[72px] sm:text-[96px] font-bold uppercase tracking-[0.15em] text-pv-ink/[0.02] rotate-[-12deg]">
            {watermark}
          </span>
        </div>
      )}

      {/* Top bar — serial + stamp */}
      {(serialNumber || stamp) && (
        <div className="flex items-center justify-between px-4 py-2 border-b border-pv-ink/[0.06] bg-pv-ink/[0.02]">
          {serialNumber && (
            <span className="font-mono text-[10px] tracking-[0.15em] text-pv-muted/60 uppercase">
              {serialNumber}
            </span>
          )}
          {stamp && <div className="ml-auto">{stamp}</div>}
        </div>
      )}

      {/* Content */}
      <div className="relative z-10 p-4 sm:p-5">{children}</div>

      {/* Bottom edge mark */}
      <div className="h-px bg-gradient-to-r from-transparent via-pv-ink/[0.06] to-transparent" />
    </motion.div>
  );
}

/** Stamp badge for Artifact — small status indicator */
export function ArtifactStamp({
  label,
  color = "emerald",
}: {
  label: string;
  color?: "cyan" | "fuch" | "emerald" | "gold" | "danger" | "muted";
}) {
  const colorClasses: Record<string, string> = {
    cyan: "text-pv-cyan border-pv-cyan/30",
    fuch: "text-pv-fuch border-pv-fuch/30",
    emerald: "text-pv-emerald border-pv-emerald/30",
    gold: "text-pv-gold border-pv-gold/30",
    danger: "text-pv-danger border-pv-danger/30",
    muted: "text-pv-muted border-pv-muted/30",
  };

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 border rounded font-mono text-[9px] font-bold uppercase tracking-[0.15em] ${colorClasses[color]}`}
    >
      {label}
    </span>
  );
}
