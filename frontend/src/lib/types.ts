export type UserRole = "retail" | "wholesale" | "bulk_wholesale" | "admin" | "cashier" | "warehouse";
export type Gender = "female" | "male" | "unisex";
export type PriceTier = "retail" | "wholesale" | "bulk";
export type PricingMode = "order_total" | "item_quantity";
export type OrderStatus = "new" | "processing" | "shipped" | "delivered" | "cancelled";
export type OrderChannel = "online" | "store";
export type PaymentMethod = "cash" | "card" | "transfer" | "other";
/** Where the staff took an order they entered for a customer («Новый заказ»). */
export type TakenVia = "whatsapp" | "instagram" | "phone" | "other";
export type StockReason =
  | "online_order"
  | "store_sale"
  | "order_cancel"
  | "manual"
  | "import"
  | "order_edit"
  | "return"
  | "receipt"
  | "inventory";
export type DocumentStatus = "draft" | "posted";

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

/** The catalog: when no product has the searched words, the closest ones, marked `similar`. */
export interface ProductPage extends Page<ProductListItem> {
  similar: boolean;
}

export interface User {
  id: number;
  email: string;
  role: UserRole;
  full_name: string | null;
  phone: string | null;
  company_name: string | null;
  wholesale_requested: boolean;
  requested_role: UserRole | null;
  upgrade_request_note: string | null;
  created_at: string;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  user: User;
}

export interface BrandBrief {
  id: number;
  name: string;
}

export interface Brand extends BrandBrief {
  logo_url: string | null;
  description: string | null;
  product_count: number;
  /** In the running line of brands on the home page (top houses by default, the owner's choice). */
  is_top: boolean;
}

export interface CurrencyInfo {
  /** Tenge per dollar; null while the shop has no rate. */
  usd_rate: number | null;
  updated_at: string | null;
}

/** A running promotion that lowers the price the viewer pays. */
export interface Deal {
  promotion_id: number;
  title: string;
  /** Percent off the retail price. */
  discount_percent: number;
  ends_on: string | null;
}

export interface VariantPublic {
  id: number;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  /** The same perfume in plain packaging, sold next to the bottle of the same volume. */
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  sku: string | null;
  /** Only when few units are left ("Осталось мало"); stock state is admin data. */
  stock: number | null;
  photo_url: string | null;
  price: number;
  price_tier: PriceTier;
  retail_price: number;
  wholesale_price: number | null;
  bulk_price: number | null;
  next_tier: PriceTier | null;
  next_tier_price: number | null;
  /** Set when `price` is a promotion price. */
  deal: Deal | null;
}

/** What a section sells: perfumes need a volume, accessories have options and no testers. */
export type CategoryKind = "perfume" | "cosmetics" | "accessories";

/** A node of the catalog tree: a section (parent_id null: a tile on the home page) or a group.
 *  The API sends them in tree order, each section followed by its groups. */
export interface Category {
  id: number;
  parent_id: number | null;
  name: string;
  /** The section's: perfumes have a concentration, notes and an olfactory group. */
  kind: CategoryKind;
  /** The tile's picture: set in the admin panel, else a photo of its products. */
  image_url: string | null;
  /** Active products in this node and below it. */
  product_count: number;
}

export interface AdminCategory extends Omit<Category, "image_url"> {
  position: number;
  /** The picture set in the admin panel (null: the shop uses a photo of its products). */
  image_url: string | null;
  /** All products in this node and below it, hidden ones too. */
  product_count: number;
  /** Products placed right in this node. */
  own_product_count: number;
}

