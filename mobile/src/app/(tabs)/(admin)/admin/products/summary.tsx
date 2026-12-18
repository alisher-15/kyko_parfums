import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { AdminScreen } from "@/components/admin/kit";
import { ProductSummary } from "@/components/admin/product-summary";
import { SummaryActions } from "@/components/admin/summary-actions";
import { CameraScanner, normalizeScan, type ScanResult } from "@/components/admin/scan";
import { Button, EmptyState, ErrorState, Loader } from "@/components/ui";
import type { AdminProduct, VariantSupplierPrice } from "@/lib/admin-types";
import { errorText } from "@/lib/api";
import { useApi } from "@/lib/queries";
import { findScanned } from "@/lib/scan-summary";
import { fromAdminProduct } from "@/lib/summary-model";

/**
 * What a barcode scanned in «Товары» opens: the one volume that carries it at a glance (cost,
 * the three prices with their markups, stock, the suppliers' prices, SKU and barcodes), the
 * product's other volumes and decants, and the way into the full card. «Сканировать ещё» reads
 * the next code here. The site's /admin/products/summary is the same. The staff's «Скан» tab
 * shows the same summary (components/admin/product-summary.tsx).
 */
export default function ScanSummaryScreen() {
  const params = useLocalSearchParams<{ product: string; variant: string }>();
  return (
    <AdminScreen title="Сводка по товару" area={null}>
      {Number(params.product) > 0 ? (
        <Summary productId={Number(params.product)} variantId={Number(params.variant)} />
      ) : (
        // Opened without a product (a bad link): never a request for /admin/products/NaN.
        <EmptyState
          icon="cube-outline"
          title="Товар не найден"
          action={<Button title="К товарам" onPress={() => router.navigate("/admin/products")} />}
        />
      )}
    </AdminScreen>
  );
}

function Summary({ productId, variantId }: { productId: number; variantId: number }) {
  const product = useApi<AdminProduct>(`/admin/products/${productId}`);
  const prices = useApi<VariantSupplierPrice[]>(`/admin/products/${productId}/supplier-prices`);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScanResult | null>(null);

  /** The next code: its volume's summary replaces this one; anything else as in «Товары». */
  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    try {
      const hit = await findScanned(code);
      if (hit.kind === "none") {
        return { ok: false, title: "Товар не найден", detail: `Штрихкод ${code}` };
      }
      if (hit.kind === "many") {
        return {
          ok: false,
          title: `Штрихкод есть у нескольких товаров: ${hit.total}`,
          detail: "Они найдутся в «Товарах» по этому коду",
          action: {
            label: "Показать их",
            run: () => router.navigate({ pathname: "/admin/products", params: { q: code } }),
          },
        };
      }
      setScanning(false);
      if (hit.kind === "variant") {
        router.setParams({ product: String(hit.productId), variant: String(hit.variantId) });
      } else {
        router.replace({ pathname: "/admin/products/[id]", params: { id: hit.productId } });
      }
      return { ok: true, title: hit.title };
    } catch (e) {
      return { ok: false, title: errorText(e) };
    }
  };

  const camera = (
    <CameraScanner
      visible={scanning}
      title="Сводка по товару"
      result={scanned}
      onClose={() => setScanning(false)}
      onCode={async (code) => {
        const res = await findByCode(code);
        setScanned(res);
        return res;
      }}
      onAction={(a) => {
        setScanning(false);
        a.run();
      }}
    />
  );

  if (product.error && !product.data) {
    return <ErrorState message={product.error.message} onRetry={() => void product.refetch()} />;
  }
  if (!product.data) return <Loader />;
  const p = product.data;
  const data = fromAdminProduct(p, variantId, prices.data ?? []);

  return (
    <View style={{ flex: 1 }}>
      <ProductSummary
        data={data}
        onPickVolume={(id) => router.setParams({ product: String(p.id), variant: String(id) })}
        refreshing={product.isRefetching}
        onRefresh={() => {
          void product.refetch();
          void prices.refetch();
        }}
      >
        {data.volume && (
          <SummaryActions
            key={`${data.volume.id}-${data.volume.retail_price}-${data.volume.is_active}`}
            volume={data.volume}
            onSaved={() => void product.refetch()}
          />
        )}
        <Button
          title="Открыть карточку"
          icon="create-outline"
          testID="summary-open"
          onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: p.id } })}
        />
        <Button
          kind="outline"
          title="Сканировать ещё"
          icon="scan-outline"
          testID="summary-scan"
          onPress={() => {
            setScanned(null);
            setScanning(true);
          }}
        />
      </ProductSummary>
      {camera}
    </View>
  );
}
