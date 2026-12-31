(function () {
  const list = document.querySelector('[data-comments-list]');
  if (!list) return;

  const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
  function appendHtml(target, html) {
    if (!html) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    target.appendChild(template.content);
  }

  async function loadBatch(button, target, extra = {}) {
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = 'Loading…';
    try {
      const params = new URLSearchParams(extra);
      const direction = extra.direction || 'before';
      if (button.dataset.cursorDate && button.dataset.cursorId) {
        params.set(direction, button.dataset.cursorDate);
        params.set(direction + 'Id', button.dataset.cursorId);
      }
      const url = button.dataset.url + '?' + params.toString();
      const response = await fetch(url, { credentials: 'same-origin', headers });
      if (!response.ok) throw new Error('Could not load this conversation.');
      const data = await response.json();
      appendHtml(target, data.html);
      if (data.nextCursor) {
        button.dataset.cursorDate = data.nextCursor.date;
        button.dataset.cursorId = data.nextCursor.id;
      }
      button.dataset.hasMore = String(Boolean(data.hasMore));
      return data;
    } catch (_error) {
      button.textContent = 'Try again';
      button.dataset.failed = '1';
      return null;
    } finally {
      button.disabled = false;
      if (button.dataset.failed !== '1') button.textContent = oldLabel;
      delete button.dataset.failed;
    }
  }

  list.addEventListener('click', async (event) => {
    const toggle = event.target.closest('[data-comment-replies-toggle]');
    if (toggle) {
      const comment = toggle.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      const hide = comment?.querySelector('[data-comment-replies-hide]');
      const more = comment?.querySelector('[data-comment-replies-more]');
      if (!comment || !replies) return;
      replies.hidden = false;
      toggle.hidden = true;
      toggle.setAttribute('aria-expanded', 'true');
      if (hide) hide.hidden = false;
      if (toggle.dataset.loaded !== '1') {
        const data = await loadBatch(toggle, replies, { depth: toggle.dataset.depth || '0', direction: 'after' });
        if (!data) {
          replies.hidden = true;
          toggle.hidden = false;
          toggle.setAttribute('aria-expanded', 'false');
          if (hide) hide.hidden = true;
          return;
        }
        toggle.dataset.loaded = '1';
        if (more) {
          more.dataset.cursorDate = data.nextCursor?.date || '';
          more.dataset.cursorId = data.nextCursor?.id || '';
          more.hidden = !data.hasMore;
        }
      }
      return;
    }

    const hide = event.target.closest('[data-comment-replies-hide]');
    if (hide) {
      const comment = hide.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      const toggle = comment?.querySelector('[data-comment-replies-toggle]');
      if (replies) replies.hidden = true;
      if (toggle) {
        toggle.hidden = false;
        toggle.setAttribute('aria-expanded', 'false');
      }
      hide.hidden = true;
      return;
    }

    const more = event.target.closest('[data-comment-replies-more]');
    if (more) {
      const comment = more.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      if (!comment || !replies) return;
      const data = await loadBatch(more, replies, { depth: more.dataset.depth || '0', direction: 'after' });
      if (data && !data.hasMore) more.hidden = true;
      return;
    }
  });

  // A notification can point to a reply that is loaded lazily. Expand its parent thread,
  // fetch the reply, then scroll and focus the exact comment once it exists in the DOM.
  async function openNotificationComment() {
    const params = new URLSearchParams(window.location.search);
    const targetId = params.get('focusComment');
    if (!targetId || !/^[a-f0-9]{24}$/i.test(targetId)) return;
    const target = list.querySelector(`[data-comment-id="${targetId}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
      return;
    }
    const parent = list.querySelector(`[data-comment-id="${decodeURIComponent(window.location.hash.slice(1).replace(/^comment-/, ''))}"]`);
    const toggle = parent?.querySelector('[data-comment-replies-toggle]');
    const replies = parent?.querySelector('[data-comment-replies]');
    if (!parent || !toggle || !replies) return;
    replies.hidden = false;
    toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'true');
    const hide = parent.querySelector('[data-comment-replies-hide]');
    if (hide) hide.hidden = false;
    if (toggle.dataset.loaded !== '1') {
      const data = await loadBatch(toggle, replies, { depth: toggle.dataset.depth || '0', direction: 'after' });
      if (!data) return;
      toggle.dataset.loaded = '1';
      const more = parent.querySelector('[data-comment-replies-more]');
      if (more) {
        more.dataset.cursorDate = data.nextCursor?.date || '';
        more.dataset.cursorId = data.nextCursor?.id || '';
        more.hidden = !data.hasMore;
      }
    }
    const exact = list.querySelector(`[data-comment-id="${targetId}"]`);
    if (exact) {
      exact.scrollIntoView({ behavior: 'smooth', block: 'center' });
      exact.setAttribute('tabindex', '-1');
      exact.focus({ preventScroll: true });
    }
  }
  if (window.location.hash.startsWith('#comment-')) {
    window.requestAnimationFrame(() => { openNotificationComment().catch(() => {}); });
  }

  const moreComments = document.querySelector('[data-comments-load-more]');
  if (moreComments) {
    moreComments.addEventListener('click', async () => {
      const data = await loadBatch(moreComments, list, { direction: 'before' });
      if (data && !data.hasMore) moreComments.remove();
    });
  }
})();
