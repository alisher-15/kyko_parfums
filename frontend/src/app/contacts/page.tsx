import type { Metadata } from "next";
import Link from "next/link";
import { CONTACTS } from "@/lib/contacts";
import { SELLER } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Контакты и помощь",
  description: "Как связаться с Kyko, оформить заказ, оплатить и получить доставку.",
};

const NAMES = { whatsapp: "WhatsApp", telegram: "Telegram", instagram: "Instagram" };

/**
 * «Контакты и помощь»: how to reach the shop and how an order goes. The stores (App Store,
 * Google Play) link here as the app's support page; the app opens it from «Профиль».
 */
export default function ContactsPage() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-10 sm:px-6 [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:font-semibold [&_li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
      <h1 className="font-serif text-4xl font-bold">Контакты и помощь</h1>

      <h2>Связаться с нами</h2>
      <p>Отвечаем ежедневно с 10:00 до 22:00. Быстрее всего — в WhatsApp.</p>
      <ul>
        {CONTACTS.map((c) => (
          <li key={c.kind}>
            {NAMES[c.kind]}:{" "}
            <a href={c.href} target="_blank" rel="noopener noreferrer" className="underline">
              {c.label}
            </a>
          </li>
        ))}
        {SELLER.email && (
          <li>
            Email:{" "}
            <a href={`mailto:${SELLER.email}`} className="underline">
              {SELLER.email}
            </a>
          </li>
        )}
      </ul>

      <h2>Как сделать заказ</h2>
      <ol>
        <li>
          Выберите ароматы в{" "}
          <Link href="/catalog" className="underline">
            каталоге
          </Link>{" "}
          на сайте или в приложении Kyko и оформите заказ. Регистрация не обязательна.
        </li>
        <li>Менеджер напишет вам в WhatsApp: подтвердит заказ, оплату и доставку.</li>
        <li>Статус заказа виден в разделе «Мои заказы», а с аккаунтом приходит и на email.</li>
      </ol>

      <h2>Оплата</h2>
      <p>По факту получения или переводом. Онлайн-оплата появится позже.</p>

      <h2>Доставка</h2>
      <ul>
        <li>По Алматы — курьером, время согласуем с вами.</li>
        <li>В другие города Казахстана и в другие страны — СДЭК.</li>
      </ul>

      <h2>Аккаунт</h2>
      <ul>
        <li>
          Забыли пароль —{" "}
          <Link href="/forgot-password" className="underline">
            восстановите его по email
          </Link>
          .
        </li>
        <li>Удалить аккаунт можно в личном кабинете или в приложении: Профиль → Удалить аккаунт.</li>
      </ul>

      <h2>Документы</h2>
      <ul>
        <li>
          <Link href="/offer" className="underline">
            Публичная оферта
          </Link>
        </li>
        <li>
          <Link href="/privacy" className="underline">
            Политика конфиденциальности
          </Link>
        </li>
      </ul>
    </article>
  );
}