export interface ProductListItem {
  id: number;
  name: string;
  brand: BrandBrief;
  /** The node of the catalog tree; null: not placed yet. */
  category_id: number | null;
  kind: CategoryKind;
  type: string | null;
  /** The olfactory group («Цветочные»), not the catalog tree. */
  category: string | null;
  gender: Gender | null;
  longevity: string | null;
  image_url: string | null;
  /** The cheapest variant the viewer can buy, testers included. */
  min_price: number | null;
  /** Distinct volumes: a bottle and a tester of one size count once. */
  volumes: number[];
  /** Distinct options of the variants («Чёрная», «Большая»). */
  options?: string[];
  /** Marked «Выбор Kyko» by an admin (products.new_at). */
  is_new: boolean;
  /** A running promotion lowers a price the viewer pays (the "−15%" badge). */
  deal: Deal | null;
  /** The tester that saves the most against the bottle of its volume, at this viewer's prices. */
  tester?: TesterOffer | null;
  /** The cheapest decant (распив) the viewer can buy; null when none is on sale. */
  decant?: DecantOffer | null;
  /** Units sold lately, only with sort=popular («Купили 41 раз»). */
  sold?: number | null;
  /** The only sellable variant when it is neither a tester nor a decant (the app's quick «+» on catalog cards; the site doesn't use it). */
  single_variant_id?: number | null;
}

export interface TesterOffer {
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  price: number;
  bottle_price: number;
}

export interface DecantOffer {
  volume_ml: number | null;
  price: number;
  /** Every decant size on sale, smallest first. */
  sizes: number[];
}

export interface PromotionPublic {
  id: number;
  title: string;
  description: string | null;
  image_url: string | null;
  /** A finished banner with its own text: shown whole, without the site's text over it. */
  image_only: boolean;
  discount_percent: number | null;
  starts_on: string | null;
  ends_on: string | null;
}

// ---------- Home page blocks ----------

/** Who sees a home page block: everyone, retail buyers and guests (staff too), or wholesale buyers. */
export type HomeBlockAudience = "all" | "retail" | "wholesale";

/** A block the home page shows now, in order; a null title or subtitle means the site's own. */
export interface HomeBlockPublic {
  key: string;
  title: string | null;
  subtitle: string | null;
}

export interface HomePublic {
  blocks: HomeBlockPublic[];
}

/** One block in the admin's «Главная страница»: its place, visibility, wording and dates. */
export interface AdminHomeBlock {
  key: string;
  position: number;
  hidden: boolean;
  title: string | null;
  subtitle: string | null;
  starts_on: string | null;
  ends_on: string | null;
  audience: HomeBlockAudience;
  default_title: string | null;
  default_subtitle: string | null;
  /** Whether the block has a heading the owner can change (the banners and the trust row don't). */
  titled: boolean;
}

export interface ProductDetail extends ProductListItem {
  /** From the section down to the product's node, for the breadcrumbs. */
  category_path: { id: number; name: string }[];
  top_notes: string | null;
  mid_notes: string | null;
  base_notes: string | null;
  description: string | null;
  variants: VariantPublic[];
}

/** A volume as the product page's HTML shows it before the viewer's own answer: no price, deal
 *  or stock (a guest's prices would be the wrong ones for a wholesale buyer). */
export type VariantShown = Pick<
  VariantPublic,
  "id" | "volume_ml" | "option" | "is_tester" | "is_decant" | "sku" | "photo_url"
>;

/** The product as the server renders it into the page (`shownProduct`): the guest's product
 *  without prices, deals, stock or sales. The viewer's own ProductDetail fits it too. */
export interface ProductShown
  extends Omit<ProductDetail, "min_price" | "deal" | "tester" | "decant" | "sold" | "variants"> {
  variants: VariantShown[];
}

export interface Filters {
  brands: (BrandBrief & { product_count: number })[];
  genders: Gender[];
  categories: string[];
  /** The olfactory groups with their products, most common first (absent from older servers). */
  category_counts?: NameCount[];
  types: string[];
  price_min: number | null;
  price_max: number | null;
}

export interface NameCount {
  name: string;
  count: number;
}

/** GET /admin/products/field-values: what the product form suggests, most common first. */
export interface FieldValues {
  groups: NameCount[];
  longevity: NameCount[];
}

export interface PricingRules {
  mode: PricingMode;
  role: UserRole | null;
  max_tier: PriceTier;
  visible_tiers: PriceTier[];
  wholesale_min_order_amount: number | null;
  bulk_min_order_amount: number | null;
  wholesale_min_item_qty: number | null;
  bulk_min_item_qty: number | null;
  next_role: UserRole | null;
  next_tier: PriceTier | null;
  next_tier_terms: string | null;
}

