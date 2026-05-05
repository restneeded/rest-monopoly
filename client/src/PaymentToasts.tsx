// Phase 34: "you got paid" toasts.
//
// Players were missing rent income, GO bonuses, card payouts, and trade money
// because there was no obvious receive cue — only the active player saw the
// MoneyFlow particles. The server now emits a per-recipient `payment:received`
// event for every payment a player gets. Each event renders a centered gold
// glassmorphism pill ("+$X from <reason>") that fades out after ~2.4s and
// fires the Phase 16 moneyChime SFX once on receive.
//
// Toasts auto-dismiss; we cap the stack at 3 so multi-payment events
// (collect-from-each across 4 opponents) don't pile up indefinitely.

import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { Sfx } from "./Sfx";

interface PaymentEvent {
  amount: number;
  reason: string;
}

interface PaymentToast extends PaymentEvent {
  id: string;
}

const STACK_CAP = 3;
const TOAST_TTL_MS = 2400; // matches the CSS animation duration in phase34.css.

export function usePaymentToasts(socket: Socket | null, enabled: boolean): {
  toasts: PaymentToast[];
} {
  const [toasts, setToasts] = useState<PaymentToast[]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    if (!socket || !enabled) return;
    const onPayment = (payload: PaymentEvent) => {
      if (!payload || typeof payload.amount !== "number" || payload.amount <= 0) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const toast: PaymentToast = { id, amount: payload.amount, reason: String(payload.reason ?? "") };
      setToasts((prev) => {
        const next = [...prev, toast];
        // Cap the visible stack — drop oldest if we overflow.
        return next.length > STACK_CAP ? next.slice(next.length - STACK_CAP) : next;
      });
      Sfx.play("moneyChime");
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        timersRef.current.delete(timer);
      }, TOAST_TTL_MS);
      timersRef.current.add(timer);
    };
    socket.on("payment:received", onPayment);
    return () => {
      socket.off("payment:received", onPayment);
    };
  }, [socket, enabled]);

  // Clear any pending timers + state when leaving the game.
  useEffect(() => {
    if (enabled) return;
    setToasts([]);
    const timers = timersRef.current;
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }, [enabled]);

  return { toasts };
}

interface PaymentReceivedToastsProps {
  toasts: PaymentToast[];
}

export function PaymentReceivedToasts({ toasts }: PaymentReceivedToastsProps) {
  if (toasts.length === 0) return null;
  return (
    <div className="payin-toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="payin-toast">
          <span className="payin-toast-amount">+${t.amount}</span>
          {t.reason && <span className="payin-toast-reason">from {t.reason}</span>}
        </div>
      ))}
    </div>
  );
}
