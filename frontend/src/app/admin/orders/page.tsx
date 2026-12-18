import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import { OrdersAdmin } from "./orders-admin";

// The filters, search and page live in the URL and are read on the client (see OrdersAdmin).
export default function AdminOrdersPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <OrdersAdmin />
    </Suspense>
  );
}