export interface QuoteLine {
  variant_id: number;
  product_id: number;
  product_name: string;
  brand_name: string;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  image_url: string | null;
  quantity: number;
  price_tier: PriceTier;
  unit_price: number;
  retail_unit_price: number;
  line_total: number;
  promotion_title: string | null;
}

export interface TierHint {
  tier: PriceTier;
  missing_amount: number | null;
  variant_id: number | null;
  missing_qty: number | null;
}

export interface Quote {
  mode: PricingMode;
  lines: QuoteLine[];
  unavailable_variant_ids: number[];
  total: number;
  retail_total: number;
  savings: number;
  price_tier: PriceTier | null;
  hints: TierHint[];
  can_checkout: boolean;
  next_tier: PriceTier | null;
  next_tier_total: number | null;
}

export interface OrderItem {
  id: number;
  variant_id: number | null;
  product_id: number | null;
  brand_name: string;
  product_name: string;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  quantity: number;
  original_quantity: number;
  /** Admin only: units not in stock at checkout, ordered from a supplier. */
  backordered?: number;
  /** Admin only: type and gender of the catalog product (for the delivery note). */
  product_type?: string | null;
  gender?: Gender | null;
  returned_quantity: number;
  list_price: number;
  discount_percent: number;
  price_applied: number;
  price_tier: PriceTier;
  line_total: number;
  /** The promotion the price came from (discount_percent is its discount). */
  promotion_title: string | null;
}

export interface OrderReturn {
  id: number;
  created_at: string;
  refund_amount: number;
  refund_method: PaymentMethod | null;
  reason: string | null;
  items: {
    order_item_id: number;
    product_label: string;
    quantity: number;
    restock: boolean;
    amount: number;
  }[];
}

export interface OrderEvent {
  kind: "created" | "status" | "edited" | "returned";
  message: string;
  created_at: string;
}

export interface Order {
  id: number;
  channel: OrderChannel;
  status: OrderStatus;
  total_amount: number;
  discount_total: number;
  customer_role: UserRole;
  payment_method: PaymentMethod | null;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  delivery_city: string | null;
  delivery_address: string | null;
  comment: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItem[];
  returned_amount: number;
  net_total: number;
  fully_returned: boolean;
  returns: OrderReturn[];
  events: OrderEvent[];
}

export interface OrderBrief {
  id: number;
  channel: OrderChannel;
  status: OrderStatus;
  total_amount: number;
  returned_amount: number;
  created_at: string;
  items_count: number;
}

// ---------- Admin ----------

export interface AdminVariant {
  id: number;
  product_id: number;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  sku: string | null;
  stock: number;
  retail_price: number;
  wholesale_price: number | null;
  bulk_price: number | null;
  cost_price: number | null;
  /** Markups on the cost remembered from the prices set by hand, percent. */
  retail_markup: number | null;
  wholesale_markup: number | null;
  bulk_markup: number | null;
  barcodes: string[];
  photo_url: string | null;
  is_active: boolean;
}

export interface AdminProduct {
  id: number;
  brand_id: number;
  /** The node of the catalog tree; null: not placed yet. */
  category_id: number | null;
  /** The section's kind (older servers: absent = perfume). */
  kind?: CategoryKind;
  brand: BrandBrief;
  name: string;
  type: string | null;
  category: string | null;
  gender: Gender | null;
  longevity: string | null;
  top_notes: string | null;
  mid_notes: string | null;
  base_notes: string | null;
  description: string | null;
  /** Other names customers search by («соваж, баккара»). */
  search_names: string | null;
  image_url: string | null;
  is_active: boolean;
  /** «Выбор Kyko»: shown in its block on the home page. */
  is_new: boolean;
  new_at: string | null;
  created_at: string;
  updated_at: string;
  variants: AdminVariant[];
  /** Why customers can't buy it («скрыт», «нет цены», «все объёмы скрыты», «только пустые
   * распивы», «распивы выключены»); null (or absent on older servers): on sale. */
  not_sold_reason?: string | null;
}

