import type { Metadata } from "next";
import { BrandsView } from "./brands-view";

export const metadata: Metadata = {
  title: "Бренды",
  description: "Все бренды Kyko от А до Я: оригинальная парфюмерия и косметика в розницу и оптом.",
};

export default function BrandsPage() {
  return <BrandsView />;
}
