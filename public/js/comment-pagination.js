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

  // Notification targets are server-rendered with their ancestor path, so open each
  // collapsed ancestor before focusing the exact comment (including deeply nested replies).
  function revealCommentAncestors(target) {
    let container = target.closest('[data-comment-replies]');
    while (container) {
      container.hidden = false;
      const parent = container.closest('[data-comment-id]');
      const toggle = parent?.querySelector(':scope > .comment-replies-control [data-comment-replies-toggle]');
      const hide = parent?.querySelector(':scope > .comment-replies-control [data-comment-replies-hide]');
      if (toggle) {
        toggle.hidden = true;
        toggle.setAttribute('aria-expanded', 'true');
        toggle.dataset.loaded = '1';
      }
      if (hide) hide.hidden = false;
      container = parent?.parentElement?.closest('[data-comment-replies]') || null;
    }
  }

  function openNotificationComment() {
    const targetId = new URLSearchParams(window.location.search).get('focusComment');
    if (!targetId || !/^[a-f0-9]{24}$/i.test(targetId)) return;
    const target = list.querySelector(`[data-comment-id="${targetId}"]`);
    if (!target) return;
    revealCommentAncestors(target);
    target.scrollIntoView({ behavior: 'auto', block: 'center' });
    target.classList.add('is-notification-target');
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }
  if (window.location.hash.startsWith('#comment-')) {
    window.requestAnimationFrame(openNotificationComment);
  }

  const moreComments = document.querySelector('[data-comments-load-more]');
  if (moreComments) {
    moreComments.addEventListener('click', async () => {
      const data = await loadBatch(moreComments, list, { direction: 'before' });
      if (data && !data.hasMore) moreComments.remove();
    });
  }
})();
