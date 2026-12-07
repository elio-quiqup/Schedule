import { Suspense } from "react";
import { ScheduleView } from "@/components/schedule/view";

export default function SchedulePage() {
  return (
    <Suspense>
      <ScheduleView />
    </Suspense>
  );
}
