// Unit tests of the app's plain logic, run with Node's own test runner (`node --test tests/*.test.mjs`): Node strips
// the types of the .ts files it imports, so these files must not import React Native.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isEmail,
  isFullPhone,
  isKzPhone,
  phoneOk,
  serverMessage,
  statusText,
  validationText,
} from "../src/lib/messages.ts";

test("an invalid email from the server reads in Russian", () => {
  const detail = [
    {
      type: "value_error",
      loc: ["body", "contact_email"],
      msg: "value is not a valid email address: There must be something after the @-sign.",
    },
  ];
  assert.equal(serverMessage(422, detail), "Проверьте email: адрес написан с ошибкой");
});

test("password and field length errors read in Russian", () => {
  assert.equal(
    validationText({
      type: "string_too_short",
      loc: ["body", "password"],
      msg: "String should have at least 8 characters",
      ctx: { min_length: 8 },
    }),
    "Пароль — минимум 8 символов",
  );
  assert.equal(
    validationText({
      type: "string_too_short",
      loc: ["body", "contact_phone"],
      msg: "String should have at least 3 characters",
      ctx: { min_length: 3 },
    }),
    "Телефон: слишком коротко, нужно не меньше 3 символов",
  );
  assert.equal(
    validationText({ type: "missing", loc: ["body", "delivery_city"], msg: "Field required" }),
    "Заполните поле «Город»",
  );
  assert.equal(
    validationText({
      type: "string_too_long",
      loc: ["body", "comment"],
      msg: "String should have at most 2000 characters",
      ctx: { max_length: 2000 },
    }),
    "Комментарий: слишком длинно, не больше 2000 символов",
  );
  assert.equal(
    validationText({
      type: "int_parsing",
      loc: ["query", "x"],
      msg: "Input should be a valid integer",
    }),
    "x: нужно число",
  );
  assert.equal(
    validationText({ type: "value_error", loc: [], msg: "Something odd" }),
    "Проверьте введённые данные",
  );
});

test("the server's own Russian text stays as it is", () => {
  assert.equal(
    serverMessage(422, [
      { type: "value_error", loc: ["body", "title"], msg: "Value error, Напишите заголовок" },
    ]),
    "Напишите заголовок",
  );
  assert.equal(
    serverMessage(409, "Недостаточно товара на складе"),
    "Недостаточно товара на складе",
  );
  assert.equal(serverMessage(400, { message: "Код уже привязан" }), "Код уже привязан");
});

test("the same problem twice is said once", () => {
  const bad = {
    type: "value_error",
    loc: ["body", "email"],
    msg: "value is not a valid email address",
  };
  assert.equal(serverMessage(422, [bad, bad]), "Проверьте email: адрес написан с ошибкой");
});

test("a restart of the shop (502, 503, 504) is not «Ошибка 502»", () => {
  for (const status of [502, 503, 504]) {
    assert.equal(serverMessage(status, null), "Магазин обновляется, попробуйте через минуту.");
    assert.equal(serverMessage(status, undefined), statusText(status));
  }
  assert.equal(serverMessage(500, null), "Ошибка на стороне магазина (500). Попробуйте ещё раз.");
  assert.equal(serverMessage(404, null), "Ошибка 404");
  assert.equal(
    serverMessage(429, null),
    "Слишком много попыток. Подождите минуту и попробуйте снова.",
  );
});

test("emails are checked before sending", () => {
  for (const ok of ["a@b.kz", " name.surname@mail.ru ", "x+y@sub.domain.com"]) {
    assert.equal(isEmail(ok), true, ok);
  }
  for (const bad of ["", "a@", "a@b", "@b.kz", "a b@c.kz", "a@b..kz", "a@.kz"]) {
    assert.equal(isEmail(bad), false, bad);
  }
});

test("a phone counts only in full: +7 and ten digits", () => {
  assert.equal(isFullPhone("+7 701 123 45 67"), true);
  assert.equal(isFullPhone("87011234567"), true);
  assert.equal(isFullPhone("+7"), false);
  assert.equal(isFullPhone("+7 701"), false);
  assert.equal(isFullPhone("123"), false);
  assert.equal(isFullPhone("+1 202 555 0147 99"), false);
});

test("numbers and limits read in Russian, with the field's name", () => {
  assert.equal(
    validationText({
      loc: ["body", "items", 0, "quantity"],
      type: "greater_than",
      ctx: { gt: 0 },
      msg: "x",
    }),
    "Количество: должно быть больше 0",
  );
  assert.equal(
    validationText({
      loc: ["body", "price"],
      type: "int_parsing",
      msg: "Input should be a valid integer",
    }),
    "Цена: нужно число",
  );
  assert.equal(
    validationText({ loc: ["body", "password"], type: "string_too_short", ctx: { min_length: 2 } }),
    "Пароль — минимум 2 символа",
  );
  assert.equal(
    validationText({
      loc: ["body", "full_name"],
      type: "string_too_long",
      ctx: { max_length: 21 },
    }),
    "Имя: слишком длинно, не больше 21 символа",
  );
  // A field the app has no name for keeps the server's key and words.
  assert.equal(
    validationText({
      loc: ["body", "delivery_method"],
      type: "enum",
      msg: "Input should be 'a' or 'b'",
    }),
    "Проверьте поле «delivery_method» (Input should be 'a' or 'b')",
  );
});

test("a saved phone in another format still counts", () => {
  assert.equal(phoneOk("+7 701 234 56 78"), true);
  assert.equal(phoneOk("+7 701"), false);
  assert.equal(phoneOk("+996 555 123 456", "+996 555 123 456"), true);
  assert.equal(phoneOk("+996 555", "+996 555 123 456"), false);
  assert.equal(isKzPhone("7012345678"), true);
  assert.equal(isKzPhone("+996555123456"), false);
});
