'use strict';

// Где искать поля на странице входа Kaspi. Списки с запасом: берётся первый видимый элемент.
// Если Kaspi поменяет вёрстку, поправить нужно только этот файл.

module.exports = {
  loginInput: [
    'input[type="email"]',
    'input[autocomplete="username"]',
    'input[name="username"]',
    'input[name="login"]',
    'input[name="email"]',
    'input[name="phone"]',
    'input[type="tel"]',
  ],
  passwordInput: ['input[type="password"]'],
  codeInput: [
    'input[autocomplete="one-time-code"]',
    'input[name*="code" i]',
    'input[name*="otp" i]',
    'input[id*="code" i]',
    'input[placeholder*="код" i]',
  ],
  // Невидимый значок reCAPTCHA (grecaptcha-badge, size=invisible) капчей не считается:
  // он ничего не просит у человека.
  captcha: [
    'iframe[src*="captcha" i]:not([src*="size=invisible"])',
    'iframe[title*="captcha" i]:not([src*="size=invisible"])',
    '.g-recaptcha',
    '.smart-captcha',
    'img[src*="captcha" i]',
    '[id*="captcha" i]:not(.grecaptcha-badge):not(.grecaptcha-logo)',
    '[class*="captcha" i]:not(.grecaptcha-badge):not(.grecaptcha-logo)',
  ],
  // Кнопки — по видимому тексту.
  submitText: /^\s*(Войти|Кіру|Продолжить|Далее|Жалғастыру|Подтвердить|Растау|Отправить)\s*$/i,
  emailTab: /^\s*(E-?mail|Почта|Электронная почта|Эл\. почта)\s*$/i,
  phoneTab: /^\s*(Телефон|Номер телефона|Телефон нөмірі)\s*$/i,
  // Тексты на странице.
  badCredentialsText: /(неверн|неправильн|не найден|қате|дұрыс емес|incorrect|invalid)/i,
  codeRejectedText: /(неверный код|код неверн|код не подходит|қате код|код қате|invalid code|wrong code)/i,
};
