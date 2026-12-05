import { Suspense } from "react";
import { KeysPage } from "@/components/keys-page";

export default function Page() {
  return (
    <Suspense>
      <KeysPage />
    </Suspense>
  );
}
