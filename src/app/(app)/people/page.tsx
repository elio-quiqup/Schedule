import { Suspense } from "react";
import { PeoplePage } from "@/components/people-page";

export default function Page() {
  return (
    <Suspense>
      <PeoplePage />
    </Suspense>
  );
}
