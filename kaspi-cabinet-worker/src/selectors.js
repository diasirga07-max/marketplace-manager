'use strict';

// Где искать поля на странице входа Kaspi. Списки с запасом: берётся первый видимый элемент.
// Если Kaspi поменяет вёрстку, поправить нужно только этот файл.

module.exports = {
  // Страница idmc.shop.kaspi.kz/login (декабрь 2026): вкладки «Телефон» и «Email» лежат рядом,
  // оба поля name="username" и оба «видимы» для Playwright — поэтому сначала точные id.
  // Kaspi вешает id и name то на сам <input>, то на обёртку <div> компонента DsInput — берём оба варианта.
  emailInput: ['input#user_email_field', '#user_email_field input', 'input[placeholder="Email" i]', 'input[type="email"]', 'input[inputmode="email"]'],
  phoneInput: ['input#user_phone_field', '#user_phone_field input', 'input[type="tel"]', 'input[placeholder*="Телефон" i]'],
  loginInput: [
    '[name="username"] input',
    'input[type="email"]',
    'input[autocomplete="username"]',
    'input[name="username"]',
    'input[name="login"]',
    'input[name="email"]',
    'input[name="phone"]',
    'input[type="tel"]',
  ],
  passwordInput: ['input#password_field', '#password_field input', 'input[type="password"]'],
  codeInput: [
    'input[name="security-code"]',
    '[name="security-code"] input',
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
  // «Запомнить устройство» под полем кода — реже просит код при следующих входах.
  rememberDevice: ['.remember-device input[type="checkbox"]', 'label.remember-device'],
  // Кнопки — по видимому тексту.
  submitText: /^\s*(Войти|Кіру|Продолжить|Далее|Жалғастыру|Подтвердить|Растау|Отправить)\s*$/i,
  emailTab: /^\s*(E-?mail|Почта|Электронная почта|Эл\. почта)\s*$/i,
  phoneTab: /^\s*(Телефон|Номер телефона|Телефон нөмірі)\s*$/i,
  // Тексты на странице.
  badCredentialsText: /(неверн|неправильн|не найден|қате|дұрыс емес|incorrect|invalid)/i,
  codeRejectedText: /(неверный код|код неверн|код не подходит|қате код|код қате|invalid code|wrong code)/i,
};
