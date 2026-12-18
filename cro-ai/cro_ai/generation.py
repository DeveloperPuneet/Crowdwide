"""Evidence-first controlled language generation for long-form Cro content."""
from __future__ import annotations

import re

from .textutil import sanitize_public, trim_words, word_count


class GroundedGenerator:
    """Plan a short article from sourced statements without sampling unsupported prose."""

    def article(self, topic: str, reports: list[str], related_terms: list[str],
                word_limit: int) -> str:
        title = topic[:1].upper() + topic[1:]
        unique_reports = list(dict.fromkeys(
            re.sub(r"\s+", " ", report).strip() for report in reports if report.strip()
        ))
        if len(unique_reports) < 2:
            return ""
        sections = [
            f"# {title}",
            f"This overview brings together public Crowdwide reports about {title}. "
            "The statements below are user-generated and have not been independently verified.",
            "## What people have reported",
            "\n".join(f"- {report}" for report in unique_reports[:5]),
        ]
        unique_terms = list(dict.fromkeys(term.strip() for term in related_terms if term.strip()))
        if unique_terms:
            examples = unique_terms[:5]
            related = ", ".join(examples[:-1]) + f" and {examples[-1]}" if len(examples) > 1 else examples[0]
            sections.extend([
                "## Related details",
                f"Other public reports mention {related}. These are examples from the available posts, not a complete list.",
            ])
        sections.extend([
            "## How to read these reports",
            f"These reports offer a starting point for understanding {topic}, but they do not establish how common each experience is or represent every point of view.",
            "## Conclusion",
            f"The available posts provide several perspectives on {topic}. Treat them as community reports and seek additional reliable sources before relying on them as established facts.",
        ])
        body = "\n\n".join(sections)
        if word_count(body) > word_limit:
            body = trim_words(body, word_limit)
        return sanitize_public(body, 3900)
