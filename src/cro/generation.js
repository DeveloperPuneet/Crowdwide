'use strict';
// Evidence-first controlled generation for long-form Cro content: a plan filled only with sourced statements.
const { sanitizePublic, trimWords, wordCount } = require('./text');

function article(topic, reports, relatedTerms, wordLimit) {
  const title = topic.charAt(0).toUpperCase() + topic.slice(1);
  const unique = [...new Set(reports.map((r) => String(r).replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (unique.length < 2) return '';
  const sections = [
    `# ${title}`,
    `This overview brings together public Crowdwide reports about ${title}. The statements below are user-generated and have not been independently verified.`,
    '## What people have reported', unique.slice(0, 5).map((r) => `- ${r}`).join('\n')
  ];
  const terms = [...new Set(relatedTerms.map((t) => t.trim()).filter(Boolean))].slice(0, 5);
  if (terms.length) {
    const related = terms.length > 1 ? `${terms.slice(0, -1).join(', ')} and ${terms.at(-1)}` : terms[0];
    sections.push('## Related details', `Other public reports mention ${related}. These are examples from the available posts, not a complete list.`);
  }
  sections.push('## How to read these reports',
    `These reports offer a starting point for understanding ${topic}, but they do not establish how common each experience is or represent every point of view.`,
    '## Conclusion',
    `The available posts provide several perspectives on ${topic}. Treat them as community reports and seek additional reliable sources before relying on them as established facts.`);
  let body = sections.join('\n\n');
  if (wordCount(body) > wordLimit) body = trimWords(body, wordLimit);
  return sanitizePublic(body, 3900);
}

module.exports = { article };