/** POST /admin/products/{id}/decant-prices. */
export interface DecantPricesResult {
  product: AdminProduct;
  changed: number;
  show_decants: boolean;
}

/** POST /admin/products/decant-prices: one product of the bulk «Цены распивов». */
export interface DecantBulkRow {
  product_id: number;
  brand: string;
  name: string;
  bottle_ml: number | null;
  bottle_price: number | null;
  per_ml: number | null;
  decants: { variant_id: number; volume_ml: number; current: number; price: number | null; is_active: boolean }[];
  problem: string | null;
}

export interface DecantBulkResult {
  dry_run: boolean;
  rows: DecantBulkRow[];
  ready: number;
  changed: number;
  show_decants: boolean;
}

export type ProductsBulkAction = "show" | "hide" | "category" | "gender" | "is_new";

export interface ProductsBulkResult {
  updated: number;
  not_sold: number;
}

export interface AdminUser extends User {
  is_active: boolean;
  orders_count: number;
}

export interface AdminOrder extends Order {
  user_id: number | null;
  user_email: string | null;
  created_by_email: string | null;
  admin_note: string | null;
  /** Current stock of the order's volumes; below zero = backordered units not here yet. */
  variant_stock: Record<number, number>;
  /** An order the staff entered for a customer: where it was taken (null: placed by them). */
  taken_via?: TakenVia | null;
  /** The payment of an order not sold at the till, as marked (method in payment_method). */
  paid_at?: string | null;
  paid_amount?: number | null;
  paid_by_email?: string | null;
  /** The cash register's fiscal check number, as typed. */
  fiscal_receipt?: string | null;
}

export interface AdminOrderBrief {
  id: number;
  channel: OrderChannel;
  status: OrderStatus;
  total_amount: number;
  returned_amount: number;
  customer_role: UserRole;
  payment_method: PaymentMethod | null;
  contact_name: string | null;
  contact_phone: string | null;
  user_email: string | null;
  items_count: number;
  created_at: string;
  has_backorder: boolean;
  /** The buyer's account; null for a guest or a walk-in customer. */
  user_id?: number | null;
  taken_via?: TakenVia | null;
  /** When the payment of an order not sold at the till was marked. */
  paid_at?: string | null;
}

/** Orders per status with the list's other filters (GET /admin/orders/counts). */
export interface OrderCounts {
  total: number;
  by_status: Record<OrderStatus, number>;
}

export interface PricingSettings {
  mode: PricingMode;
  wholesale_min_order_amount: number;
  bulk_min_order_amount: number;
  wholesale_min_item_qty: number;
  bulk_min_item_qty: number;
  max_store_discount_percent: number;
  show_next_tier: boolean;
  /** Decants (распивы) are shown to customers; off until the shop has filled them in. */
  show_decants?: boolean;
  next_tier_terms: string | null;
  updated_at?: string;
}

export type PriceFormat = "usd_1c" | "barcode_kzt";

export interface PriceListInfo {
  id: number;
  file_name: string;
  uploaded_at: string;
  user_email: string | null;
  lines: number;
  matched: number;
  unmatched: number;
}

export interface Supplier {
  id: number;
  name: string;
  is_main: boolean;
  price_format: PriceFormat;
  /** Volumes with a price from this supplier. */
  prices: number;
  /** Price list lines linked to a volume; lines marked «не наш товар». */
  links: number;
  ignored: number;
  last_list: PriceListInfo | null;
}

/** A price list line marked «не наш товар» (GET /admin/suppliers/{id}/ignored). */
export interface IgnoredLine {
  line: string;
  created_at: string;
}

export interface UnmatchedLine {
  row: number;
  line: string;
  price: number;
  barcode: string | null;
}

export interface PriceChangeLine {
  variant_id: number;
  product_id: number;
  label: string;
  line: string;
  supplier_old: number | null;
  supplier_new: number;
  cost_old: number | null;
  cost_new: number | null;
  retail_old: number;
  retail_new: number;
  wholesale_old: number | null;
  wholesale_new: number | null;
  bulk_old: number | null;
  bulk_new: number | null;
}

