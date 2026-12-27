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

  async function loadBatch(button, target) {
    const skip = Number(button.dataset.skip) || 0;
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = 'Loading…';
    try {
      const url = button.dataset.url + '?skip=' + encodeURIComponent(skip);
      const response = await fetch(url, { credentials: 'same-origin', headers });
      if (!response.ok) throw new Error('Could not load this conversation.');
      const data = await response.json();
      appendHtml(target, data.html);
      button.dataset.skip = String(data.nextSkip ?? skip);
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
        const data = await loadBatch(toggle, replies);
        if (!data) {
          replies.hidden = true;
          toggle.hidden = false;
          toggle.setAttribute('aria-expanded', 'false');
          if (hide) hide.hidden = true;
          return;
        }
        toggle.dataset.loaded = '1';
        if (more) {
          more.dataset.skip = String(data.nextSkip ?? 0);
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
      const data = await loadBatch(more, replies);
      if (data && !data.hasMore) more.hidden = true;
      return;
    }
  });

  const moreComments = document.querySelector('[data-comments-load-more]');
  if (moreComments) {
    moreComments.addEventListener('click', async () => {
      const data = await loadBatch(moreComments, list);
      if (data && !data.hasMore) moreComments.remove();
    });
  }
})();
