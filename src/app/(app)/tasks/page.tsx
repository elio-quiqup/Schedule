import { Suspense } from "react";
import { TasksPage } from "@/components/tasks/tasks-page";

export default function Page() {
  return (
    <Suspense>
      <TasksPage />
    </Suspense>
  );
}