export interface PriceListReport {
  dry_run: boolean;
  lines: number;
  matched: number;
  by_barcode: number;
  ignored: number;
  duplicates: number;
  unmatched: UnmatchedLine[];
  supplier_new: number;
  supplier_up: number;
  supplier_down: number;
  cost_up: number;
  cost_down: number;
  prices_raised: number;
  prices_kept: number;
  remembered: number;
  /** Another supplier's list before the main supplier's first one: costs stay as they are. */
  waiting_for_main: boolean;
  changes: PriceChangeLine[];
  /** Lines whose price cell has something that is not a price: left out. */
  unreadable: { row: number; line: string; value: string }[];
  /** Lines whose cost looks wrong: the supplier's price is kept, cost and prices are not changed. */
  suspicious: SuspiciousLine[];
  /** Volumes whose cost went up while their prices could not follow by the markups. */
  prices_not_raised: number;
}

export interface SuspiciousLine {
  variant_id: number;
  product_id: number;
  label: string;
  line: string;
  cost_old: number | null;
  cost_new: number;
  reason: string;
}

export interface LinksReport {
  dry_run: boolean;
  rows: number;
  linked: number;
  ignored: number;
  problems: { row: number; line: string; error: string }[];
}

export interface VariantSupplierPrice {
  variant_id: number;
  supplier_id: number;
  supplier: string;
  is_main: boolean;
  price: number;
  price_usd: number | null;
  line: string;
  updated_at: string;
  /** From the supplier's latest price list. */
  latest: boolean;
}

export interface ImportReport {
  dry_run: boolean;
  rows_total: number;
  rows_skipped: number;
  brands_created: number;
  products_created: number;
  products_updated: number;
  variants_created: number;
  variants_updated: number;
  /** Rows read as testers: a "Тестер" column, or "tester" in the name, volume or type. */
  tester_rows: number;
  barcodes_added: number;
  /** The file has a stock column («Остаток»); how many volumes' stock it would change; written? */
  stock_column?: boolean;
  stock_changes?: number;
  stock_written?: boolean;
  errors: { row: number; error: string }[];
  unmapped_columns: string[];
}

export interface Stats {
  users_by_role: Record<UserRole, number>;
  wholesale_requests: number;
  orders_by_status: Record<OrderStatus, number>;
  revenue_total: number;
  refunds_total: number;
  revenue_by_channel: Record<OrderChannel, number>;
  store_sales_today: number;
  store_revenue_today: number;
  /** Placed but not delivered yet: not counted as revenue. */
  pending_orders: number;
  pending_total: number;
  gross_profit: number;
  costed_revenue: number;
  stock_value: number;
  variants_without_cost: number;
  products_total: number;
  products_without_variants: number;
  variants_low_stock: number;
  /** Active volumes with 1–5 left, and with none: each tile opens the products list so filtered. */
  variants_few: number;
  variants_out: number;
  /** Products customers can't buy (hidden, or no volume on sale); older servers: absent. */
  products_not_sold?: number;
  brands_total: number;
  /** Volumes customers ordered beyond stock: to get from a supplier. */
  variants_backordered: number;
  units_backordered: number;
  /** The money figures' period in days (GET /admin/stats?days=); null = all time. */
  period_days?: number | null;
  /** Delivered orders in the period (store sales included). */
  delivered_orders?: number;
  /** Money given back today for store sales of earlier days. */
  store_refunds_today_older?: number;
  /** Today's store sales less returns of those very sales (store_revenue_today also takes off
   * refunds given today for earlier sales: the figure installed apps show). */
  store_sales_net_today?: number;
  /** Drafts not posted yet. */
  receipts_draft?: number;
  counts_draft?: number;
}

/** «Итоги смены»: a day's store sales and refunds by payment method (GET /admin/store/summary). */
export interface PaymentSummary {
  method: PaymentMethod | null;
  sales: number;
  sales_total: number;
  refunds: number;
  refunds_total: number;
  net_total: number;
}

export interface ShiftSummary {
  sales: number;
  sales_total: number;
  refunds: number;
  refunds_total: number;
  net_total: number;
  by_payment: PaymentSummary[];
  /** Of the refunds: those for site and app orders (counted above too). */
  online_refunds?: number;
  online_refunds_total?: number;
  /** Of the sales: payments of orders not sold at the till, marked that day (counted above too). */
  online_payments?: number;
  online_payments_total?: number;
}

