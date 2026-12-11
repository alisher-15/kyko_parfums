import { router, useFocusEffect } from "expo-router";
import { type ReactNode, useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { NewCardForm } from "@/components/admin/new-card-form";
import { ProductSummary } from "@/components/admin/product-summary";
import { CameraScanner, normalizeScan, type ScanResult } from "@/components/admin/scan";
import { useTabBarInset } from "@/components/tab-stack";
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  KeyboardAvoid,
  Loader,
  Muted,
} from "@/components/ui";
import type {
  AdminProduct,
  NewCardResult,
  VariantSearchItem,
  VariantSupplierPrice,
} from "@/lib/admin-types";
import { errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/queries";
import { findScanned, findScannedVolume } from "@/lib/scan-summary";
import { isStaff } from "@/lib/staff";
import { fromAdminProduct, fromSearchItems, volumesQuery } from "@/lib/summary-model";

/** What the tab shows under the camera: the last scan's summary, or a new card for its code. */
type Shown =
  /** The owner's summary: the product card's data, the cost and the suppliers too. */
  | { kind: "owner"; productId: number; variantId: number }
  /** A cashier's or the warehouse's summary: the till's lookups, without the cost. */
  | { kind: "staff"; item: VariantSearchItem; code: string }
  /** A code no volume carries: the owner makes its card here. */
  | { kind: "new"; code: string }
  | null;

/**
 * «Скан», the staff's tab (owner, cashier, warehouse; customers never see it): one tap opens the
 * camera, a scanned code shows its volume's summary (the one «Товары» opens: prices, stock, the
 * other volumes and decants; the cost and the suppliers for the owner alone, as the API sends
 * them). A code no volume carries offers the owner a new card for it (`NewCardForm`).
 */
export default function ScanScreen() {
  const { user } = useAuth();
  if (!isStaff(user?.role)) {
    return (
      <EmptyState
        icon="lock-closed-outline"
        title="Нет доступа"
        text="Сканер открыт сотрудникам магазина."
      />
    );
  }
  return <Scanner owner={user?.role === "admin"} />;
}

function Scanner({ owner }: { owner: boolean }) {
  const inset = useTabBarInset();
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScanResult | null>(null);
  const [shown, setShown] = useState<Shown>(null);

  const scan = useCallback(() => {
    setScanned(null);
    setScanning(true);
  }, []);
  // One tap: the camera opens whenever the tab is opened.
  useFocusEffect(scan);

  const notFound = (code: string): ScanResult =>
    owner
      ? {
          ok: false,
          title: "Товар не найден",
          detail: `Штрихкод ${code}`,
          action: { label: "Завести товар", run: () => setShown({ kind: "new", code }) },
        }
      : {
          ok: false,
          title: "Товар не найден",
          detail: `Штрихкод ${code}. Завести товар может владелец магазина.`,
        };

  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    try {
      if (!owner) {
        const item = await findScannedVolume(code);
        if (!item) return notFound(code);
        setScanning(false);
        setShown({ kind: "staff", item, code });
        return { ok: true, title: `${item.brand_name} ${item.product_name}` };
      }
      const hit = await findScanned(code);
      if (hit.kind === "none") return notFound(code);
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
        setShown({ kind: "owner", productId: hit.productId, variantId: hit.variantId });
      } else {
        router.push({ pathname: "/admin/products/[id]", params: { id: hit.productId } });
      }
      return { ok: true, title: hit.title };
    } catch (e) {
      return { ok: false, title: errorText(e) };
    }
  };

  const again = (
    <Button
      kind="outline"
      title="Сканировать ещё"
      icon="scan-outline"
      testID="summary-scan"
      onPress={scan}
    />
  );

  return (
    <View style={{ flex: 1 }}>
      {shown === null ? (
        <EmptyState
          icon="scan-outline"
          title="Наведите камеру на штрихкод"
          text="Покажем цены, остаток и другие объёмы товара."
          action={
            <Button title="Сканировать" icon="scan-outline" testID="scan-open" onPress={scan} />
          }
        />
      ) : shown.kind === "owner" ? (
        <OwnerSummary
          key={shown.productId}
          productId={shown.productId}
          variantId={shown.variantId}
          inset={inset}
          onPick={(variantId) => setShown({ ...shown, variantId })}
        >
          {again}
        </OwnerSummary>
      ) : shown.kind === "staff" ? (
        <StaffSummary
          key={`${shown.item.variant_id}-${shown.code}`}
          item={shown.item}
          code={shown.code}
          inset={inset}
        >
          {again}
        </StaffSummary>
      ) : (
        <NewCard
          code={shown.code}
          inset={inset}
          onCreated={(made) =>
            setShown({ kind: "owner", productId: made.product_id, variantId: made.variant_id })
          }
          onCancel={() => setShown(null)}
        />
      )}
      <CameraScanner
        visible={scanning}
        title="Скан"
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
    </View>
  );
}

