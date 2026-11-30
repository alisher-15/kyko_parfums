// The seller's details for the offer and the privacy policy (/offer, /privacy). An empty name,
// email or phone shows on the pages as a highlighted gap; the ИИН and the address are left out
// until they are filled in.
export const SELLER = {
  /** «ИП Иванова А. Б.» or «ТОО "Kyko"». */
  name: "ИП КУКО",
  /** ИИН (sole trader) or БИН (company). Left out of the pages while empty (the owner's call). */
  idNumber: "",
  /** Legal address. Left out of the pages while empty (the owner's call). */
  address: "",
  /** Where customers write about their orders and their personal data. */
  email: "info@kyko.kz",
  phone: "+7 747 484 81 94",
};

/**
 * Where customers' personal data is kept. The law of Kazakhstan wants it on servers in
 * Kazakhstan; say so here once the site has moved there (README: «Хостинг в Казахстане»).
 */
export const DATA_STORAGE = "на серверах в Республике Казахстан";

/** The date of the current edition of both documents. */
export const LEGAL_EDITION = "1 декабря 2026 г.";
