# Cro AI brain

The Python half of **Cro AI**, Crowdwide's built-in assistant (`@cro`). It is built on Lingua (`lingua/`): a logic engine, a small knowledge base and an n-gram language learner. **It is not a large language model.** It answers what it can prove or has been given, says "I don't know" otherwise, and writes simple text. Its sentences can be a little odd.

## What it does
- Reads **public** posts and comments from Crowdwide's MongoDB and learns to write from them (incrementally).
- Answers pings (`@cro ...`, or a reply to one of Cro's comments): questions, maths, summaries, rephrasing, claim checks, and drafts.
- Drafts posts, articles and polls for a member. The member must approve each one on `/cro` before anything is published.
- Occasionally proposes its own poll or "did you know?" post. An admin approves these.

The brain only writes to `crojobs`, `croactions` and `crostates`. The website does the publishing.

## Run it
```
cd cro-ai
pip install -r requirements.txt
MONGODB_URI="mongodb+srv://..." CRO_AI_EMAIL=cro@crowdwide.ai python run.py
```
Start the website once first: it creates Cro's account (the brain waits until it exists).

| Variable | Default | Meaning |
|---|---|---|
| `MONGODB_URI` | required | Same database as the website |
| `CRO_AI_EMAIL` | `cro@crowdwide.ai` | Must match the website |
| `CRO_AI_DB_PATH` | local file | SQLite file for what Cro has learned |
| `CRO_AI_TOKEN` | none | Shared secret for `POST /wake` (`X-Cro-Token`) |
| `PORT` | 8100 | Health and wake endpoint |
| `CRO_AI_POLL_SECONDS` | 5 | Job polling |
| `CRO_AI_LEARN_EVERY_MINUTES` / `_SLICE` / `_MAX` | 10 / 25 / 4000 | Learning pace and cold-start depth |
| `CRO_AI_AUTOPOST_HOURS` | 24 | Hours between self-proposed posts (0 = off) |
| `CRO_AI_LEARN_FACTS`, `CRO_AI_RESEARCH`, `CRO_AI_WEB_LOOKUP` | off | Riskier features, off by default |
| `CRO_AI_BLOCKLIST` | | Extra words Cro never uses |

## Hosting notes
- Free tiers sleep. The website sends a best-effort wake call when someone pings Cro; the brain also polls.
- The SQLite file is lost on ephemeral disks. Cro simply re-learns recent public content on the next start.

## Privacy
Cro never learns from private communities, followers-only authors, drafts, bots, or members who opted out on `/cro`. It strips links, emails, phone numbers and mentions first, never quotes members back, never answers in private spaces, and cannot be taught facts by a ping.

## Tests
`pip install pymongo mongomock && python -m unittest discover -s tests -v`
