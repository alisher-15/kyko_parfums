import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import { ScanSummary } from "./scan-summary";

// /admin/products/summary?product=12&variant=34: what a barcode scanned in «Товары» opens.
export default function ScanSummaryPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <ScanSummary />
    </Suspense>
  );
}
