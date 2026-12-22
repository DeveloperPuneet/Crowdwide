// Account switcher popover: opens from the button beside "Profile", switches without a flash of the login page.
(() => {
  const pop = document.querySelector('[data-acct-pop]');
  const scrim = document.querySelector('[data-acct-scrim]');
  if (!pop) return;
  document.body.appendChild(scrim); document.body.appendChild(pop); // out of any transformed/clipped ancestor
  const csrf = pop.querySelector('[data-acct-csrf]').value;
  const errorBox = pop.querySelector('[data-acct-error]');
  let opener = null;
  const phone = () => window.matchMedia('(max-width: 760px)').matches;

  function place() {
    if (phone() || !opener) { pop.style.left = pop.style.top = pop.style.bottom = ''; return; }
    const r = opener.getBoundingClientRect();
    const w = pop.offsetWidth || 300;
    const left = Math.min(Math.max(8, r.right + 10), window.innerWidth - w - 8);
    pop.style.left = left + 'px';
    pop.style.top = 'auto';
    pop.style.bottom = Math.max(8, window.innerHeight - r.bottom - 6) + 'px';
  }
  function open(btn) {
    opener = btn; pop.hidden = false; scrim.hidden = false; place();
    requestAnimationFrame(() => pop.classList.add('is-open'));
    document.querySelectorAll('[data-acct-toggle]').forEach((b) => b.setAttribute('aria-expanded', 'true'));
    (pop.querySelector('.acct-main:not(.is-current .acct-main), .acct-add') || pop).focus?.();
  }
  function close() {
    pop.classList.remove('is-open'); scrim.hidden = true;
    document.querySelectorAll('[data-acct-toggle]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    setTimeout(() => { if (!pop.classList.contains('is-open')) pop.hidden = true; }, 160);
    opener?.focus?.(); opener = null;
  }
  function fail(message) { errorBox.textContent = message; errorBox.hidden = false; pop.classList.remove('is-busy'); }

  async function post(url, id) {
    const body = new URLSearchParams({ _csrf: csrf, id });
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json', 'X-CSRF-Token': csrf, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    let data = {}; try { data = await response.json(); } catch (e) {}
    if (!response.ok || data.ok === false) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  document.addEventListener('click', async (event) => {
    const toggle = event.target.closest('[data-acct-toggle]');
    if (toggle) { event.preventDefault(); pop.hidden ? open(toggle) : close(); return; }
    if (pop.hidden) return;
    if (event.target === scrim) { close(); return; }
    const sw = event.target.closest('[data-acct-switch]');
    const rm = event.target.closest('[data-acct-remove]');
    if (sw) {
      event.preventDefault(); errorBox.hidden = true; pop.classList.add('is-busy'); sw.closest('.acct-row').classList.add('is-loading');
      try { const data = await post('/auth/switch-account', sw.dataset.acctSwitch); document.body.classList.add('acct-switching'); window.location.assign(data.redirect || '/dashboard'); }
      catch (error) { sw.closest('.acct-row').classList.remove('is-loading'); fail(error.message); }
    } else if (rm) {
      event.preventDefault(); errorBox.hidden = true;
      try { await post('/auth/linked-accounts/remove', rm.dataset.acctRemove); window.location.reload(); }
      catch (error) { fail(error.message); }
    } else if (!event.target.closest('[data-acct-pop]')) close();
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !pop.hidden) close(); });
  window.addEventListener('resize', () => { if (!pop.hidden) place(); });
})();
