// Actions that keep you on the same page: the screen changes at once, the request runs in the background,
// and the change is undone (with a short message) if the server says no. Without JavaScript every one of
// these is still an ordinary form post.
//
//   data-soft="remove"   the row (data-soft-row) disappears immediately
//   data-soft="toggle"   the button shows data-soft-done immediately
//   data-soft="keep"     the fields already show the new value; just save and confirm
//   data-soft="refresh"  save, then redraw only the surrounding [data-soft-region]
//   data-soft="theme"    apply the chosen theme immediately
//   data-soft="discussion" follow / mute a discussion
//   data-soft-xhr        for handlers that already answer JSON to X-Requested-With
(function () {
  if (!window.fetch || !window.URLSearchParams) return;

  let toast;
  let toastTimer;
  const say = (text, isError) => {
    if (!text) return;
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'live-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.toggle('is-error', Boolean(isError));
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3200);
  };

  const regionSelector = (name) => `[data-soft-region="${name}"]`;

  // Redraws one part of the page from a fresh copy, leaving scroll position and everything else alone.
  async function refreshRegion(region) {
    const name = region.dataset.softRegion;
    const response = await fetch(window.location.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    if (!response.ok) return;
    const fresh = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector(regionSelector(name));
    if (fresh && region.isConnected) region.innerHTML = fresh.innerHTML;
  }

  // Paints the expected result and returns how to take it back.
  function paint(form, mode, button) {
    if (mode === 'remove') {
      const row = form.closest(form.dataset.softRow || '.device-row');
      if (!row) return () => {};
      // Table rows come in pairs on the admin screen: the summary row and its editor.
      const rows = row.matches('.admin-editrow') ? [row, row.previousElementSibling] : [row];
      rows.forEach((el) => { if (el) el.style.display = 'none'; });
      return () => rows.forEach((el) => { if (el) el.style.display = ''; });
    }
    if (mode === 'toggle' && button) {
      const before = button.innerHTML;
      button.textContent = form.dataset.softDone || 'Done';
      return () => { button.innerHTML = before; };
    }
    if (mode === 'theme') {
      const before = document.body.dataset.theme;
      document.body.dataset.theme = form.querySelector('[name="theme"]')?.value || before;
      return () => { document.body.dataset.theme = before; };
    }
    if (mode === 'discussion' && button) {
      const label = button.querySelector('span') || button;
      const before = label.textContent;
      const mute = /\/mute$/.test(form.getAttribute('action'));
      const on = /^(Unfollow|Unmute)/.test(before);
      label.textContent = mute ? (on ? 'Mute discussion' : 'Unmute discussion') : (on ? 'Follow discussion' : 'Unfollow discussion');
      return () => { label.textContent = before; };
    }
    return () => {};
  }

  // The server's own answer wins over the guess.
  function reconcile(form, mode, button, data) {
    if (mode === 'toggle' && data.requested && button) {
      button.textContent = '…';
      say('Join request sent to the community moderators.');
    }
    if (mode !== 'discussion' || !button) return;
    const label = button.querySelector('span') || button;
    if (data.followingDiscussion !== undefined) label.textContent = data.followingDiscussion ? 'Unfollow discussion' : 'Follow discussion';
    if (data.mutedDiscussion !== undefined) label.textContent = data.mutedDiscussion ? 'Unmute discussion' : 'Mute discussion';
    say(data.followingDiscussion !== undefined
      ? (data.followingDiscussion ? 'You are following this discussion.' : 'You stopped following this discussion.')
      : (data.mutedDiscussion ? 'Discussion muted.' : 'Discussion unmuted.'));
  }

  async function submit(form, submitter) {
    const mode = form.dataset.soft;
    const button = submitter || form.querySelector('button[type="submit"], button:not([type])');
    // The body is read before the screen changes, so it describes what was actually chosen.
    const body = new URLSearchParams(new FormData(form));
    if (submitter?.name) body.set(submitter.name, submitter.value);
    const headers = { Accept: 'application/json', 'X-CSRF-Token': body.get('_csrf') || document.querySelector('meta[name="csrf-token"]')?.content || '' };
    headers[form.hasAttribute('data-soft-xhr') ? 'X-Requested-With' : 'X-Soft-Submit'] = form.hasAttribute('data-soft-xhr') ? 'XMLHttpRequest' : '1';

    form.dataset.pending = 'true';
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    const region = form.closest('[data-soft-region]');
    const undo = paint(form, mode, button);
    try {
      const response = await fetch(form.getAttribute('action'), { method: 'POST', body, headers, credentials: 'same-origin' });
      if (!(response.headers.get('content-type') || '').includes('json')) {
        if (!response.ok) throw new Error('');
        window.location.reload(); // an unexpected page: show the truth
        return;
      }
      const data = await response.json();
      if (data.samePage === false) { window.location.assign(data.location); return; }
      if (!response.ok || data.ok === false) {
        const failure = new Error(data.message || data.error || '');
        failure.userFacing = true;
        throw failure;
      }
      say(data.message || form.dataset.softMessage || (mode === 'keep' || mode === 'theme' ? 'Saved.' : ''));
      reconcile(form, mode, button, data);
      if (form.dataset.softCount) {
        const gone = form.closest(form.dataset.softRow);
        const removed = gone ? 1 + gone.querySelectorAll(form.dataset.softRow).length : 1;
        document.querySelectorAll(form.dataset.softCount).forEach((el) => { el.textContent = String(Math.max(0, (parseInt(el.textContent, 10) || 0) - removed)); });
      }
      if (mode === 'keep') {
        form.closest('details.comment-report, details.report-options')?.removeAttribute('open');
        form.querySelectorAll('input[type="password"]').forEach((input) => { input.value = ''; });
        if (form.hasAttribute('data-soft-reset')) form.reset();
      }
      if (form.dataset.softCommentText !== undefined) {
        const comment = form.closest('.thread-comment');
        const text = comment?.querySelector(':scope > .thread-comment-text');
        if (text) { text.textContent = body.get('body'); text.dataset.original = body.get('body'); }
        form.closest('details.comment-owner-tools')?.removeAttribute('open');
      }
      if (region && (mode === 'refresh' || mode === 'remove')) await refreshRegion(region).catch(() => {});
    } catch (error) {
      undo();
      say(navigator.onLine === false ? "You're offline, so that didn't save." : (error.userFacing && error.message) || "Couldn't save that. Please try again.", true);
    } finally {
      form.dataset.pending = 'false';
      // "toggle" buttons stay used up once they succeed.
      if (mode !== 'toggle') buttons.forEach((b) => { b.disabled = false; });
      else if (button && ![form.dataset.softDone || 'Done', '…'].includes(button.textContent)) buttons.forEach((b) => { b.disabled = false; });
    }
  }

  document.addEventListener('submit', (event) => {
    const form = event.target.closest?.('form[data-soft]');
    if (!form || event.defaultPrevented) return; // e.g. a confirmation was declined
    event.preventDefault();
    if (form.dataset.pending === 'true') return;
    submit(form, event.submitter);
  });
})();
