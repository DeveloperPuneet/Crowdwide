// Small helpers for the sign-up / verify / set-password pages: show-hide password, a short wait before
// "send a new code" re-enables, 6-digit code entry that submits itself, and a busy state on submit.
(function () {
  'use strict';

  document.querySelectorAll('.auth-form input[type="password"]').forEach(function (input) {
    var label = input.closest('label');
    if (!label) return;
    var wrap = document.createElement('span');
    wrap.className = 'password-field';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'password-toggle';
    toggle.textContent = 'Show';
    toggle.setAttribute('aria-label', 'Show password');
    toggle.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.textContent = show ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
    wrap.appendChild(toggle);
  });

  document.querySelectorAll('[data-resend-timer]').forEach(function (button) {
    var seconds = Number(button.dataset.resendTimer) || 30;
    var original = button.textContent;
    button.disabled = true;
    var tick = function () {
      if (seconds <= 0) { button.disabled = false; button.textContent = original; return; }
      button.textContent = 'Send a new code in ' + seconds + 's';
      seconds -= 1;
      setTimeout(tick, 1000);
    };
    tick();
  });

  var code = document.querySelector('[data-code-input]');
  if (code) {
    code.addEventListener('input', function () {
      code.value = code.value.replace(/\D/g, '').slice(0, 6);
      if (code.value.length === 6 && code.form && !code.form.dataset.submitted) {
        code.form.dataset.submitted = '1';
        if (code.form.requestSubmit) code.form.requestSubmit(); else code.form.submit();
      }
    });
  }

  document.querySelectorAll('form[data-busy-label]').forEach(function (form) {
    form.addEventListener('submit', function () {
      var submit = form.querySelector('button[type="submit"]');
      if (!submit || submit.dataset.resendTimer) return;
      // Disable after the browser has collected the form so the click still submits.
      setTimeout(function () { submit.disabled = true; submit.textContent = form.dataset.busyLabel; }, 0);
    });
  });
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    document.querySelectorAll('form[data-busy-label]').forEach(function (form) {
      delete form.dataset.submitted;
      var submit = form.querySelector('button[type="submit"]');
      if (submit && submit.disabled && !submit.dataset.resendTimer) location.reload();
    });
  });
})();
