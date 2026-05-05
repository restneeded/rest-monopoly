// Phase 34/35: payment-received and payment-sent toasts.
//
// Phase 34 introduced "+$X from <reason>" gold pills for incoming money so
// players didn't miss rent receipts, GO bonuses, card payouts, and trade
// money. Phase 35 ramps the FX so they're impossible to miss:
//   * pill is bigger with slot-machine amount typography (phase35.css)
//   * outbound payments now also get a toast — red "−$X to <reason>" — so
//     the player who just got charged feels it too
//   * a brief full-screen vignette flash (gold inbound / red outbound)
//     paints the edges so it registers in peripheral vision
//   * outbound uses a detuned (slower playbackRate) money chime so the
//     audio cue is distinct from inbound
//
// Toasts auto-dismiss; we cap the stack at 3 so multi-payment events
// (collect-from-each across 4 opponents) don't pile up indefinitely.

import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { Sfx } from "./Sfx";

type Direction = "in" | "out";

interface PaymentEvent {
  amount: number;
  reason: string;
}

interface PaymentToast extends PaymentEvent {
  id: string;
  direction: Direction;
}

const STACK_CAP = 3;
const TOAST_TTL_MS = 2400; // matches CSS animation duration in phase34.css.
const FLASH_TTL_MS = 700;  // matches .payment-flash animation in phase35.css.

export function usePaymentToasts(socket: Socket | null, enabled: boolean): {
  toasts: PaymentToast[];
  flash: Direction | null;
} {
  const [toasts, setToasts] = useState<PaymentToast[]>([]);
  const [flash, setFlash] = useState<Direction | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTokenRef = useRef(0);

  useEffect(() => {
    if (!socket || !enabled) return;
    const handle = (direction: Direction, payload: PaymentEvent) => {
      if (!payload || typeof payload.amount !== "number" || payload.amount <= 0) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const toast: PaymentToast = {
        id,
        direction,
        amount: payload.amount,
        reason: String(payload.reason ?? ""),
      };
      setToasts((prev) => {
        const next = [...prev, toast];
        return next.length > STACK_CAP ? next.slice(next.length - STACK_CAP) : next;
      });
      // Phase 35: distinct cues per direction. Outbound reuses moneyChime at
      // a slower playbackRate so it sounds noticeably lower without needing
      // a second mp3 asset.
      if (direction === "in") {
        Sfx.play("moneyChime");
      } else {
        Sfx.play("moneyChime", { playbackRate: 0.55 });
      }
      // Re-key the flash element each fire so the CSS animation restarts
      // even when consecutive events have the same direction.
      flashTokenRef.current += 1;
      setFlash(direction);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => {
        setFlash(null);
        flashTimerRef.current = null;
      }, FLASH_TTL_MS);
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        timersRef.current.delete(timer);
      }, TOAST_TTL_MS);
      timersRef.current.add(timer);
    };
    const onIn = (p: PaymentEvent) => handle("in", p);
    const onOut = (p: PaymentEvent) => handle("out", p);
    socket.on("payment:received", onIn);
    socket.on("payment:sent", onOut);
    return () => {
      socket.off("payment:received", onIn);
      socket.off("payment:sent", onOut);
    };
  }, [socket, enabled]);

  // Clear pending toasts/flash when leaving the game.
  useEffect(() => {
    if (enabled) return;
    setToasts([]);
    setFlash(null);
    const timers = timersRef.current;
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }, [enabled]);

  return { toasts, flash };
}

interface PaymentReceivedToastsProps {
  toasts: PaymentToast[];
  flash: Direction | null;
}

export function PaymentReceivedToasts({ toasts, flash }: PaymentReceivedToastsProps) {
  if (toasts.length === 0 && !flash) return null;
  return (
    <>
      {flash && (
        <div
          // key-bound to direction so React re-mounts the flash node each
          // time, restarting the CSS animation even on rapid back-to-back
          // events.
          key={`flash-${flash}-${Date.now()}`}
          className={`payment-flash payment-flash-${flash}`}
          aria-hidden
        />
      )}
      {toasts.length > 0 && (
        <div className="payin-toast-stack" aria-live="polite">
          {toasts.map((t) => {
            const sign = t.direction === "in" ? "+" : "−";
            const prep = t.direction === "in" ? "from" : "to";
            return (
              <div key={t.id} className={`payin-toast payin-toast-${t.direction}`}>
                <span className="payin-toast-amount">{sign}${t.amount}</span>
                {t.reason && <span className="payin-toast-reason">{prep} {t.reason}</span>}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