export interface StoreSummary {
  date: string;
  mine: ShiftSummary;
  /** Everyone's: the owner only. */
  everyone: ShiftSummary | null;
}

// ---------- Store sales (POS) ----------

export interface VariantSearchItem {
  variant_id: number;
  product_id: number;
  brand_name: string;
  product_name: string;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  sku: string | null;
  image_url: string | null;
  stock: number;
  retail_price: number;
  wholesale_price: number | null;
  bulk_price: number | null;
  cost_price: number | null;
  is_active: boolean;
  product_active: boolean;
}

export interface StoreQuoteLine {
  variant_id: number;
  product_id: number;
  brand_name: string;
  product_name: string;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  sku: string | null;
  image_url: string | null;
  quantity: number;
  stock: number;
  available: boolean;
  list_price: number;
  /** The cashier's discount as entered; unit_price may come from a promotion instead. */
  discount_percent: number;
  unit_price: number;
  line_total: number;
  /** A promotion gave a better price than the cashier's discount (they don't add up). */
  promotion_title: string | null;
  /** The volume's cost, for «Показать себестоимость». */
  cost_price: number | null;
}

export interface StoreQuote {
  price_tier: PriceTier;
  max_discount_percent: number;
  lines: StoreQuoteLine[];
  unavailable_variant_ids: number[];
  subtotal: number;
  discount_total: number;
  total: number;
  errors: string[];
  can_submit: boolean;
}

export interface StockMovement {
  id: number;
  variant_id: number;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  delta: number;
  stock_after: number;
  reason: StockReason;
  order_id: number | null;
  receipt_id: number | null;
  count_id: number | null;
  user_email: string | null;
  note: string | null;
  created_at: string;
}

export type PriceField = "cost" | "retail" | "wholesale" | "bulk";

/** A change of a volume's cost or price: where it came from and who made it. */
export interface PriceChange {
  id: number;
  variant_id: number;
  volume_ml: number | null;
  /** A colour, a size, a shade («Чёрная»); "" when the volume says it all. */
  option?: string;
  is_tester: boolean;
  /** A few ml poured apart (распив); shown only while the shop turns decants on. */
  is_decant?: boolean;
  field: PriceField;
  old_value: number | null;
  new_value: number | null;
  /** «Админка», «Импорт Excel», «Прайс Канат», «Приёмка №12», … */
  source: string;
  user_email: string | null;
  created_at: string;
}

// ---------- Warehouse: receipts and stock counts ----------

export interface ReceiptLine {
  id: number;
  variant_id: number | null;
  label: string;
  sku: string | null;
  quantity: number;
  cost_price: number | null;
  stock: number | null;
  current_cost: number | null;
  /** Every supplier's price of the volume (drafts), the main supplier first; null: none. */
  supplier_prices: { supplier: string; price: number | null }[];
}

export interface ReceiptBrief {
  id: number;
  status: DocumentStatus;
  supplier: string | null;
  number: string | null;
  total_quantity: number;
  /** null for the warehouse: purchase prices and costs are the owner's alone. */
  total_cost: number | null;
  lines: number;
  created_at: string;
  posted_at: string | null;
  /** True when the purchase prices are left out for this viewer (the warehouse role). */
  costs_hidden?: boolean;
}

export interface Receipt extends ReceiptBrief {
  note: string | null;
  created_by_email: string | null;
  posted_by_email: string | null;
  items: ReceiptLine[];
  touched_line_id: number | null;
}

export interface CountLine {
  id: number;
  variant_id: number | null;
  label: string;
  sku: string | null;
  counted: number;
  expected: number | null;
  /** Drafts: units in orders not shipped yet (part of `expected`, not for sale). */
  reserved: number | null;
}

export interface CountBrief {
  id: number;
  status: DocumentStatus;
  note: string | null;
  lines: number;
  difference: number;
  created_at: string;
  posted_at: string | null;
}

