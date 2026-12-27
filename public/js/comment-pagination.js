(function () {
  const list = document.querySelector('[data-comments-list]');
  if (!list) return;

  const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
  const appendHtml = (target, html) => {
    if (!html) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    target.appendChild(template.content);
  };

  async function loadBatch(button, target, url, skip) {
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = 'Loading…';
    try {
      const response = await fetch(url + (url.includes('?') ? '&' : '?') + 'skip=' + encodeURIComponent(skip), {
        credentials: 'same-origin', headers
      });
      if (!response.ok) throw new Error('Could not load this conversation.');
      const data = await response.json();
      appendHtml(target, data.html);
      button.dataset.skip = String(data.nextSkip ?? (skip + 1));
      button.dataset.hasMore = String(Boolean(data.hasMore));
      return data;
    } catch (error) {
      button.textContent = 'Try again';
      button.dataset.error = '1';
      return null;
    } finally {
      button.disabled = false;
      if (button.dataset.error !== '1') button.textContent = oldLabel;
      delete button.dataset.error;
    }
  }

  list.addEventListener('click', async (event) => {
    const replyButton = event.target.closest('[data-comment-replies-toggle]');
    if (replyButton) {
      const comment = replyButton.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      const hideButton = comment?.querySelector('[data-comment-replies-hide]');
      if (!comment || !replies) return;
      if (replies.hidden) {
        replies.hidden = false;
        replyButton.setAttribute('aria-expanded', 'true');
        if (hideButton) hideButton.hidden = false;
        if (replyButton.dataset.skip === '0') {
          const data = await loadBatch(replyButton, replies, replyButton.dataset.url, 0);
          if (!data) return;
          if (!data.hasMore) replyButton.hidden = true;
          else replyButton.textContent = 'Show more replies';
        }
      } else {
        // The replies remain in the DOM once fetched; collapsing is instant and costs no request.
        replies.hidden = true;
        replyButton.setAttribute('aria-expanded', 'false');
        if (hideButton) hideButton.hidden = true;
      }
      return;
    }

    const hideButton = event.target.closest('[data-comment-replies-hide]');
    if (hideButton) {
      const comment = hideButton.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      const toggle = comment?.querySelector('[data-comment-replies-toggle]');
      if (replies) replies.hidden = true;
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
      hideButton.hidden = true;
      return;
    }

    const moreReplies = event.target.closest('[data-comment-replies-more]');
    if (moreReplies) {
      const comment = moreReplies.closest('[data-comment-id]');
      const replies = comment?.querySelector('[data-comment-replies]');
      if (!comment || !replies) return;
      const data = await loadBatch(moreReplies, replies, moreReplies.dataset.url, Number(moreReplies.dataset.skip) || 0);
      if (data && !data.hasMore) moreReplies.hidden = true;
      return;
    }
  });

  // Each reply group gets a separate "show more" control after its first page.
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-comment-replies-toggle]');
    if (!button || button.dataset.skip !== '0' || button.dataset.initialized === '1') return;
    // The first listener owns the initial fetch. Mark the group initialized after it resolves.
    const comment = button.closest('[data-comment-id]');
    const replies = comment?.querySelector('[data-comment-replies]');
    if (!replies) return;
    if (replies.childElementCount) button.dataset.initialized = '1';
  });

  const moreComments = document.querySelector('[data-comments-load-more]');
  if (moreComments) {
    moreComments.addEventListener('click', async () => {
      const data = await loadBatch(moreComments, list, moreComments.dataset.url, Number(moreComments.dataset.skip) || 0);
      if (data && !data.hasMore) moreComments.remove();
    });
  }
})();
