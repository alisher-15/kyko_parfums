// Messages for the person from the server's answers, in Russian. No imports: the unit tests in
// `mobile/tests/` load this file with plain Node.

/** One FastAPI/Pydantic validation error, as the server sends it in `detail`. */
export interface ValidationIssue {
  loc?: (string | number)[];
  msg?: string;
  type?: string;
  ctx?: Record<string, unknown>;
}

// The fields people type in the app, as the forms name them.
const FIELD_LABELS: Record<string, string> = {
  email: "Email",
  contact_email: "Email",
  password: "Пароль",
  new_password: "Новый пароль",
  current_password: "Текущий пароль",
  phone: "Телефон",
  contact_phone: "Телефон",
  full_name: "Имя",
  contact_name: "Имя",
  company_name: "Компания",
  delivery_city: "Город",
  delivery_address: "Адрес",
  comment: "Комментарий",
  note: "Комментарий",
  name: "Название",
  title: "Заголовок",
  description: "Описание",
  quantity: "Количество",
  price: "Цена",
  retail_price: "Розничная цена",
  wholesale_price: "Оптовая цена",
  bulk_price: "Цена крупного опта",
  cost_price: "Себестоимость",
  stock: "Остаток",
  volume_ml: "Объём",
  discount_percent: "Скидка",
  barcode: "Штрихкод",
  sku: "Артикул",
};

/**
 * «минимум 2 символа», «минимум 8 символов»; after «не меньше» / «не больше» (genitive):
 * «не меньше 3 символов», «не больше 21 символа».
 */
function chars(n: number, genitive = false): string {
  const d = n % 10;
  const dd = n % 100;
  const one = d === 1 && dd !== 11;
  if (genitive) return `${n} ${one ? "символа" : "символов"}`;
  if (one) return `${n} символ`;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${n} символа`;
  return `${n} символов`;
}

const CYRILLIC = /[а-яё]/i;

/** The field's name as the forms call it, else its key as the server names it. */
function field(issue: ValidationIssue): string | null {
  const key = [...(issue.loc ?? [])].reverse().find((p) => typeof p === "string" && p !== "body");
  return typeof key === "string" ? (FIELD_LABELS[key] ?? key) : null;
}

const LIMITS: Record<string, [string, string]> = {
  greater_than: ["gt", "должно быть больше"],
  greater_than_equal: ["ge", "должно быть не меньше"],
  less_than: ["lt", "должно быть меньше"],
  less_than_equal: ["le", "должно быть не больше"],
};

/** A validation error in plain Russian: the server's own Russian text stays as it is. */
export function validationText(issue: ValidationIssue): string {
  const msg = (issue.msg ?? "").replace(/^Value error, /, "").trim();
  if (msg && CYRILLIC.test(msg)) return msg;
  const label = field(issue);
  const type = issue.type ?? "";
  const ctx = issue.ctx ?? {};
  if (/email/i.test(msg)) return "Проверьте email: адрес написан с ошибкой";
  if (type === "missing") return label ? `Заполните поле «${label}»` : "Заполните все поля";
  if (type === "string_too_short") {
    const min = Number(ctx.min_length);
    if (label?.includes("ароль") && min) return `${label} — минимум ${chars(min)}`;
    if (min > 1 && label) return `${label}: слишком коротко, нужно не меньше ${chars(min, true)}`;
    return label ? `Заполните поле «${label}»` : "Заполните все поля";
  }
  if (type === "string_too_long") {
    const max = Number(ctx.max_length);
    return `${label ?? "Текст"}: слишком длинно${max ? `, не больше ${chars(max, true)}` : ""}`;
  }
  if (type in LIMITS) {
    const [key, words] = LIMITS[type];
    const bound = ctx[key];
    return `${label ?? "Значение"}: ${words}${bound !== undefined ? ` ${String(bound)}` : ""}`;
  }
  if (/_(parsing|type)$/.test(type) && /int|float|decimal|number/.test(type)) {
    return `${label ?? "Значение"}: нужно число`;
  }
  // Anything else: the field, and the server's own words for the details.
  if (label && msg) return `Проверьте поле «${label}» (${msg})`;
  return label ? `Проверьте поле «${label}»` : "Проверьте введённые данные";
}

/** The text of a failed request: the server's `detail`, else what the status code means. */
export function serverMessage(status: number, detail: unknown): string {
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const text = [
      ...new Set(
        detail
          .filter((d): d is ValidationIssue => !!d && typeof d === "object")
          .map(validationText),
      ),
    ].join("; ");
    if (text) return text;
  }
  if (detail && typeof detail === "object" && "message" in detail) {
    return String((detail as { message: unknown }).message);
  }
  return statusText(status);
}

/** A status with no text from the server. 502–504: the shop restarts after every update. */
export function statusText(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return "Магазин обновляется, попробуйте через минуту.";
  }
  if (status === 429) return "Слишком много попыток. Подождите минуту и попробуйте снова.";
  if (status >= 500) return `Ошибка на стороне магазина (${status}). Попробуйте ещё раз.`;
  return `Ошибка ${status}`;
}

/** An email the server will take, checked before sending so the person sees a Russian hint. */
export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value.trim());
}

/** A Kazakhstan phone written in full: +7 and ten digits (8 and ten digits counts too). */
export function isFullPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 11 && (digits[0] === "7" || digits[0] === "8");
}

/** A saved phone that reads as a Kazakhstan number (formatted as +7 when shown in a form). */
export function isKzPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (value.trim().startsWith("+") && !value.trim().startsWith("+7")) return false;
  return digits.length === 10 || isFullPhone(value);
}

/**
 * A phone the shop can call back: a full Kazakhstan number, or the one already saved in the
 * person's profile, left as it is (an older number in another format, or a foreign one).
 */
export function phoneOk(value: string, saved?: string | null): boolean {
  return isFullPhone(value) || (!!saved?.trim() && value.trim() === saved.trim());
}