export interface StockCount extends CountBrief {
  created_by_email: string | null;
  posted_by_email: string | null;
  items: CountLine[];
  touched_line_id: number | null;
  /** Only in the answer of «Добавить их с 0»: lines added, and volumes left out (gone into a minus). */
  zero_added?: number | null;
  zero_skipped?: number | null;
}

/** «Что не отсканировано»: a volume that should be on the shelf and has no line in the count. */
export interface MissingLine {
  variant_id: number;
  product_id: number;
  label: string;
  sku: string | null;
  /** Stock plus units in orders not shipped yet. */
  expected: number;
}

export interface MissingScope {
  id: number;
  name: string;
  parent_id: number | null;
  missing: number;
}

export interface MissingScopes {
  brands: MissingScope[];
  categories: MissingScope[];
}

/** «Заказ поставщику» (GET /admin/supplier-orders/{supplier_id}). */
export interface SupplierOrderLine {
  variant_id: number;
  product_id: number;
  label: string;
  sku: string | null;
  barcode: string | null;
  stock: number;
  /** Suggested: the minus covered, or up to the target. */
  quantity: number;
  price: number | null;
  line: string | null;
  /** Units already in draft receipts (ordered, not arrived): taken off `quantity`. */
  in_drafts?: number;
}

export interface SupplierOrder {
  supplier_id: number;
  supplier: string;
  is_main: boolean;
  target: number;
  lines: SupplierOrderLine[];
  /** Volumes no supplier has a price for: listed on the main supplier's order only. */
  no_price: SupplierOrderLine[];
  elsewhere: { supplier_id: number; supplier: string; lines: number }[];
  /** How many of those are listed on the main supplier's order instead of this one. */
  no_price_elsewhere?: number;
  main_supplier_id?: number | null;
  main_supplier?: string | null;
}

// ---------- Promotions (admin) ----------

export type PromotionStatus = "running" | "scheduled" | "ended" | "off";

export interface PromotionBrief {
  id: number;
  title: string;
  image_url: string | null;
  image_only: boolean;
  discount_percent: number | null;
  starts_on: string | null;
  ends_on: string | null;
  is_active: boolean;
  all_products: boolean;
  brands_count: number;
  products_count: number;
  /** Catalog sections, each with everything under it. */
  categories_count?: number;
  status: PromotionStatus;
}

export interface Promotion extends PromotionBrief {
  description: string | null;
  brands: BrandBrief[];
  categories?: { id: number; name: string }[];
  products: { id: number; name: string; type: string | null; image_url: string | null; brand: BrandBrief }[];
  created_at: string;
  updated_at: string;
}

// ---------- Dollar rate (admin) ----------

export interface RateInfo {
  effective_rate: number | null;
  source_rate: number | null;
  source_updated_at: string | null;
  checked_at: string | null;
  /** Why the last read of mig.kz failed; null when it worked. */
  source_error: string | null;
  adjustment: number;
  manual_rate: number | null;
}

// ---------- Telegram notifications (admin) ----------

export interface TelegramRecipient {
  id: number;
  /** The chat's name when it was connected: a person or a group. */
  title: string;
  created_at: string;
}

export interface TelegramState {
  /** False until TELEGRAM_BOT_TOKEN is set on the server. */
  enabled: boolean;
  bot_username: string | null;
  /** Why Telegram couldn't be reached (wrong token, Telegram down). */
  error: string | null;
  recipients: TelegramRecipient[];
}

export interface TelegramLink {
  private_url: string;
  group_url: string;
  valid_hours: number;
}

export interface TelegramCheck {
  added: TelegramRecipient[];
  recipients: TelegramRecipient[];
}

export interface TelegramTest {
  sent: number;
  /** Names of the chats the message didn't reach. */
  failed: string[];
}

// ---------- Banners and stories from templates (admin) ----------

export interface CreativeOut {
  width: number;
  height: number;
  /** save=false: the picture as a data URL, to look at or download. */
  preview: string | null;
  /** save=true: where it is kept. */
  url: string | null;
  /** Products whose photo couldn't be read: their place stays empty. */
  missing_photos: number[];
}


