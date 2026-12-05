import { Suspense } from "react";
import { ScheduleBoard } from "@/components/schedule/board";

export default function SchedulePage() {
  return (
    <Suspense>
      <ScheduleBoard />
    </Suspense>
  );
}
