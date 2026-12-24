"use client";
// The window behind okToGo(): one for the whole app, mounted in Shell.
import { useSyncExternalStore } from "react";
import { Button, Modal } from "./ui";
import { currentAsk, subscribeAsk, warningText } from "@/lib/availability";

export function AvailabilityAsk() {
  const ask = useSyncExternalStore(subscribeAsk, currentAsk, () => null);
  if (!ask) return null;
  const t = warningText(ask);
  return (
    <Modal open onOpenChange={(v) => !v && ask.answer(false)} title={t.title} description={t.body}
      footer={<>
        <Button variant="ghost" onClick={() => ask.answer(true)}>Go anyway</Button>
        <Button variant="primary" autoFocus onClick={() => ask.answer(false)}>Not now</Button>
      </>}>
      <p className="text-[12px] text-text-3">Check with your colleagues first if you can. If you go anyway, it shows in the history.</p>
    </Modal>
  );
}
