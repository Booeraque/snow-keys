// storage.js — безопасная обёртка над localStorage.
// localStorage может быть недоступен (приватный режим, запрет в настройках)
// или переполнен, поэтому каждое обращение обёрнуто в try/catch.

const PREFIX = 'synthGift.';

/** Читает JSON-значение; при любой ошибке возвращает fallback. */
export function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (error) {
    return fallback;
  }
}

/** Сохраняет JSON-значение. Возвращает true, если получилось. */
export function saveJson(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (error) {
    return false;
  }
}