/** The owner's summary: the product card and the suppliers' prices, as «Товары» shows it. */
function OwnerSummary({
  productId,
  variantId,
  inset,
  onPick,
  children,
}: {
  productId: number;
  variantId: number;
  inset: number;
  onPick: (variantId: number) => void;
  children: ReactNode;
}) {
  const product = useApi<AdminProduct>(`/admin/products/${productId}`);
  const prices = useApi<VariantSupplierPrice[]>(`/admin/products/${productId}/supplier-prices`);
  if (product.error && !product.data) {
    return <ErrorState message={errorText(product.error)} onRetry={() => void product.refetch()} />;
  }
  if (!product.data) return <Loader />;
  const p = product.data;
  return (
    <ProductSummary
      data={fromAdminProduct(p, variantId, prices.data ?? [])}
      onPickVolume={onPick}
      bottomInset={inset}
      refreshing={product.isRefetching}
      onRefresh={() => {
        void product.refetch();
        void prices.refetch();
      }}
    >
      <Button
        title="Открыть карточку"
        icon="create-outline"
        testID="summary-open"
        onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: p.id } })}
      />
      {children}
    </ProductSummary>
  );
}

/**
 * A cashier's or the warehouse's summary: the scanned volume as the barcode lookup gave it, and
 * the product's other volumes from the till's search (on sale only), refreshed together.
 */
function StaffSummary({
  item,
  code,
  inset,
  children,
}: {
  item: VariantSearchItem;
  code: string;
  inset: number;
  children: ReactNode;
}) {
  const [shownId, setShownId] = useState(item.variant_id);
  const volumes = useApi<VariantSearchItem[]>("/admin/store/variants", volumesQuery(item));
  return (
    <ProductSummary
      data={fromSearchItems(item, code, volumes.data ?? [], shownId)}
      onPickVolume={setShownId}
      bottomInset={inset}
      refreshing={volumes.isRefetching}
      onRefresh={() => void volumes.refetch()}
    >
      {children}
    </ProductSummary>
  );
}

/**
 * A card for a code no volume carries (the owner's): first what is written on the box, which the
 * draft reads into the brand, the name, the type and the volume (and finds a photo by), then
 * `NewCardForm` with the code as the volume's barcode. Skipped, the draft starts empty.
 */
function NewCard({
  code,
  inset,
  onCreated,
  onCancel,
}: {
  code: string;
  inset: number;
  onCreated: (made: NewCardResult) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [line, setLine] = useState<string | null>(null);
  return (
    <KeyboardAvoid>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 + inset }}
      >
        <Muted>Новый товар со штрихкодом {code}</Muted>
        {line === null ? (
          <>
            <Field
              label="Что за товар"
              placeholder="CHANEL Coco Mademoiselle EDP 50"
              hint="Как на коробке: бренд, название, тип и объём. По ним подставим поля и фото."
              value={text}
              onChangeText={setText}
              autoFocus
              returnKeyType="next"
              testID="scan-new-line"
              onSubmitEditing={() => setLine(text.trim() || code)}
            />
            <Button
              title="Дальше"
              testID="scan-new-next"
              onPress={() => setLine(text.trim() || code)}
            />
            <Button kind="outline" title="Отмена" onPress={onCancel} />
          </>
        ) : (
          <NewCardForm
            line={line}
            barcode={code}
            supplierId={null}
            onCreated={onCreated}
            onCancel={onCancel}
          />
        )}
      </ScrollView>
    </KeyboardAvoid>
  );
}