/** «Аналитика»: the shop's own statistics for the last `days` (GET /admin/analytics). */
export interface ProductStat {
  product_id: number;
  brand: string;
  name: string;
  views: number;
  devices: number;
  carts: number;
  ordered: number;
}

export interface SearchStat {
  query: string;
  searches: number;
  devices: number;
  results: number;
}

export interface Analytics {
  days: number;
  devices: number;
  views: number;
  searches: number;
  carts: number;
  orders: number;
  platforms: { platform: string; devices: number }[];
  daily: { day: string; devices: number; views: number; sessions: number }[];
  top_products: ProductStat[];
  top_searches: SearchStat[];
  not_found: SearchStat[];
  /** Visits: the site after 30 min without a page, the app's start or return after 30 min. */
  sessions: number;
  /** Taps on the floating WhatsApp button, and on which page or screen. */
  whatsapp_clicks: number;
  whatsapp_contexts: { context: string | null; clicks: number }[];
  /** The online orders by where they were placed (null: before this was kept, or an old app). */
  orders_by_platform: { platform: string | null; orders: number }[];
  /** Where the site's visits came from (utm_source, else the referring site; null: direct). */
  sources: { source: string | null; sessions: number; orders: number }[];
}

/** «Продажи» in «Аналитика» (GET /admin/analytics/sales): orders placed in the period, not
 * cancelled, net of returns. */
export interface SalesProduct {
  product_id: number | null;
  brand: string;
  name: string;
  units: number;
  revenue: number;
  gross_profit: number | null;
}

export interface SalesReport {
  days: number;
  revenue: number;
  orders: number;
  average_check: number;
  gross_profit: number;
  costed_revenue: number;
  top_by_revenue: SalesProduct[];
  top_by_profit: SalesProduct[];
  by_brand: { brand: string; units: number; revenue: number }[];
  by_payment: { method: PaymentMethod | null; orders: number; revenue: number }[];
  by_channel: { channel: "site" | "app" | "store"; orders: number; revenue: number }[];
}

/** What a price list line looks like as a card, and what the site already has for it. */
export interface CardDraft {
  brand: string;
  brand_id: number | null;
  name: string;
  type: string | null;
  gender: Gender | null;
  volume_ml: number | null;
  tester: boolean;
  barcode: string | null;
  product: SimilarProduct | null;
  variant_id: number | null;
  variant_label: string | null;
  barcode_owner: string | null;
  similar: SimilarProduct[];
}

export interface SimilarProduct {
  product_id: number;
  label: string;
  volumes: string[];
  /** The same volumes with their ids, to link the line to one (older servers: absent). */
  variants?: { variant_id: number; label: string }[];
}

export interface NewCardResult {
  product_id: number;
  variant_id: number;
  label: string;
  product_created: boolean;
  brand_created: boolean;
  /** The suggested photo could not be taken: the card was made without it. */
  photo_note?: string | null;
}

/** A fragrance of the database a price list line may be (POST /admin/cards/suggest). */
export interface FragranceCandidate {
  url: string;
  brand: string;
  name: string;
  score: number;
  confidence: "high" | "medium" | "low";
}

/** What the chosen fragrance gives a new card: its photo and the facts in the shop's words. */
export interface SuggestedCard {
  url: string;
  source: "parfumo" | "fragrantica";
  brand: string;
  name: string;
  type: string | null;
  gender: Gender | null;
  year: number | null;
  image_url: string | null;
  top_notes: string;
  mid_notes: string;
  base_notes: string;
  group: string | null;
  description: string;
  accords: string[];
  barcode_match: boolean;
  /** A Fragrantica link: the Parfumo page its notes come from (the same fragrance by name). */
  facts_url?: string | null;
  facts_name?: string | null;
  /** …or why there are none. */
  facts_note?: string | null;
  /** The likely Parfumo fragrances when the match is not sure: one is picked for the notes. */
  matches?: FragranceCandidate[];
}

export interface CardSuggestion {
  /** false: the server never asks a fragrance database. */
  enabled: boolean;
  candidates: FragranceCandidate[];
  card: SuggestedCard | null;
  error: string | null;
}
